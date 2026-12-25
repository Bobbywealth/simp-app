import { beforeEach, describe, expect, it, vi } from 'vitest';

const { env, prisma, logger } = vi.hoisted(() => ({
  env: {
    NODE_ENV: 'production', EMAIL_PROVIDER: 'resend', EMAIL_FROM: 'sender@example.invalid',
    RESEND_API_KEY: 'mock-only-key', EMAIL_WEBHOOK_URL: undefined as string | undefined,
    FRONTEND_URL: 'https://example.invalid',
  },
  prisma: { user: { findUnique: vi.fn() } },
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock('../src/config/env.js', () => ({ env }));
vi.mock('../src/config/db.js', () => ({ prisma }));
vi.mock('../src/utils/logger.js', () => ({ logger }));
const { sendVerificationEmail, sendPasswordResetEmail, emailConfigured } = await import('../src/services/email.service.js');

const fetchMock = vi.fn();
const token = 'synthetic-secret-link-token';
const recipient = 'recipient@example.invalid';
beforeEach(() => {
  vi.resetAllMocks();
  env.EMAIL_PROVIDER = 'resend';
  env.RESEND_API_KEY = 'mock-only-key';
  env.EMAIL_FROM = 'sender@example.invalid';
  prisma.user.findUnique.mockResolvedValue(null);
  fetchMock.mockResolvedValue(new Response(null, { status: 202 }));
  vi.stubGlobal('fetch', fetchMock);
});
describe('transactional email delivery', () => {
  it('accepts a provider submission without logging recipient or token', async () => {
    expect(emailConfigured()).toBe(true);
    await sendVerificationEmail(recipient, token);
    expect(fetchMock).toHaveBeenCalledWith('https://api.resend.com/emails', expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) }));
    expect(logger.info).not.toHaveBeenCalled();
  });
  it.each(['disabled', 'console'])('does not pretend %s delivered', async (provider) => {
    env.EMAIL_PROVIDER = provider;
    expect(emailConfigured()).toBe(false);
    await expect(sendVerificationEmail(recipient, token)).rejects.toMatchObject({ code: 'email_unavailable' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });
  it('requires actual Resend credentials and sender config, not merely provider choice', async () => {
    env.RESEND_API_KEY = '';
    expect(emailConfigured()).toBe(false);
    await expect(sendVerificationEmail(recipient, token)).rejects.toMatchObject({ code: 'email_unavailable' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('reports bounced recipients as suppressed, not delivered', async () => {
    prisma.user.findUnique.mockResolvedValue({ emailBounceAt: new Date(), emailBounceType: 'bounce' });
    await expect(sendVerificationEmail(recipient, token)).rejects.toMatchObject({ code: 'email_delivery_suppressed' });
    await expect(sendPasswordResetEmail(recipient, token)).rejects.toMatchObject({ code: 'email_delivery_suppressed' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(recipient);
  });
  it('redacts provider failures and treats unknown acceptance as unconfirmed', async () => {
    fetchMock.mockRejectedValue(new Error(`${recipient} ${token}`));
    await expect(sendVerificationEmail(recipient, token)).rejects.toMatchObject({ code: 'email_delivery_unconfirmed' });
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(token);
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(recipient);
  });
  it('does not expose a failed provider response body', async () => {
    fetchMock.mockResolvedValue(new Response(token, { status: 400 }));
    await expect(sendVerificationEmail(recipient, token)).rejects.toMatchObject({ code: 'email_delivery_failed' });
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(token);
  });
});
