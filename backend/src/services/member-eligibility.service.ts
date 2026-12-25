import type { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { AppError } from '../utils/errors.js';
import { discoveryAudience, sameDemoAudience } from '../utils/demo-accounts.js';
import { publicPhotoWhere } from './photo-visibility.js';
import { activeFamilyWhere } from './session-access.service.js';

type Db = Prisma.TransactionClient;
type LegalDoc = { id: string; version: string; type: string };
export type LegalContext = { now: Date; tos: LegalDoc | null; privacy: LegalDoc | null };
export type MemberContext = LegalContext & { email: string };

export function currentDocQuery(type: 'tos' | 'privacy', now = new Date()) {
  return { where: { type, effectiveAt: { lte: now } }, orderBy: [{ effectiveAt: 'desc' as const }, { id: 'desc' as const }] };
}

export async function currentLegalContext(db: Db = prisma, now = new Date()): Promise<LegalContext> {
  const [tos, privacy] = await Promise.all([
    db.tosVersion.findFirst({ ...currentDocQuery('tos', now), select: { id: true, version: true, type: true } }),
    db.tosVersion.findFirst({ ...currentDocQuery('privacy', now), select: { id: true, version: true, type: true } }),
  ]);
  return { now, tos, privacy };
}

// DOBs are date-only values. Using calendar dates avoids approximate ages
// (including Feb 29 birthdays) and does not consider future birthdays adult.
export function adultBirthDateCutoff(now: Date) {
  const year = now.getUTCFullYear() - 18;
  const month = now.getUTCMonth();
  const day = Math.min(now.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
  return new Date(Date.UTC(year, month, day, 23, 59, 59, 999));
}
export function isAdultBirthDate(birthDate: Date | null | undefined, now = new Date()) {
  const oldest = new Date(Date.UTC(now.getUTCFullYear()-100, now.getUTCMonth(), now.getUTCDate()));
  return birthDate instanceof Date && Number.isFinite(birthDate.getTime()) && birthDate >= oldest && birthDate <= adultBirthDateCutoff(now);
}

function eligibilitySelect(legal: LegalContext, sessionFamilyId?: string, userId?: string) {
  return {
    id: true, email: true, emailVerified: true, status: true, deletedAt: true, ageConfirmedAt: true,
    refreshTokens: sessionFamilyId && userId ? {where:activeFamilyWhere(userId,sessionFamilyId),select:{id:true},take:1} : false,
    profile: { select: { displayName: true, bio: true, city: true, birthDate: true, profileCompletedAt: true } },
    tosAcceptances: {
      where: { tosVersionId: { in: [legal.tos?.id, legal.privacy?.id].filter((id): id is string => Boolean(id)) } },
      select: { tosVersionId: true, type: true, version: true },
    },
    photos: { where: { status: 'PENDING' }, select: { id: true }, take: 1 },
    _count: { select: { photos: { where: publicPhotoWhere() }, prompts: true, interests: true } },
  } satisfies Prisma.UserSelect;
}
type MemberRow = Prisma.UserGetPayload<{ select: ReturnType<typeof eligibilitySelect> }>;
function missingProfile(row: MemberRow) {
  const missing: string[] = [];
  if (!row.profile) missing.push('profile');
  else {
    if (!row.profile.displayName.trim()) missing.push('displayName');
    if (!row.profile.bio || row.profile.bio.trim().length < 20) missing.push('bio');
    if (!row.profile.city?.trim()) missing.push('city');
  }
  if (row._count.photos < 1) missing.push(row.photos.length ? 'photo_review_pending' : 'photo');
  if (row._count.interests < 3) missing.push('interests');
  if (row._count.prompts < 1) missing.push('prompt');
  return missing;
}
function accepted(row: MemberRow, doc: LegalDoc | null) {
  return Boolean(doc && row.tosAcceptances.some((a) => a.tosVersionId === doc.id && a.type === doc.type && a.version === doc.version));
}
export function legalMissing(row: MemberRow, legal: LegalContext) {
  const missing: string[] = [];
  if (!row.ageConfirmedAt) missing.push('age');
  if (!accepted(row, legal.tos)) missing.push('tos');
  if (!accepted(row, legal.privacy)) missing.push('privacy');
  return missing;
}
function eligible(row: MemberRow, legal: LegalContext) {
  return row.status === 'ACTIVE' && !row.deletedAt && row.emailVerified &&
    isAdultBirthDate(row.profile?.birthDate, legal.now) && !legalMissing(row, legal).length && !missingProfile(row).length;
}

/** Shared, live actor gate. No cached auth role, badge or demo bypass. */
export async function assertMemberEligibility(userId: string, db: Db = prisma, legal?: LegalContext, sessionFamilyId?: string): Promise<MemberContext> {
  const context = legal ?? await currentLegalContext(db);
  const row = await db.user.findUnique({ where: { id: userId }, select: eligibilitySelect(context,sessionFamilyId,userId) });
  if (!row || row.status !== 'ACTIVE' || row.deletedAt) throw new AppError('account_unavailable', 403, 'This account is unavailable.');
  if(sessionFamilyId!==undefined&&!row.refreshTokens?.length)throw new AppError('session_revoked',401,'Your session has been revoked.');
  if (!row.emailVerified) throw new AppError('email_verification_required', 403, 'Verify your email to use this feature.');
  if (!row.profile) throw new AppError('profile_required', 409, 'Create your profile first.');
  if (!isAdultBirthDate(row.profile.birthDate, context.now)) throw new AppError('adult_profile_required', 403, 'SIMP is for adults 18 and older. Review your date of birth.');
  const missing = legalMissing(row, context);
  if (missing.length) throw new AppError('legal_compliance_required', 451, 'Complete age confirmation and accept the current legal documents.', {
    details: { missing, currentVersions: { tos: context.tos?.version ?? null, privacy: context.privacy?.version ?? null } },
  });
  const profileMissing = missingProfile(row);
  if (profileMissing.length) {
    const pendingOnly = profileMissing.length === 1 && profileMissing[0] === 'photo_review_pending';
    throw new AppError(pendingOnly ? 'photo_review_pending' : 'profile_incomplete', 409, pendingOnly ? 'Your profile photo is under review. You can use member features after approval.' : 'Complete your profile to use this feature.', {
    details: { missing: profileMissing, percent: Math.max(0, Math.min(100, Math.round((6 - profileMissing.length) / 6 * 100))) },
    });
  }
  return { ...context, email: row.email };
}

/** Coarse DB predicate for member-visible lists; exact checks are reapplied
 * in a bounded batch before returning records (counts and trimmed strings). */
export function eligibleMemberWhere(legal: LegalContext, viewerEmail?: string): Prisma.UserWhereInput {
  if (!legal.tos || !legal.privacy) return { id: { in: [] } };
  const acceptance = (doc: LegalDoc): Prisma.TosAcceptanceWhereInput => ({ tosVersionId: doc.id, type: doc.type, version: doc.version });
  return {
    status: 'ACTIVE', deletedAt: null, emailVerified: true, ageConfirmedAt: { not: null },
    profile: { is: { birthDate: { lte: adultBirthDateCutoff(legal.now) }, displayName: { not: '' }, bio: { not: null }, city: { not: null } } },
    photos: { some: publicPhotoWhere() }, prompts: { some: {} }, interests: { some: {} },
    AND: [
      { tosAcceptances: { some: acceptance(legal.tos) } },
      { tosAcceptances: { some: acceptance(legal.privacy) } },
      ...(viewerEmail !== undefined ? [discoveryAudience(viewerEmail)] : []),
    ],
  };
}
export async function eligibleMemberIds(ids: string[], legal: LegalContext, viewerEmail?: string, db: Db = prisma): Promise<Set<string>> {
  if (!ids.length || !legal.tos || !legal.privacy) return new Set();
  const rows = await db.user.findMany({ where: { id: { in: [...new Set(ids)] }, ...eligibleMemberWhere(legal, viewerEmail) }, select: eligibilitySelect(legal) });
  return new Set(rows.filter((row) => eligible(row, legal) && (viewerEmail === undefined || sameDemoAudience(viewerEmail, row.email))).map((row) => row.id));
}
export async function counterpartEligible(id: string, context: MemberContext, db: Db = prisma) {
  return (await eligibleMemberIds([id], context, context.email, db)).has(id);
}
export async function requireEligiblePair(actorId: string, otherId: string, db: Db = prisma) {
  const context = await assertMemberEligibility(actorId, db);
  if (!(await counterpartEligible(otherId, context, db))) throw new AppError('recipient_unavailable', 409, 'This member is no longer available.');
  return context;
}
