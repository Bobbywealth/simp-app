import crypto from 'node:crypto';
import type { AuthTokenType, Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { AppError } from '../utils/errors.js';

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

export async function createAuthActionToken(
  userId: string,
  type: AuthTokenType,
  ttlMs: number,
): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + ttlMs);

  await prisma.$transaction([
    prisma.authActionToken.updateMany({
      where: { userId, type, usedAt: null },
      data: { usedAt: new Date() },
    }),
    prisma.authActionToken.create({ data: { userId, type, tokenHash, expiresAt } }),
  ]);

  return token;
}


type EmailActionType = Extract<AuthTokenType, 'EMAIL_VERIFICATION' | 'PASSWORD_RESET'>;
const isEmailAction = (type: AuthTokenType): type is EmailActionType =>
  type === 'EMAIL_VERIFICATION' || type === 'PASSWORD_RESET';
const EMAIL_RETRY_MS = 60_000;

// Serialize issuance and consumption per account across all API instances.
// Store only a hash, and do not revoke a previously delivered link on a retry.
export async function reserveEmailActionToken(
  userId: string,
  type: EmailActionType,
  ttlMs: number,
): Promise<string | null> {
  const token = crypto.randomBytes(32).toString('base64url');
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
    const user = await tx.user.findUnique({ where: { id: userId }, select: { status: true, emailVerified: true } });
    if (!user || user.status !== 'ACTIVE') {
      throw new AppError('email_unavailable', 503, 'Email delivery is temporarily unavailable.');
    }
    if (type === 'EMAIL_VERIFICATION' && user.emailVerified) return null;
    const recent = await tx.authActionToken.findFirst({
      where: { userId, type, createdAt: { gt: new Date(Date.now() - EMAIL_RETRY_MS) } },
      orderBy: { createdAt: 'desc' },
    });
    if (recent) {
      throw new AppError('email_retry_later', 429, 'Please wait at least a minute between email requests.');
    }
    await tx.authActionToken.create({
      data: { userId, type, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + ttlMs) },
    });
    return token;
  });
}

export async function consumeAuthActionToken<T>(
  token: string,
  type: AuthTokenType,
  action: (tx: Prisma.TransactionClient, userId: string) => Promise<T>,
): Promise<T> {
  const tokenHash = hashToken(token);
  return prisma.$transaction(async (tx) => {
    let record = await tx.authActionToken.findUnique({ where: { tokenHash } });
    if (record && record.type === type && isEmailAction(type)) {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${record.userId} FOR UPDATE`;
      record = await tx.authActionToken.findUnique({ where: { tokenHash } });
    }
    if (!record || record.type !== type || record.usedAt || record.expiresAt <= new Date()) {
      throw new AppError(
        type === 'PASSWORD_RESET' ? 'invalid_reset_token' : 'invalid_verification_token',
        400,
        'This link is invalid or has expired.',
      );
    }

    const consumed = await tx.authActionToken.updateMany({
      where: { id: record.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (consumed.count !== 1) {
      throw new AppError('token_already_used', 409, 'This link has already been used.');
    }
    const result = await action(tx, record.userId);
    if (isEmailAction(type)) {
      // One successful verification/reset invalidates every sibling link.
      await tx.authActionToken.updateMany({
        where: { userId: record.userId, type, usedAt: null },
        data: { usedAt: new Date() },
      });
    }
    return result;
  });
}
