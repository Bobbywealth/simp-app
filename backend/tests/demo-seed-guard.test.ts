import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { AppError } from '../src/utils/errors.js';
const { tx, transaction, invalidateUserAuthCache } = vi.hoisted(() => {
  const tx = { user: { findUnique: vi.fn(), upsert: vi.fn() }, profile: { upsert: vi.fn() }, photo: { deleteMany: vi.fn(), createMany: vi.fn() }, refreshToken: { updateMany: vi.fn() } };
  return { tx, transaction: vi.fn(async (fn: any) => fn(tx)), invalidateUserAuthCache: vi.fn() };
});
vi.mock('../src/config/db.js', () => ({ prisma: { $transaction: transaction } }));
vi.mock('bcryptjs', () => ({ default: { hash: vi.fn(async () => 'synthetic-hash') } }));
vi.mock('../src/middleware/auth.js', () => ({
  invalidateUserAuthCache,
  requireAuth: (req: any, res: any, next: any) => { if (!req.headers['x-role']) return res.sendStatus(401); req.role = req.headers['x-role']; next(); },
  requireRole: (...roles: string[]) => (req: any, res: any, next: any) => roles.includes(req.role) ? next() : res.sendStatus(403),
}));
const { demoRouter } = await import('../src/routes/demo.routes.js');
const app = express();
app.use(express.json());
app.use(demoRouter);
app.use((err: any, _req: any, res: any, _next: any) => res.sendStatus(err instanceof AppError ? err.status : err instanceof ZodError ? 400 : 500));
const payload = { email: 'review@sim-p.app', password: 'Synthetic-test-only-123', birthDate: '1995-01-15', displayName: 'Synthetic reviewer', city: 'Test City', occupation: 'Test' };
const seed = (role?: string, body = payload) => { const r = request(app).post('/demo/seed').send(body); return role ? r.set('x-role', role) : r; };
const prior = process.env.ENABLE_DEMO_SEED;
beforeEach(() => { process.env.ENABLE_DEMO_SEED = 'true'; tx.user.findUnique.mockResolvedValue(null); tx.user.upsert.mockResolvedValue({ id: 'synthetic-id', email: payload.email }); });
afterEach(() => { if (prior === undefined) delete process.env.ENABLE_DEMO_SEED; else process.env.ENABLE_DEMO_SEED = prior; });
describe('reviewer seeding guard', () => {
  it('is unavailable when disabled, even to super admins', async () => { process.env.ENABLE_DEMO_SEED = 'false'; expect((await seed('SUPER_ADMIN')).status).toBe(404); expect(transaction).not.toHaveBeenCalled(); });
  it('requires authentication and specifically a super admin', async () => { expect((await seed()).status).toBe(401); expect((await seed('USER')).status).toBe(403); expect((await seed('ADMIN')).status).toBe(403); expect(transaction).not.toHaveBeenCalled(); });
  it('rejects arbitrary accounts and invalid or underage birthdates', async () => { expect((await seed('SUPER_ADMIN', { ...payload, email: 'different@example.test' })).status).toBe(400); expect((await seed('SUPER_ADMIN', { ...payload, birthDate: '2019-01-15' })).status).toBe(400); expect((await seed('SUPER_ADMIN', { ...payload, birthDate: '1995-02-30' })).status).toBe(400); expect(transaction).not.toHaveBeenCalled(); });
  it('rejects a weak password before any credentials or sessions are modified', async () => { expect((await seed('SUPER_ADMIN', { ...payload, password: 'lowercase-password' })).status).toBe(400); expect(transaction).not.toHaveBeenCalled(); });
  it('does not replace credentials of a non-member account', async () => { tx.user.findUnique.mockResolvedValue({ role: 'ADMIN' }); expect((await seed('SUPER_ADMIN')).status).toBe(403); expect(tx.user.upsert).not.toHaveBeenCalled(); });
  it('uses a single transaction and approved static synthetic assets', async () => { expect((await seed('SUPER_ADMIN')).status).toBe(200); expect(transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' }); expect(tx.user.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { email: payload.email }, update: expect.objectContaining({ passwordHash: 'synthetic-hash' }), create: expect.objectContaining({ passwordHash: 'synthetic-hash' }) })); expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({ where: { userId: 'synthetic-id' }, data: { revokedAt: expect.any(Date), reuseDetectedAt: expect.any(Date), replacedById: null } }); expect(invalidateUserAuthCache).toHaveBeenCalledWith('synthetic-id'); expect(tx.photo.createMany.mock.calls[0][0].data.every((p: any) => p.status === 'APPROVED')).toBe(true); });
});
