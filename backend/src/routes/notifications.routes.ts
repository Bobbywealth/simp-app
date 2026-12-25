import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../config/db.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { AppError } from '../utils/errors.js';
import { registerWebPush, revokeWebPush, webPushActive } from '../services/web-push-registration.service.js';
import { registerNativePushToken } from '../services/native-push-registration.service.js';
import { vapidPublicKey } from '../services/push.service.js';

export const notificationsRouter = Router();

const tokenSchema = z.object({
  token: z.string().min(20).max(4_096).refine((value) => !value.startsWith('webpush:'), 'Invalid native token'),
  expectedUserId: z.string().min(1).max(200).optional(),
  deviceId: z.string().max(200).optional(),
  deviceName: z.string().max(120).optional(),
  platform: z.enum(['IOS', 'ANDROID', 'WEB']),
});

const subscriptionKeysSchema = z.object({
  p256dh: z.string().min(1).max(512),
  auth: z.string().min(1).max(64),
});

const subscriptionSchema = z.object({
  endpoint: z.string().url().max(2_048),
  expectedUserId: z.string().min(1).max(200).optional(),
  keys: subscriptionKeysSchema,
  deviceId: z.string().max(200).optional(),
  deviceName: z.string().max(120).optional(),
});
const preferencesSchema = z.object({
  matches: z.boolean().optional(),
  messages: z.boolean().optional(),
  likes: z.boolean().optional(),
  live: z.boolean().optional(),
  marketing: z.boolean().optional(),
  experiences: z.boolean().optional(),
});

notificationsRouter.get('/notifications', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? '30'), 10) || 30));
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const rows = await prisma.notification.findMany({
      where: { userId: req.userId! },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    res.json({
      notifications: page,
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
      hasMore,
    });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.get('/notifications/unread-count', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    res.json({
      count: await prisma.notification.count({ where: { userId: req.userId!, readAt: null } }),
    });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.patch('/notifications/read-all', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const result = await prisma.notification.updateMany({
      where: { userId: req.userId!, readAt: null },
      data: { readAt: new Date() },
    });
    res.json({ ok: true, count: result.count });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.patch('/notifications/:id/read', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const result = await prisma.notification.updateMany({
      where: { id: req.params.id, userId: req.userId! },
      data: { readAt: new Date() },
    });
    if (!result.count) throw new AppError('notification_not_found', 404, 'Notification not found.');
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.post('/users/me/push-tokens', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const input = tokenSchema.parse(req.body);
    if (input.platform === 'WEB') throw new AppError('invalid_push_platform', 400, 'Use web push subscriptions for the browser.');
    const token = await registerNativePushToken(req.userId!, req.sessionFamilyId, { ...input, platform: input.platform });

    // Cap active tokens per user — deactivate the oldest beyond the limit.
    const MAX_PUSH_TOKENS_PER_USER = 10;
    const excess = await prisma.pushToken.findMany({
      where: { userId: req.userId!, active: true },
      orderBy: { lastSeenAt: 'desc' },
      skip: MAX_PUSH_TOKENS_PER_USER,
      select: { id: true },
    });
    if (excess.length) {
      await prisma.pushToken.updateMany({
        where: { id: { in: excess.map((t) => t.id) } },
        data: { active: false },
      });
    }

    res.status(201).json({ id: token.id, active: token.active });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.delete('/users/me/push-tokens/:id', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const result = await prisma.pushToken.updateMany({
      where: { id: req.params.id, userId: req.userId! },
      data: { active: false },
    });
    if (!result.count) throw new AppError('push_token_not_found', 404, 'Device token not found.');
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

// Public VAPID public key — browsers need this to subscribe without auth.
notificationsRouter.get('/push/vapid-public-key', (_req, res) => {
  const key = vapidPublicKey();
  if (!key) {
    res.status(503).json({ error: 'web_push_disabled' });
    return;
  }
  res.json({ publicKey: key });
});

notificationsRouter.post('/users/me/push-subscriptions', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const input = subscriptionSchema.parse(req.body);
    const token = await registerWebPush(req.userId!, req.sessionFamilyId, input);
    res.status(201).json({ id: token.id, endpoint: token.endpoint, active: token.active });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.post('/users/me/push-subscriptions/status', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const input = subscriptionSchema.pick({ endpoint: true, expectedUserId: true }).parse(req.body);
    res.json({ active: await webPushActive(req.userId!, req.sessionFamilyId, input) });
  } catch (error) { next(error); }
});

notificationsRouter.delete('/users/me/push-subscriptions/current', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const input = subscriptionSchema.pick({ endpoint: true, expectedUserId: true }).parse(req.body);
    res.json({ ok: await revokeWebPush(req.userId!, req.sessionFamilyId, input) });
  } catch (error) { next(error); }
});

notificationsRouter.delete('/users/me/push-subscriptions/:id', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const result = await prisma.pushToken.updateMany({
      where: { id: req.params.id, userId: req.userId!, platform: 'WEB', sessionFamilyId: req.sessionFamilyId ?? 'missing-session' },
      data: { active: false },
    });
    if (!result.count) throw new AppError('push_subscription_not_found', 404, 'Subscription not found.');
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.get('/users/me/notification-preferences', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const preferences = await prisma.notificationPreference.upsert({
      where: { userId: req.userId! },
      create: { userId: req.userId! },
      update: {},
    });
    res.json(preferences);
  } catch (error) {
    next(error);
  }
});

notificationsRouter.patch('/users/me/notification-preferences', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const input = preferencesSchema.parse(req.body);
    const preferences = await prisma.notificationPreference.upsert({
      where: { userId: req.userId! },
      create: { userId: req.userId!, ...input },
      update: input,
    });
    res.json(preferences);
  } catch (error) {
    next(error);
  }
});
