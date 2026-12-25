import { prisma } from '../config/db.js';
import { AppError } from '../utils/errors.js';

type NativeInput = {
  token: string;
  expectedUserId?: string;
  deviceId?: string;
  deviceName?: string;
  platform: 'IOS' | 'ANDROID';
};

/** The same family lock is taken by logout; an old access JWT cannot revive
 * a token once that family has been revoked. Never transfer token ownership. */
export async function registerNativePushToken(userId: string, familyId: string | undefined, input: NativeInput) {
  if (input.expectedUserId && input.expectedUserId !== userId) throw new AppError('push_account_changed', 409, 'The active account changed.');
  if (!familyId) throw new AppError('invalid_token', 401, 'Sign in again to register this device.');
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'push-session:' + familyId}))`;
    const session = await tx.refreshToken.findFirst({
      where: { userId, familyId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { deviceId: true, platform: true },
    });
    if (!session || !session.deviceId || session.platform !== input.platform || (input.deviceId && input.deviceId !== session.deviceId)) {
      throw new AppError('push_session_unavailable', 409, 'Sign in again on this device before enabling notifications.');
    }
    const token = await tx.pushToken.upsert({
      where: { token: input.token },
      create: { userId, token: input.token, deviceId: session.deviceId, deviceName: input.deviceName, platform: input.platform },
      update: {},
      select: { id: true, userId: true },
    });
    if (token.userId !== userId) throw new AppError('push_token_account_conflict', 409, 'This device token belongs to a different account.');
    const updated = await tx.pushToken.update({
      where: { id: token.id }, data: { deviceId: session.deviceId, deviceName: input.deviceName, platform: input.platform, active: true, lastSeenAt: new Date() },
      select: { id: true, active: true },
    });
    // A refresh/rotation may create a replacement provider token. Do not keep
    // an old token on this same account/device active after replacement.
    await tx.pushToken.updateMany({
      where: { userId, deviceId: session.deviceId, platform: input.platform, id: { not: token.id } },
      data: { active: false },
    });
    return updated;
  });
}

/** Revoke the refresh family and this authenticated native device's tokens
 * in one transaction. A concurrent registration shares the family lock. */
export async function revokeSessionAndNativePush(tokenHash: string) {
  await prisma.$transaction(async (tx) => {
    const session = await tx.refreshToken.findUnique({
      where: { tokenHash },
      select: { userId: true, familyId: true, deviceId: true, platform: true, revokedAt: true, expiresAt: true, replacedById: true },
    });
    if (!session || session.expiresAt <= new Date()) return;
    // A just-rotated token may be in flight from this device; a historical
    // revoked token cannot indefinitely disable a newer session.
    if (session.revokedAt && (!session.replacedById || Date.now() - session.revokedAt.getTime() > 15_000)) return;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'push-session:' + session.familyId}))`;
    await tx.refreshToken.updateMany({
      where: { userId: session.userId, familyId: session.familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (session.deviceId && session.platform !== 'WEB') {
      await tx.pushToken.updateMany({
        where: { userId: session.userId, deviceId: session.deviceId, platform: session.platform },
        data: { active: false },
      });
    }
  });
}
