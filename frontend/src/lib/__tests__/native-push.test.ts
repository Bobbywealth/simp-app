import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearNativePushSession, ensurePushTokenRegistered, requestNativePushPermission } from '../../capacitor';

const mock = vi.hoisted(() => ({
  native: vi.fn(), check: vi.fn(), ask: vi.fn(), remove: vi.fn(), listen: vi.fn(), token: vi.fn(), deleteToken: vi.fn(), clearDelivered: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: mock.native } }));
vi.mock('@capacitor-firebase/messaging', () => ({
  FirebaseMessaging: {
    checkPermissions: mock.check, requestPermissions: mock.ask,
    removeAllListeners: mock.remove, addListener: mock.listen, getToken: mock.token,
    deleteToken: mock.deleteToken, removeAllDeliveredNotifications: mock.clearDelivered,
  },
}));

beforeEach(() => {
  vi.resetAllMocks();
  mock.native.mockReturnValue(true);
  mock.check.mockResolvedValue({ receive: 'granted' });
  mock.token.mockResolvedValue({ token: 'synthetic-fcm-token' });
  mock.remove.mockResolvedValue(undefined);
  mock.deleteToken.mockResolvedValue(undefined);
  mock.clearDelivered.mockResolvedValue(undefined);
});

describe('native push registration', () => {
  it('registers a cached token even if no tokenReceived event fires', async () => {
    const onToken = vi.fn();
    expect(await requestNativePushPermission({ onToken, onRoute: vi.fn() })).toBe('granted');
    expect(onToken).toHaveBeenCalledExactlyOnceWith('synthetic-fcm-token');
  });

  it('deduplicates a token emitted by both plugin paths', async () => {
    mock.token.mockImplementation(async () => {
      mock.listen.mock.calls.find(([event]) => event === 'tokenReceived')?.[1]({ token: 'synthetic-fcm-token' });
      return { token: 'synthetic-fcm-token' };
    });
    const onToken = vi.fn();
    expect(await requestNativePushPermission({ onToken, onRoute: vi.fn() })).toBe('granted');
    expect(onToken).toHaveBeenCalledTimes(1);
  });

  it('does not claim registration with an empty token or refused permission', async () => {
    mock.token.mockResolvedValue({ token: '' });
    const onToken = vi.fn();
    expect(await requestNativePushPermission({ onToken, onRoute: vi.fn() })).toBe('unsupported');
    expect(await ensurePushTokenRegistered({ onToken, onRoute: vi.fn() })).toBe('unsupported');
    expect(onToken).not.toHaveBeenCalled();
    mock.check.mockResolvedValue({ receive: 'denied' });
    expect(await requestNativePushPermission({ onToken, onRoute: vi.fn() })).toBe('denied');
  });

  it('does not claim success when backend token registration rejects', async () => {
    const onToken = vi.fn().mockRejectedValue(new Error('offline'));
    expect(await requestNativePushPermission({ onToken, onRoute: vi.fn() })).toBe('unsupported');
  });

  it('rejects external-style slash and backslash routes', async () => {
    const onRoute = vi.fn();
    await requestNativePushPermission({ onToken: vi.fn(), onRoute });
    const action = mock.listen.mock.calls.find(([event]) => event === 'notificationActionPerformed')?.[1];
    action?.({ notification: { data: { route: '//example.invalid' } } });
    action?.({ notification: { data: { route: '/\\example.invalid' } } });
    action?.({ notification: { data: { route: '/notifications' } } });
    expect(onRoute).toHaveBeenCalledExactlyOnceWith('/notifications');
  });
  it('invalidates a token callback and old route after logout, even if getToken was pending', async () => {
    let resolveToken!: (result: { token: string }) => void;
    mock.token.mockImplementation(() => new Promise((resolve) => { resolveToken = resolve; }));
    const onToken = vi.fn();
    const onRoute = vi.fn();
    const pending = requestNativePushPermission({ onToken, onRoute });
    await vi.waitFor(() => expect(mock.token).toHaveBeenCalledOnce());
    const cleanup = clearNativePushSession();
    resolveToken({ token: 'old-account-token' });
    expect(await pending).toBe('unsupported');
    await cleanup;
    expect(mock.deleteToken).toHaveBeenCalledOnce();
    expect(mock.clearDelivered).toHaveBeenCalledOnce();
    expect(onToken).not.toHaveBeenCalled();
    const action = mock.listen.mock.calls.find(([event]) => event === 'notificationActionPerformed')?.[1];
    action?.({ notification: { data: { route: '/notifications' } } });
    expect(onRoute).not.toHaveBeenCalled();
  });

  it('rotates explicitly conflicting foreign token rather than reassigning it', async () => {
    mock.token.mockResolvedValueOnce({ token: 'old-account-token' }).mockResolvedValueOnce({ token: 'new-account-token' });
    const onToken = vi.fn().mockRejectedValueOnce({ code: 'push_token_account_conflict' }).mockResolvedValueOnce(undefined);
    expect(await requestNativePushPermission({ onToken, onRoute: vi.fn() })).toBe('granted');
    expect(mock.deleteToken).toHaveBeenCalledOnce();
    expect(onToken).toHaveBeenNthCalledWith(1, 'old-account-token');
    expect(onToken).toHaveBeenNthCalledWith(2, 'new-account-token');
  });
});
