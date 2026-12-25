import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma, tx } = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    user: { findUnique: vi.fn() },
    authActionToken: { findFirst: vi.fn(), create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  };
  return { tx, prisma: { $transaction: vi.fn() } };
});
vi.mock('../src/config/db.js', () => ({ prisma }));
const { reserveEmailActionToken, consumeAuthActionToken } = await import('../src/services/auth-token.service.js');
beforeEach(() => {
  vi.resetAllMocks();
  prisma.$transaction.mockImplementation((action) => action(tx));
  tx.user.findUnique.mockResolvedValue({ status: 'ACTIVE', emailVerified: false });
  tx.authActionToken.findFirst.mockResolvedValue(null);
  tx.authActionToken.updateMany.mockResolvedValue({ count: 1 });
});
describe('email action token retries', () => {
  it('serializes per-account issuance and persists only the hash; old links remain valid', async () => {
    const token = await reserveEmailActionToken('u1', 'EMAIL_VERIFICATION', 300_000);
    expect(token).toBeTruthy();
    expect(tx.$queryRaw.mock.calls[0][0].join('?')).toContain('FOR UPDATE');
    expect(tx.$queryRaw.mock.calls[0][1]).toBe('u1');
    expect(tx.authActionToken.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      userId: 'u1', tokenHash: crypto.createHash('sha256').update(token!).digest('hex'),
    }) });
    expect(tx.authActionToken.updateMany).not.toHaveBeenCalled();
  });
  it('rejects retries during the durable cooldown before minting a second token', async () => {
    tx.authActionToken.findFirst.mockResolvedValue({ id: 'recent' });
    await expect(reserveEmailActionToken('u1', 'PASSWORD_RESET', 300_000)).rejects.toMatchObject({ code: 'email_retry_later', status: 429 });
    expect(tx.authActionToken.create).not.toHaveBeenCalled();
  });
  it('does not issue a verification link for an already verified user', async () => {
    tx.user.findUnique.mockResolvedValue({ status: 'ACTIVE', emailVerified: true });
    expect(await reserveEmailActionToken('u1', 'EMAIL_VERIFICATION', 300_000)).toBeNull();
    expect(tx.authActionToken.create).not.toHaveBeenCalled();
  });
  it('consumes one link and invalidates siblings only after a successful action', async () => {
    tx.authActionToken.findUnique.mockResolvedValue({ id: 't1', type: 'PASSWORD_RESET', userId: 'u1', usedAt: null, expiresAt: new Date(Date.now() + 60_000) });
    const action = vi.fn().mockResolvedValue('ok');
    expect(await consumeAuthActionToken('test-token', 'PASSWORD_RESET', action)).toBe('ok');
    expect(tx.authActionToken.findUnique).toHaveBeenCalledTimes(2);
    expect(tx.authActionToken.updateMany).toHaveBeenLastCalledWith({
      where: { userId: 'u1', type: 'PASSWORD_RESET', usedAt: null }, data: { usedAt: expect.any(Date) },
    });
  });
  it('rechecks the token after locking to reject a competing consumption', async () => {
    const row = { id: 't1', type: 'PASSWORD_RESET', userId: 'u1', usedAt: null, expiresAt: new Date(Date.now() + 60_000) };
    tx.authActionToken.findUnique.mockResolvedValueOnce(row).mockResolvedValueOnce({ ...row, usedAt: new Date() });
    const action = vi.fn();
    await expect(consumeAuthActionToken('test-token', 'PASSWORD_RESET', action)).rejects.toMatchObject({ code: 'invalid_reset_token' });
    expect(action).not.toHaveBeenCalled();
  });
});
