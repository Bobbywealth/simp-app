import { env } from '../config/env.js';
import { passwordResetEmail, verificationEmail } from './email-templates.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

export function emailConfigured(): boolean {
  return Boolean(
    (env.EMAIL_PROVIDER === 'resend' && env.RESEND_API_KEY && env.EMAIL_FROM) ||
    (env.EMAIL_PROVIDER === 'webhook' && env.EMAIL_WEBHOOK_URL && env.EMAIL_FROM)
  );
}

export function assertEmailConfigured(): void {
  if (!emailConfigured()) {
    throw new AppError('email_unavailable', 503, 'Email delivery is temporarily unavailable. Please try again later.');
  }
}

export async function sendEmail(message: EmailMessage): Promise<void> {
  assertEmailConfigured();
  const provider = env.EMAIL_PROVIDER;
  const resend = provider === 'resend';
  let response: Response;
  try {
    response = await fetch(resend ? 'https://api.resend.com/emails' : env.EMAIL_WEBHOOK_URL!, {
      method: 'POST',
      headers: resend
        ? { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' }
        : { 'Content-Type': 'application/json' },
      body: JSON.stringify(resend ? {
        from: env.EMAIL_FROM,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
      } : message),
      signal: AbortSignal.timeout(8_000),
      redirect: 'error',
    });
  } catch {
    // Never log recipients, message bodies, link tokens or provider exceptions.
    logger.error({ event: 'email_delivery_unconfirmed', provider });
    throw new AppError('email_delivery_unconfirmed', 503, 'Email delivery could not be confirmed. Please check your inbox before trying again.');
  }
  if (!response.ok) {
    logger.error({ event: 'email_delivery_failed', provider, status: response.status });
    throw new AppError('email_delivery_failed', 502, 'We could not send that email. Try again later.');
  }
}

export async function sendVerificationEmail(to: string, token: string): Promise<void> {
  const url = `${env.FRONTEND_URL.replace(/\/$/, '')}/verify-email?token=${encodeURIComponent(token)}`;
  if (await recipientBounced(to)) {
    logger.warn({ event: 'verification_email_skipped_bounced' });
    throw new AppError('email_delivery_suppressed', 503, 'Email delivery is temporarily unavailable for this address.');
  }
  const template = verificationEmail({ to, verifyUrl: url });
  await sendEmail({ to, subject: template.subject, text: template.text, html: template.html });
}

export async function sendPasswordResetEmail(to: string, token: string): Promise<void> {
  if (!to.includes('@') || await recipientBounced(to)) {
    logger.warn({ event: 'password_reset_email_suppressed' });
    throw new AppError('email_delivery_suppressed', 503, 'Email delivery is temporarily unavailable.');
  }
  const url = `${env.FRONTEND_URL.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(token)}`;
  const template = passwordResetEmail({ to, resetUrl: url });
  await sendEmail({ to, subject: template.subject, text: template.text, html: template.html });
}

/**
 * Returns true when the recipient has a recent hard bounce or spam
 * complaint and shouldn't receive further transactional mail until
 * they re-verify. The webhook handler clears these flags on the next
 * successful delivery.
 */
export async function recipientBounced(email: string): Promise<boolean> {
  // Lazy import to keep this module free of circular Prisma deps at
  // boot — the service file is loaded before the client in tests.
  const { prisma } = await import('../config/db.js');
  const user = await prisma.user.findUnique({
    where: { email },
    select: { emailBounceAt: true, emailBounceType: true },
  });
  if (!user?.emailBounceAt) return false;
  // Hard bounces and complaints stay sticky for 7 days. After that
  // we re-attempt; a successful delivery clears the flag.
  const ageMs = Date.now() - user.emailBounceAt.getTime();
  return ageMs < 7 * 24 * 60 * 60 * 1_000;
}
