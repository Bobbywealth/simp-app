import type { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { AppError } from '../utils/errors.js';
import { getRealtimeServer } from '../sockets/realtime.js';

export const activeFamilyWhere = (userId: string, familyId: string, now = new Date()): Prisma.RefreshTokenWhereInput => ({
  userId, familyId, revokedAt: null, reuseDetectedAt: null, expiresAt: { gt: now },
});

/** Account state and session family are checked on every request, not held
 * in a process-local cache. Existing valid legacy refresh tokens can rotate
 * to sid-bearing access tokens; sid-less access tokens require a refresh. */
export async function requireActiveAccessSession(userId: string, familyId: string | undefined, db: Prisma.TransactionClient = prisma) {
  if (typeof userId !== 'string' || !userId || typeof familyId !== 'string' || !familyId) {
    throw new AppError('session_revoked', 401, 'Your session is no longer valid. Sign in again.');
  }
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      id: true, role: true, status: true, suspendedUntil: true, deletedAt: true,
      refreshTokens: { where: activeFamilyWhere(userId, familyId), select: { id: true }, take: 1 },
    },
  });
  if (!user || user.deletedAt || user.status === 'DELETED') throw new AppError('session_revoked', 401, 'Your session is no longer valid.');
  if (user.status === 'BANNED') throw new AppError('account_banned', 403, 'This account has been banned.');
  if (user.status !== 'ACTIVE') throw new AppError('account_suspended', 403, 'This account is currently suspended.');
  if (!user.refreshTokens.length) throw new AppError('session_revoked', 401, 'Your session has been revoked. Sign in again.');
  return user;
}

export function sessionRoom(userId: string, familyId: string) {
  return `session:${userId}:${familyId}`;
}
export function disconnectSessionFamily(userId: string, familyId: string) {
  getRealtimeServer()?.in(sessionRoom(userId, familyId)).disconnectSockets(true);
}
export function disconnectUserSessions(userId: string, exceptFamily?: string) {
  const room = getRealtimeServer()?.in(`user:${userId}`);
  if (!room) return;
  if (exceptFamily) room.except(sessionRoom(userId, exceptFamily)).disconnectSockets(true);
  else room.disconnectSockets(true);
}

/** Batch durable session validation for existing sockets on any API replica. */
export async function activeSocketFamilies(pairs: Array<{ userId: string; familyId: string }>) {
  const active = new Set<string>();
  const unique = [...new Map(pairs.map(p => [sessionRoom(p.userId,p.familyId),p])).values()];
  const now = new Date();
  for (let i=0; i<unique.length; i+=200) {
    const rows = await prisma.refreshToken.findMany({
      where: { revokedAt: null, reuseDetectedAt: null, expiresAt: { gt: now },
        OR: unique.slice(i,i+200).map(p=>({userId:p.userId,familyId:p.familyId})) },
      distinct: ['userId','familyId'], select: { userId:true,familyId:true },
    });
    for (const row of rows) active.add(sessionRoom(row.userId,row.familyId));
  }
  return active;
}
