import type { Prisma } from '@prisma/client';

/** Serialize pair mutations even when a Match row doesn't yet exist. */
export async function lockRelationshipPairs(tx: Prisma.TransactionClient, pairs: readonly (readonly [string,string])[]) {
  const keys = [...new Set(pairs.filter(([a,b]) => a !== b).map(([a,b]) => 'simp-relationship:' + JSON.stringify([a,b].sort())))].sort();
  for (const key of keys) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}
