import { beforeEach, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
  env: { FIREBASE_SERVICE_ACCOUNT_JSON: '', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', VAPID_SUBJECT: 'mailto:test@example.invalid' },
  getApps: vi.fn(() => []), init: vi.fn(), cert: vi.fn(),
  send: vi.fn(), webSend: vi.fn(), webConfig: vi.fn(),
  findMany: vi.fn(), sessions: vi.fn(), updateMany: vi.fn(), error: vi.fn(), warn: vi.fn(),
}));
vi.mock('../src/config/env.js', () => ({ env: f.env }));
vi.mock('../src/config/db.js', () => ({ prisma: { pushToken: { findMany: f.findMany, updateMany: f.updateMany }, refreshToken: { findMany: f.sessions } } }));
vi.mock('../src/utils/logger.js', () => ({ logger: { error: f.error, warn: f.warn } }));
vi.mock('firebase-admin/app', () => ({ cert: f.cert, initializeApp: f.init, getApps: f.getApps }));
vi.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: f.send }) }));
vi.mock('web-push', () => ({ default: { setVapidDetails: f.webConfig, sendNotification: f.webSend } }));
const ios = { id: 'ios', platform: 'IOS', token: 'fake-token', deviceId: 'synthetic-device', sessionFamilyId: null, endpoint: null, subscription: null };
const web = { id: 'web', platform: 'WEB', token: 'fake-web', deviceId: null, sessionFamilyId: 'web-family', endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic', subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic', keys: { auth: 'fixture-auth', p256dh: 'fixture-public' } } };
const payload = { title: 'Synthetic test', body: 'Synthetic test' };

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  f.getApps.mockReturnValue([]);
  f.env.FIREBASE_SERVICE_ACCOUNT_JSON = '';
  f.env.VAPID_PUBLIC_KEY = '';
  f.env.VAPID_PRIVATE_KEY = '';
  f.findMany.mockResolvedValue([ios, web]);
  f.sessions.mockResolvedValue([{ deviceId: 'synthetic-device', platform: 'IOS', familyId: 'ios-family' }, { deviceId: null, platform: 'WEB', familyId: 'web-family' }]);
});

async function service() { return import('../src/services/push.service.js'); }

it('reports disabled when no provider is configured, even for zero recipients', async () => {
  f.findMany.mockResolvedValue([]);
  expect(await (await service()).sendPushToUser('fake-user', payload)).toEqual({ configured: false, sent: 0 });
  expect(f.updateMany).not.toHaveBeenCalled();
});

it('still sends valid web notifications when Firebase credentials are malformed without deactivating native token', async () => {
  f.env.FIREBASE_SERVICE_ACCOUNT_JSON = '{invalid-sensitive-value';
  f.env.VAPID_PUBLIC_KEY = 'test'; f.env.VAPID_PRIVATE_KEY = 'test';
  const svc = await service();
  expect(svc.pushProvider()).toBe('webpush');
  expect(await svc.sendPushToUser('fake-user', payload)).toEqual({ configured: true, sent: 1 });
  expect(f.webSend).toHaveBeenCalledOnce();
  expect(f.send).not.toHaveBeenCalled();
  expect(f.updateMany).not.toHaveBeenCalled();
  expect(f.error).toHaveBeenCalledWith({ event: 'firebase_configuration_failed' });
});

it('preserves web tokens when only Firebase is enabled', async () => {
  f.env.FIREBASE_SERVICE_ACCOUNT_JSON = '{}';
  expect(await (await service()).sendPushToUser('fake-user', payload)).toEqual({ configured: true, sent: 1 });
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.updateMany).not.toHaveBeenCalled();
});

it('deactivates only a definitively gone token, not transient delivery failures', async () => {
  f.env.FIREBASE_SERVICE_ACCOUNT_JSON = '{}';
  f.env.VAPID_PUBLIC_KEY = 'test'; f.env.VAPID_PRIVATE_KEY = 'test';
  f.send.mockRejectedValue({ code: 'messaging/registration-token-not-registered' });
  f.webSend.mockRejectedValue({ statusCode: 503, message: 'sensitive endpoint' });
  expect(await (await service()).sendPushToUser('fake-user', payload)).toEqual({ configured: true, sent: 0 });
  expect(f.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['ios'] } }, data: { active: false } });
  expect(f.warn).toHaveBeenCalledWith({ event: 'push_delivery_failed', provider: 'webpush', status: 503 });
});

it('never sends native push to a legacy token without a bound device or to an expired/remote-revoked session', async () => {
  f.env.FIREBASE_SERVICE_ACCOUNT_JSON = '{}';
  f.env.VAPID_PUBLIC_KEY = 'test'; f.env.VAPID_PRIVATE_KEY = 'test';
  f.findMany.mockResolvedValue([ios, { ...ios, id: 'legacy', deviceId: null }, web]);
  f.sessions.mockResolvedValue([{ deviceId: null, platform: 'WEB', familyId: 'web-family' }]);
  expect(await (await service()).sendPushToUser('fake-user', payload)).toEqual({ configured: true, sent: 1 });
  expect(f.sessions).toHaveBeenCalledWith({ where: expect.objectContaining({ userId: 'fake-user', revokedAt: null, expiresAt: { gt: expect.any(Date) } }), select: { deviceId: true, platform: true, familyId: true } });
  expect(f.send).not.toHaveBeenCalled();
  expect(f.webSend).toHaveBeenCalledOnce();
  expect(f.updateMany).not.toHaveBeenCalled();
});
it('never sends a native token when only another device/platform session is active', async () => {
  f.env.FIREBASE_SERVICE_ACCOUNT_JSON = '{}';
  f.sessions.mockResolvedValue([{ deviceId: 'different-device', platform: 'IOS' }, { deviceId: 'synthetic-device', platform: 'ANDROID' }]);
  expect(await (await service()).sendPushToUser('fake-user', payload)).toEqual({ configured: true, sent: 0 });
  expect(f.send).not.toHaveBeenCalled();
  expect(f.updateMany).not.toHaveBeenCalled();
});

it('does not dispatch malicious stored endpoints or mismatched subscription endpoints', async () => {
  f.env.VAPID_PUBLIC_KEY = 'test'; f.env.VAPID_PRIVATE_KEY = 'test';
  f.findMany.mockResolvedValue([{ ...web, endpoint: 'https://127.0.0.1/secret' }, { ...web, subscription: { ...web.subscription, endpoint: 'https://web.push.apple.com/different' } }]);
  expect(await (await service()).sendPushToUser('fake-user', payload)).toEqual({ configured: true, sent: 0 });
  expect(f.webSend).not.toHaveBeenCalled();
  expect(f.updateMany).not.toHaveBeenCalled();
});
it('fails closed for legacy or revoked browser session and sends safe generic details for an active current family', async () => {
  f.env.VAPID_PUBLIC_KEY = 'test'; f.env.VAPID_PRIVATE_KEY = 'test';
  f.findMany.mockResolvedValue([{ ...web, id: 'legacy', sessionFamilyId: null }, { ...web, id: 'old', sessionFamilyId: 'old-family' }, web]);
  expect(await (await service()).sendPushToUser('fake-user', { title: 'private', body: 'private', data: { route: '/messages/private' } })).toEqual({ configured: true, sent: 1 });
  const payload = JSON.parse(f.webSend.mock.calls[0]?.[1]);
  expect(payload).toMatchObject({ title: 'SIMP', body: 'You have a new notification.', data: { route: '/notifications' } });
  expect(f.webSend.mock.calls[0]?.[2]).toMatchObject({ timeout: 5000, agent: expect.anything() });
});
