import { prisma } from '../config/db.js';
import { AppError } from '../utils/errors.js';
import { lockSessionUser, lockSessionFamily, revokeFamilyRowsLocked } from './session-revocation.service.js';
import { activeFamilyWhere, disconnectSessionFamily } from './session-access.service.js';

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
  if (input.token.startsWith('webpush:')) throw new AppError('invalid_push_token', 400, 'Invalid native token.');
  if (input.expectedUserId && input.expectedUserId !== userId) throw new AppError('push_account_changed', 409, 'The active account changed.');
  if (!familyId) throw new AppError('invalid_token', 401, 'Sign in again to register this device.');
  return prisma.$transaction(async (tx) => {
    await lockSessionUser(tx,userId);
    await lockSessionFamily(tx,familyId);
    const session = await tx.refreshToken.findFirst({
      where: { ...activeFamilyWhere(userId,familyId), user: { status:'ACTIVE',deletedAt:null } },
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
  const result=await prisma.$transaction(async(tx)=>{
    const initial=await tx.refreshToken.findUnique({where:{tokenHash},select:{userId:true}});
    if(!initial)return null;
    await lockSessionUser(tx,initial.userId);
    const session=await tx.refreshToken.findUnique({where:{tokenHash}});
    if(!session||session.userId!==initial.userId||session.expiresAt<=new Date()||session.reuseDetectedAt)return null;
    if(session.revokedAt&&(!session.replacedById||Date.now()-session.revokedAt.getTime()>30_000))return null;
    await revokeFamilyRowsLocked(tx,session.userId,{onlyFamily:session.familyId});
    return {userId:session.userId,familyId:session.familyId};
  });
  if(result)disconnectSessionFamily(result.userId,result.familyId);
}
