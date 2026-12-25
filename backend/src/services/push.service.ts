import { cert, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import webpush, { type PushSubscription as WebPushSubscription } from 'web-push';
import { prisma } from '../config/db.js';
import { env } from '../config/env.js';
import { validatedWebPushEndpoint, webPushAgent } from '../utils/web-push-endpoint.js';
import { logger } from '../utils/logger.js';

type PushPayload = {
  title: string;
  body: string;
  data?: Record<string, string>;
};

let webpushConfigured = false;

/**
 * Initialize the Firebase Admin SDK if the service account JSON is present.
 * Independent of `PUSH_PROVIDER` — Firebase is enabled when its config exists,
 * regardless of the env-level toggle, so admins can run hybrid
 * (FCM for native + VAPID for web) by setting both config blocks.
 */
function firebaseReady(): boolean {
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) return false;
  try {
    if (!getApps().length) {
      let raw = env.FIREBASE_SERVICE_ACCOUNT_JSON;
      if (!raw.trim().startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8');
      const credentials = JSON.parse(raw) as ServiceAccount;
      initializeApp({ credential: cert(credentials) });
    }
    return true;
  } catch {
    logger.error({ event: 'firebase_configuration_failed' });
    return false;
  }
}

/**
 * Configure VAPID web-push if the public/private key pair is present.
 * Independent of `PUSH_PROVIDER` — same rationale as `firebaseReady()`.
 */
function configureWebPush(): boolean {
  if (webpushConfigured) return true;
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return false;
  try {
    webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
    webpushConfigured = true;
    return true;
  } catch (error) {
    logger.error({
      event: 'webpush_configuration_failed',
    });
    return false;
  }
}

/**
 * Reports which providers are actually initialized for the running
 * process. `PUSH_PROVIDER` is a legacy hint that's no longer the gate —
 * we initialize a provider when its config is present so admins can
 * run hybrid (FCM for iOS/Android tokens + VAPID for WEB tokens) by
 * leaving both config blocks in place.
 *
 * Returns one of:
 *   - 'firebase'  → FCM configured, VAPID not
 *   - 'webpush'   → VAPID configured, FCM not
 *   - 'hybrid'    → both configured (the SIMP prod mode)
 *   - 'disabled'  → neither configured
 */
export function pushProvider(): 'firebase' | 'webpush' | 'hybrid' | 'disabled' {
  const hasFirebase = firebaseReady();
  const hasWebPush = configureWebPush();
  if (hasFirebase && hasWebPush) return 'hybrid';
  if (hasFirebase) return 'firebase';
  if (hasWebPush) return 'webpush';
  return 'disabled';
}

export function vapidPublicKey(): string | null {
  return configureWebPush() ? env.VAPID_PUBLIC_KEY ?? null : null;
}

type StoredToken = {
  id: string;
  token: string;
  subscription: unknown;
  endpoint: string | null;
  deviceId: string | null;
  sessionFamilyId: string | null;
  platform: 'IOS' | 'ANDROID' | 'WEB';
};

async function loadTokens(userId: string): Promise<StoredToken[]> {
  const tokens = await prisma.pushToken.findMany({
    where: { userId, active: true, user: { status: 'ACTIVE', deletedAt: null } },
    select: { id: true, token: true, subscription: true, endpoint: true, deviceId: true, sessionFamilyId: true, platform: true },
  });
  if (!tokens.length) return tokens;
  // The provider token is not proof of a current login. A remote signout,
  // session expiry or previous client can leave a stale active token.
  const sessions = await prisma.refreshToken.findMany({
    where: { userId, revokedAt: null, reuseDetectedAt: null, expiresAt: { gt: new Date() }, platform: { in: ['IOS', 'ANDROID', 'WEB'] } },
    select: { deviceId: true, platform: true, familyId: true },
  });
  return tokens.filter((token) => token.platform === 'WEB'
    ? Boolean(token.sessionFamilyId) && sessions.some((session) => session.platform === 'WEB' && session.familyId === token.sessionFamilyId)
    : Boolean(token.deviceId) && sessions.some((session) => session.deviceId === token.deviceId && session.platform === token.platform));
}

async function sendFirebase(token: StoredToken, payload: PushPayload): Promise<'ok' | 'gone' | 'failed'> {
  try {
    await getMessaging().send({
      token: token.token,
      notification: { title: payload.title, body: payload.body },
      data: payload.data,
      android: { priority: 'high', notification: { channelId: 'simp-social' } },
      apns: {
        payload: { aps: { sound: 'default', badge: 1, 'mutable-content': 1 } },
      },
    });
    return 'ok';
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (
      code === 'messaging/registration-token-not-registered' ||
      code === 'messaging/invalid-registration-token'
    ) {
      return 'gone';
    }
    // Transient errors (quota, server-unavailable, etc.) must NOT kill the token.
    logger.warn({ event: 'push_delivery_failed', provider: 'firebase', code });
    return 'failed';
  }
}

async function sendWebPush(token: StoredToken, payload: PushPayload): Promise<'ok' | 'gone' | 'failed'> {
  const subscription = token.subscription as Partial<WebPushSubscription> | null;
  const endpoint = token.endpoint && validatedWebPushEndpoint(token.endpoint);
  if (!endpoint || !subscription || typeof subscription.endpoint !== 'string' ||
      validatedWebPushEndpoint(subscription.endpoint) !== endpoint ||
      typeof subscription.keys?.auth !== 'string' || typeof subscription.keys?.p256dh !== 'string') {
    logger.warn({ event: 'webpush_endpoint_rejected' });
    return 'failed';
  }
  try {
    await webpush.sendNotification(
      { endpoint, keys: subscription.keys } as WebPushSubscription,
      JSON.stringify({
        title: 'SIMP',
        body: 'You have a new notification.',
        data: { route: '/notifications' },
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
      }),
      { TTL: 60 * 60, timeout: 5_000, agent: webPushAgent },
    );
    return 'ok';
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) return 'gone';
    logger.warn({
      event: 'push_delivery_failed',
      provider: 'webpush',
      status,
    });
    return 'failed';
  }
}

/**
 * Per-token dispatch: WEB tokens go through VAPID, IOS/ANDROID tokens go
 * through Firebase. Tokens without a configured provider are preserved
 * for later recovery. Tokens that the provider
 * reports as gone (404/410/registration-token-not-registered) are also
 * deactivated in the same pass.
 *
 * This is what makes the hybrid mode work — a single user can have a
 * WEB subscription token, an iOS FCM token, and an Android FCM token
 * all registered, and each one is delivered via the right provider.
 */
export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
): Promise<{ configured: boolean; sent: number }> {
  const firebaseEnabled = firebaseReady();
  const webPushEnabled = configureWebPush();
  if (!firebaseEnabled && !webPushEnabled) {
    return { configured: false, sent: 0 };
  }

  const tokens = await loadTokens(userId);
  let sent = 0;
  const gone: string[] = [];
  for (const item of tokens) {
    let result: 'ok' | 'gone' | 'failed';
    if (item.platform === 'WEB') {
      if (!webPushEnabled) continue;
      result = await sendWebPush(item, payload);
    } else {
      // IOS or ANDROID
      if (!firebaseEnabled) continue;
      result = await sendFirebase(item, payload);
    }
    if (result === 'ok') sent += 1;
    else if (result === 'gone') gone.push(item.id);
    // 'failed' = transient error — keep the token, retry next time.
  }

  if (gone.length) {
    await prisma.pushToken.updateMany({
      where: { id: { in: gone } },
      data: { active: false },
    });
  }

  return { configured: true, sent };
}
