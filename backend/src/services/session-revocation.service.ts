import type { Prisma } from '@prisma/client';

/** Global lock order for account sessions: User row, then sorted family
 * advisory locks shared with push registration. All writers follow it. */
export async function lockSessionUser(tx: Prisma.TransactionClient, userId: string) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
}
export async function lockSessionFamily(tx: Prisma.TransactionClient, familyId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'push-session:' + familyId}))`;
}
type Scope = { onlyFamily?: string; exceptFamily?: string };
/** Caller already holds User row lock. Preserve old rotation timestamps,
 * but mark every ancestor invalid so even older grace logic cannot revive
 * it. reuseDetectedAt is also the existing family invalidation marker on
 * explicit logout; its presence is not evidence of theft. */
export async function revokeFamilyRowsLocked(tx: Prisma.TransactionClient, userId: string, scope: Scope = {}) {
  const where: Prisma.RefreshTokenWhereInput = { userId,
    ...(scope.onlyFamily ? { familyId: scope.onlyFamily } : scope.exceptFamily ? { familyId: { not: scope.exceptFamily } } : {}) };
  const affected = await tx.refreshToken.findMany({
    where: { ...where, OR: [{ revokedAt: null }, { revokedAt: { gt: new Date(Date.now()-30_000) }, reuseDetectedAt: null }] },
    distinct: ['familyId','deviceId','platform'],
    select: { familyId: true, deviceId: true, platform: true },
  });
  const families = [...new Set(affected.map(row=>row.familyId))];
  for (const family of families.sort()) await lockSessionFamily(tx,family);
  const now = new Date();
  const result = await tx.refreshToken.updateMany({
    where: { ...where, revokedAt: null }, data: { revokedAt: now, reuseDetectedAt: now },
  });
  await tx.refreshToken.updateMany({
    where: { ...where, revokedAt: { not: null }, reuseDetectedAt: null }, data: { reuseDetectedAt: now },
  });
  if (!scope.onlyFamily && !scope.exceptFamily) {
    await tx.pushToken.updateMany({where:{userId,active:true},data:{active:false}});
  } else {
    // Browser subscriptions belong to a single refresh family, independent
    // of native device tokens and surviving sessions on other devices.
    const webFamilies = [...new Set(affected.filter(row => row.platform === 'WEB').map(row => row.familyId))];
    if (webFamilies.length) await tx.pushToken.updateMany({ where: { userId, platform: 'WEB', sessionFamilyId: { in: webFamilies }, active: true }, data: { active: false } });
    for (const row of affected) {
      if (!row.deviceId || row.platform==='WEB') continue;
      const surviving=await tx.refreshToken.findFirst({where:{userId,deviceId:row.deviceId,platform:row.platform,revokedAt:null,reuseDetectedAt:null,expiresAt:{gt:now}},select:{id:true}});
      if (!surviving) await tx.pushToken.updateMany({where:{userId,deviceId:row.deviceId,platform:row.platform,active:true},data:{active:false}});
    }
  }
  return result.count;
}
