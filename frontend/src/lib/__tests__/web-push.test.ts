import { beforeEach, expect, it, vi } from 'vitest';
import { subscribeToWebPush, unsubscribeFromWebPush, clearWebPushSession, webPushEnabledForAccount } from '../../api/notifications';
const f = vi.hoisted(() => ({ api: vi.fn(), epoch: 0, permission: vi.fn(), get: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn(), close: vi.fn() }));
vi.mock('../../api/client', () => ({ apiFetch: f.api }));
vi.mock('../../store/memberGate', () => ({ memberGateEpoch: () => f.epoch }));
const endpoint = 'https://fcm.googleapis.com/fcm/send/synthetic';
const subscription = { endpoint, toJSON: () => ({ endpoint, keys: { p256dh: 'synthetic', auth: 'synthetic' } }), unsubscribe: f.unsubscribe };
const newEndpoint = endpoint + '-rotated';
const replacement = { endpoint: newEndpoint, toJSON: () => ({ endpoint: newEndpoint, keys: { p256dh: 'synthetic', auth: 'synthetic' } }), unsubscribe: f.unsubscribe };
beforeEach(() => {
  vi.resetAllMocks(); f.epoch = 0;
  Object.defineProperty(window, 'PushManager', { configurable: true, value: function() {} });
  Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: 'granted', requestPermission: f.permission } });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
    getRegistration: async () => ({ active: true, pushManager: { getSubscription: f.get, subscribe: f.subscribe }, getNotifications: async () => [{ close: f.close }] }),
  } });
  f.permission.mockResolvedValue('granted');
  f.get.mockResolvedValue(subscription);
  f.subscribe.mockResolvedValue(replacement);
  f.unsubscribe.mockResolvedValue(true);
  f.api.mockImplementation(async (route) => route === '/push/vapid-public-key' ? { publicKey: 'AQID' } : route.endsWith('/status') ? { active: true } : route.endsWith('/current') ? { ok: true } : { id: 'fixture' });
});
it('checks actual backend family status rather than assuming a browser subscription is active', async () => {
  expect(await webPushEnabledForAccount('member')).toBe(true);
  expect(f.api).toHaveBeenCalledWith('/users/me/push-subscriptions/status', { method: 'POST', body: JSON.stringify({ endpoint, expectedUserId: 'member' }) });
});
it('explicitly opts in with expected account bound to the subscription request', async () => {
  expect(await subscribeToWebPush('member')).toEqual({ id: 'fixture' });
  expect(f.api.mock.calls.some(([route, options]) => route === '/users/me/push-subscriptions' && JSON.parse(options.body).expectedUserId === 'member')).toBe(true);
});
it('rotates a foreign old browser subscription and never transfers it', async () => {
  let first = true;
  f.api.mockImplementation(async (route) => {
    if (route === '/push/vapid-public-key') return { publicKey: 'AQID' };
    if (first) { first = false; throw { code: 'push_token_account_conflict' }; }
    return { id: 'new-fixture' };
  });
  expect(await subscribeToWebPush('member')).toEqual({ id: 'new-fixture' });
  expect(f.unsubscribe).toHaveBeenCalledOnce();
  expect(f.subscribe).toHaveBeenCalledOnce();
  expect(JSON.parse(f.api.mock.calls.at(-1)?.[1].body).endpoint).toBe(newEndpoint);
});
it('invalidates stale permission results at logout before subscribing', async () => {
  let resolvePermission!: (value: string) => void;
  f.permission.mockImplementation(() => new Promise((resolve) => { resolvePermission = resolve; }));
  const pending = subscribeToWebPush('old-member');
  const clear = clearWebPushSession();
  resolvePermission('granted');
  expect(await pending).toBeNull();
  expect(await clear).toBe(true);
  expect(f.api).not.toHaveBeenCalled();
});
it('does not report disable if neither backend nor browser removed it; closes old notifications', async () => {
  f.api.mockResolvedValue({ ok: false });
  f.unsubscribe.mockResolvedValue(false);
  expect(await unsubscribeFromWebPush('member')).toBe(false);
  expect(f.close).toHaveBeenCalledOnce();
});
