import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { service, configured } = vi.hoisted(() => ({
  service: { requestPasswordReset: vi.fn() }, configured: vi.fn(),
}));
vi.mock('../src/services/auth.service.js', () => service);
vi.mock('../src/services/email.service.js', () => ({ emailConfigured: configured }));
vi.mock('../src/services/analytics.service.js', () => ({ trackAnalytics: vi.fn() }));
vi.mock('../src/config/db.js', () => ({ prisma: {} }));
vi.mock('../src/middleware/auth.js', () => ({ requireAuth: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../src/utils/jwt.js', () => ({ refreshTtlMs: () => 1000 }));
vi.mock('../src/config/env.js', () => ({ env: { NODE_ENV: 'test' } }));
const { authRouter } = await import('../src/routes/auth.routes.js');
const app = express();
app.use(express.json());
app.use('/auth', authRouter);
beforeEach(() => vi.resetAllMocks());

describe('password reset request response', () => {
  it('returns the same generic response independent of account, without waiting for provider', async () => {
    configured.mockReturnValue(true);
    service.requestPasswordReset.mockImplementation(() => new Promise(() => {}));
    const a = await request(app).post('/auth/forgot-password').send({ email: 'first@example.invalid' });
    const b = await request(app).post('/auth/forgot-password').send({ email: 'second@example.invalid' });
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(a.body).toEqual(b.body);
    expect(a.body.message).toContain('may arrive');
    expect(a.body.message).not.toContain('on its way');
  });
  it('reports a global outage for both addresses and never starts delivery', async () => {
    configured.mockReturnValue(false);
    const a = await request(app).post('/auth/forgot-password').send({ email: 'first@example.invalid' });
    const b = await request(app).post('/auth/forgot-password').send({ email: 'second@example.invalid' });
    expect(a.status).toBe(202);
    expect(b.body).toEqual(a.body);
    expect(a.body.message).toContain('temporarily unavailable');
    expect(service.requestPasswordReset).not.toHaveBeenCalled();
  });
});
