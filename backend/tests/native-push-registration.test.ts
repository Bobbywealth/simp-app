import { beforeEach, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({
  lock: vi.fn(), userLock: vi.fn(), families: vi.fn(), session: vi.fn(), sessionByHash: vi.fn(), revoke: vi.fn(), upsert: vi.fn(), update: vi.fn(), deactivate: vi.fn(), transaction: vi.fn(),
}));
vi.mock('../src/config/db.js', () => ({ prisma: { $transaction: f.transaction } }));
const { registerNativePushToken, revokeSessionAndNativePush } = await import('../src/services/native-push-registration.service.js');
const token = { token: 'synthetic-fcm-token', platform: 'IOS' as const, deviceId: 'device-one', expectedUserId: 'member-one' };
beforeEach(() => {
  vi.resetAllMocks();
  f.session.mockResolvedValue({ platform: 'IOS', deviceId: 'device-one' });
  f.families.mockResolvedValue([{familyId:'family-one',deviceId:'device-one',platform:'IOS'}]);
  f.revoke.mockResolvedValue({count:1});
  f.sessionByHash.mockResolvedValue({ userId: 'member-one', familyId: 'family-one', deviceId: 'device-one', platform: 'IOS', revokedAt: null, expiresAt: new Date(Date.now() + 60_000), replacedById: null });
  f.upsert.mockResolvedValue({ id: 'push-id', userId: 'member-one' });
  f.update.mockResolvedValue({ id: 'push-id', active: true });
  f.transaction.mockImplementation(async (cb) => cb({
    $executeRaw: f.lock, $queryRaw: f.userLock, refreshToken: { findFirst: f.session, findUnique: f.sessionByHash, findMany:f.families, updateMany: f.revoke },
    pushToken: { upsert: f.upsert, update: f.update, updateMany: f.deactivate },
  }));
});
it('rejects an account changed before a retried authenticated registration request', async () => {
  await expect(registerNativePushToken('member-two', 'family-two', token)).rejects.toMatchObject({ code: 'push_account_changed' });
  expect(f.transaction).not.toHaveBeenCalled();
});
it('never revives a revoked or missing login session', async () => {
  f.session.mockResolvedValue(null);
  await expect(registerNativePushToken('member-one', 'family-one', token)).rejects.toMatchObject({ code: 'push_session_unavailable' });
  expect(f.lock).toHaveBeenCalledOnce();
  expect(f.upsert).not.toHaveBeenCalled();
});
it('rejects a different logged-in device rather than trusting request data', async () => {
  f.session.mockResolvedValue({ platform: 'IOS', deviceId: 'device-two' });
  await expect(registerNativePushToken('member-one', 'family-one', token)).rejects.toMatchObject({ code: 'push_session_unavailable' });
  expect(f.upsert).not.toHaveBeenCalled();
});
it('never transfers a foreign FCM token or mutates its metadata or active flag', async () => {
  f.upsert.mockResolvedValue({ id: 'old-push', userId: 'member-two' });
  await expect(registerNativePushToken('member-one', 'family-one', token)).rejects.toMatchObject({ code: 'push_token_account_conflict' });
  expect(f.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: {} }));
  expect(f.update).not.toHaveBeenCalled();
  expect(f.deactivate).not.toHaveBeenCalled();
});
it('activates only this account and device and deactivates previous provider tokens for it', async () => {
  expect(await registerNativePushToken('member-one', 'family-one', token)).toEqual({ id: 'push-id', active: true });
  expect(f.deactivate).toHaveBeenCalledWith({
    where: { userId: 'member-one', deviceId: 'device-one', platform: 'IOS', id: { not: 'push-id' } },
    data: { active: false },
  });
});

it('logout takes the same family lock and deactivates just the authenticating device before returning', async () => {
  f.session.mockResolvedValue(null);
  await revokeSessionAndNativePush('synthetic-token-hash');
  expect(f.userLock).toHaveBeenCalled();
  expect(f.lock.mock.calls[0]?.[1]).toBe('push-session:family-one');
  expect(f.revoke).toHaveBeenCalledWith({ where: { userId: 'member-one', familyId: 'family-one', revokedAt: null }, data: { revokedAt: expect.any(Date), reuseDetectedAt: expect.any(Date) } });
  expect(f.deactivate).toHaveBeenCalledExactlyOnceWith({ where: { userId: 'member-one', deviceId: 'device-one', platform: 'IOS', active:true }, data: { active: false } });
});
it('does not revoke with unknown or historical stale logout tokens', async () => {
  const stale={userId:'member-one',familyId:'family-one',revokedAt:new Date(Date.now()-60000),expiresAt:new Date(Date.now()+60000),replacedById:'old-rotation'};
  f.sessionByHash.mockResolvedValueOnce(null).mockResolvedValueOnce(stale).mockResolvedValueOnce(stale);
  await revokeSessionAndNativePush('missing-token-hash');
  await revokeSessionAndNativePush('old-token-hash');
  expect(f.lock).not.toHaveBeenCalled();
  expect(f.revoke).not.toHaveBeenCalled();
  expect(f.deactivate).not.toHaveBeenCalled();
});

it('preserves a native token if another current family on the same device survives', async()=>{
  await revokeSessionAndNativePush('synthetic-token-hash');
  expect(f.revoke).toHaveBeenCalledTimes(2);
  expect(f.deactivate).not.toHaveBeenCalled();
});

it('deactivates browser token only for the revoked web family', async()=>{
  f.sessionByHash.mockResolvedValue({userId:'member-one',familyId:'family-one',deviceId:null,platform:'WEB',revokedAt:null,expiresAt:new Date(Date.now()+60_000)});
  f.families.mockResolvedValue([{familyId:'family-one',deviceId:null,platform:'WEB'}]);
  await revokeSessionAndNativePush('web-fixture-hash');
  expect(f.deactivate).toHaveBeenCalledExactlyOnceWith({where:{userId:'member-one',platform:'WEB',sessionFamilyId:{in:['family-one']},active:true},data:{active:false}});
});
