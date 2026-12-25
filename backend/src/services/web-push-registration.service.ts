import { prisma } from '../config/db.js';
import { lockSessionUser, lockSessionFamily } from './session-revocation.service.js';
import { activeFamilyWhere } from './session-access.service.js';
import { AppError } from '../utils/errors.js';
import { validatedWebPushEndpoint } from '../utils/web-push-endpoint.js';

type Input = { endpoint: string; keys: { p256dh: string; auth: string }; deviceId?: string; deviceName?: string; expectedUserId?: string };

export async function registerWebPush(userId: string, familyId: string | undefined, input: Input) {
  const endpoint = validatedWebPushEndpoint(input.endpoint);
  if (!endpoint) throw new AppError('push_endpoint_unsupported', 400, 'This browser push service is unsupported.');
  if (input.expectedUserId && input.expectedUserId !== userId) throw new AppError('push_account_changed', 409, 'Your active account changed.');
  if (!familyId) throw new AppError('invalid_token', 401, 'Sign in again.');
  return prisma.$transaction(async (tx) => {
    await lockSessionUser(tx,userId);
    await lockSessionFamily(tx,familyId);
    const session = await tx.refreshToken.findFirst({
      where: { ...activeFamilyWhere(userId,familyId), platform: 'WEB', user: { status: 'ACTIVE', deletedAt: null } }, select: { id: true },
    });
    if (!session) throw new AppError('push_session_unavailable', 409, 'Sign in again before enabling browser notifications.');
    const subscription = { endpoint, keys: input.keys };
    const token = await tx.pushToken.upsert({
      where: { endpoint },
      create: { token: 'webpush:' + endpoint, endpoint, subscription, userId, platform: 'WEB', sessionFamilyId: familyId, deviceId: input.deviceId, deviceName: input.deviceName },
      update: {},
      select: { id: true, userId: true, platform: true },
    });
    if (token.userId !== userId || token.platform !== 'WEB') {
      throw new AppError('push_token_account_conflict', 409, 'This subscription belongs to a different account.');
    }
    return tx.pushToken.update({
      where: { id: token.id },
      data: { subscription, sessionFamilyId: familyId, deviceId: input.deviceId, deviceName: input.deviceName, active: true, lastSeenAt: new Date() },
      select: { id: true, endpoint: true, active: true },
    });
  });
}

export async function revokeWebPush(userId: string, familyId: string | undefined, input: Pick<Input, 'endpoint' | 'expectedUserId'>) {
  const endpoint = validatedWebPushEndpoint(input.endpoint);
  if (!endpoint || !familyId || (input.expectedUserId && input.expectedUserId !== userId)) return false;
  const result = await prisma.pushToken.updateMany({
    where: { endpoint, userId, platform: 'WEB', sessionFamilyId: familyId }, data: { active: false },
  });
  return result.count > 0;
}

export async function webPushActive(userId: string, familyId: string | undefined, input: Pick<Input, 'endpoint' | 'expectedUserId'>) {
  const endpoint = validatedWebPushEndpoint(input.endpoint);
  if (!endpoint || !familyId || (input.expectedUserId && input.expectedUserId !== userId)) return false;
  const session = await prisma.refreshToken.findFirst({ where: { ...activeFamilyWhere(userId,familyId), platform: 'WEB', user: { status: 'ACTIVE', deletedAt: null } }, select: { id: true } });
  if (!session) return false;
  const row = await prisma.pushToken.findFirst({
    where: { userId, platform: 'WEB', endpoint, sessionFamilyId: familyId, active: true }, select: { id: true },
  });
  return Boolean(row);
}
