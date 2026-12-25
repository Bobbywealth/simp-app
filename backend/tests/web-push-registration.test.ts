import { beforeEach, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ lock: vi.fn(), userLock: vi.fn(), session: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn(), transaction: vi.fn() }));
vi.mock('../src/config/db.js', () => ({ prisma: { $transaction: f.transaction, pushToken: { updateMany: f.updateMany, findFirst: f.findFirst }, refreshToken: { findFirst: f.session } } }));
const { registerWebPush, revokeWebPush, webPushActive } = await import('../src/services/web-push-registration.service.js');
const input = { endpoint: 'https://fcm.googleapis.com/fcm/send/synthetic', keys: { p256dh: 'synthetic-key', auth: 'synthetic-auth' }, expectedUserId: 'member-one' };
beforeEach(() => {
  vi.resetAllMocks();
  f.session.mockResolvedValue({ id: 'fixture-session' });
  f.create.mockResolvedValue({ id: 'synthetic-subscription', userId: 'member-one', platform: 'WEB' });
  f.updateMany.mockResolvedValue({ count: 1 });
  f.update.mockResolvedValue({ id: 'synthetic-subscription', endpoint: input.endpoint, active: true });
  f.transaction.mockImplementation(async (cb) => cb({ $executeRaw: f.lock, $queryRaw: f.userLock, refreshToken: { findFirst: f.session }, pushToken: { upsert: f.create, update: f.update } }));
});
it('rejects malicious endpoint before Prisma or network', async () => {
  await expect(registerWebPush('member-one', 'family-one', { ...input, endpoint: 'https://127.0.0.1/secret' })).rejects.toMatchObject({ code: 'push_endpoint_unsupported' });
  expect(f.transaction).not.toHaveBeenCalled();
});
it('rejects account switch and expired/revoked session before subscription write', async () => {
  await expect(registerWebPush('member-two', 'family-two', input)).rejects.toMatchObject({ code: 'push_account_changed' });
  f.session.mockResolvedValue(null);
  await expect(registerWebPush('member-one', 'family-one', input)).rejects.toMatchObject({ code: 'push_session_unavailable' });
  expect(f.create).not.toHaveBeenCalled();
});
it('never mutates foreign subscription owner', async () => {
  f.create.mockResolvedValue({ id: 'foreign-subscription', userId: 'member-two', platform: 'WEB' });
  await expect(registerWebPush('member-one', 'family-one', input)).rejects.toMatchObject({ code: 'push_token_account_conflict' });
  expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ update: {} }));
  expect(f.update).not.toHaveBeenCalled();
});
it('registers and revokes only current authenticated browser family', async () => {
  await expect(registerWebPush('member-one', 'family-one', input)).resolves.toMatchObject({ active: true });
  expect(f.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ sessionFamilyId: 'family-one' }) }));
  expect(await revokeWebPush('member-one', 'family-one', input)).toBe(true);
  expect(f.updateMany).toHaveBeenCalledExactlyOnceWith({ where: { userId: 'member-one', endpoint: input.endpoint, platform: 'WEB', sessionFamilyId: 'family-one' }, data: { active: false } });
});
it('truthful account-bound status requires matching account/family', async () => {
  f.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'fixture' });
  expect(await webPushActive('member-one', 'family-one', input)).toBe(false);
  expect(await webPushActive('member-one', 'family-one', input)).toBe(true);
  expect(await webPushActive('member-two', 'family-two', input)).toBe(false);
  expect(f.findFirst).toHaveBeenCalledTimes(2);
});
