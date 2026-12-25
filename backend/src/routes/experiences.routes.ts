import { Router } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { NotificationType, Prisma } from '@prisma/client';
import { isTrustedExperienceCover, publicExperience } from '../services/member-media.js';
import { publicPhotoWhere } from '../services/photo-visibility.js';
import { prisma } from '../config/db.js';
import { requireAuth, requireRole, type AuthedRequest } from '../middleware/auth.js';
import { requireMemberEligibility, memberContext } from '../middleware/member-eligibility.js';
import { eligibleMemberWhere, eligibleMemberIds, counterpartEligible, assertMemberEligibility, type MemberContext } from '../services/member-eligibility.service.js';
import { lockRelationshipPairs } from '../services/relationship-lock.js';
import { AppError } from '../utils/errors.js';
import { notify, createNotification, dispatchNotification } from '../services/notification.service.js';
import { getRealtimeServer } from '../sockets/realtime.js';
import { isDemoAccount, isSimulatedHost, sameDemoAudience } from '../utils/demo-accounts.js';

export const experiencesRouter = Router();

const experienceCategory = z.enum([
  'DINNER',
  'DRINKS',
  'EVENT',
  'CONCERT',
  'TRAVEL',
  'SHOPPING',
  'ADVENTURE',
  'VIP',
  'OTHER',
]);

function calculateAge(birthDate: Date): number {
  const now = new Date();
  let age = now.getFullYear() - birthDate.getFullYear();
  const month = now.getMonth() - birthDate.getMonth();
  if (month < 0 || (month === 0 && now.getDate() < birthDate.getDate())) {
    age -= 1;
  }
  return age;
}

const hostSelect = {
  id: true,
  profile: { select: { displayName: true, birthDate: true } },
  photos: { where: publicPhotoWhere(), orderBy: { position: 'asc' as const }, take: 1, select: { url: true } },
};

type HostRow = {
  id: string;
  profile: { displayName: string; birthDate: Date } | null;
  photos: { url: string }[];
};

function shapeHost(host: HostRow) {
  return {
    id: host.id,
    displayName: host.profile?.displayName ?? null,
    age: host.profile ? calculateAge(host.profile.birthDate) : null,
    photoUrl: host.photos[0]?.url ?? null,
  };
}

async function approvedCountsByExperience(experienceIds: string[]): Promise<Map<string, number>> {
  if (experienceIds.length === 0) return new Map();
  const counts = await prisma.experienceRequest.groupBy({
    by: ['experienceId'],
    where: { experienceId: { in: experienceIds }, status: 'APPROVED' },
    _count: { _all: true },
  });
  return new Map(counts.map((c) => [c.experienceId, c._count._all]));
}

/** Loads an experience and ensures the caller is its host. */
async function getHostedExperience(experienceId: string, userId: string, db: Prisma.TransactionClient = prisma) {
  const experience = await db.experience.findUnique({ where: { id: experienceId } });
  if (!experience) {
    throw new AppError('experience_not_found', 404, 'Experience not found.');
  }
  if (experience.hostId !== userId) {
    throw new AppError('not_host', 403, 'Only the host can manage this experience.');
  }
  return experience;
}

/** Lock a plan before reading/changing its capacity or participants. */
async function lockPlan(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM "Experience" WHERE id = ${id} FOR UPDATE`;
}

/** Caller holds the pair lock. Never revive an unmatched or blocked row. */
async function ensurePlanConnection(tx: Prisma.TransactionClient, a: string, b: string, experienceId: string) {
  const [userAId,userBId] = [a,b].sort() as [string,string];
  const match = await tx.match.findUnique({ where: { userAId_userBId: { userAId,userBId } } });
  if (!match) return tx.match.create({data:{userAId,userBId,kind:'PLAN',experienceId,conversation:{create:{}}}});
  if (!match.isActive) return null;
  await tx.conversation.createMany({data:[{matchId:match.id}],skipDuplicates:true});
  return match;
}

async function stillUnblocked(a:string,b:string) {
  const blocked = await prisma.block.findFirst({where:{OR:[{blockerId:a,blockedId:b},{blockerId:b,blockedId:a}]},select:{id:true}});
  return !blocked;
}

/** Recheck the live actor/session and counterpart inside the mutation, after locks. */
async function eligiblePlanPair(tx:Prisma.TransactionClient, req:AuthedRequest, otherId:string) {
  const context = await assertMemberEligibility(req.userId!,tx,undefined,req.sessionFamilyId);
  if (!await counterpartEligible(otherId,context,tx)) throw new AppError('recipient_unavailable',409,'This member is no longer available.');
  return context;
}

// ---------------------------------------------------------------------------
// Browse user-hosted experiences
// ---------------------------------------------------------------------------

experiencesRouter.get('/experiences', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const input = z
      .object({
        cursor: z.string().optional(),
        city: z.string().trim().max(80).optional(),
        category: experienceCategory.optional(),
        limit: z.coerce.number().int().min(1).max(50).default(20),
      })
      .parse(req.query);
    const me = req.userId!;
    // Exclude hosts with a block relationship in either direction.
    const blockedIds = await prisma.block.findMany({
      where: { OR: [{ blockerId: me }, { blockedId: me }] },
      select: { blockerId: true, blockedId: true },
    });
    const excludedHostIds = new Set<string>();
    for (const b of blockedIds) {
      excludedHostIds.add(b.blockerId === me ? b.blockedId : b.blockerId);
    }

    const rows = await prisma.experience.findMany({
      where: {
        status: 'OPEN',
        isActive: true,
        // Test accounts see only sample plans; real members never see them.
        host: eligibleMemberWhere(memberContext(req), memberContext(req).email),
        startsAt: { gt: new Date() },
        hostId: { not: me, ...(excludedHostIds.size ? { notIn: [...excludedHostIds] } : {}) },
        ...(input.city ? { city: { equals: input.city, mode: 'insensitive' } } : {}),
        ...(input.category ? { category: input.category } : {}),
      },
      include: { host: { select: { ...hostSelect, email: true } } },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    const counts = await approvedCountsByExperience(page.map((r) => r.id));
    const eligible = await eligibleMemberIds(page.map((r) => r.hostId), memberContext(req), memberContext(req).email);
    const experiences = page.filter((r) => eligible.has(r.hostId)).map(({ host, ...r }) => ({
      ...publicExperience(r),
      venue: null,
      logistics: null,
      isDemo: isDemoAccount(host.email),
      host: shapeHost(host),
      approvedCount: counts.get(r.id) ?? 0,
    }));
    res.json({
      experiences,
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
      hasMore,
    });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// My experiences (hosted or joined)
// ---------------------------------------------------------------------------

experiencesRouter.get('/experiences/mine', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const input = z.object({ role: z.enum(['hosted', 'joined']).default('hosted') }).parse(req.query);
    const me = req.userId!;
    let context: MemberContext;
    try { context = await assertMemberEligibility(me); }
    catch (error) {
      if (!(error instanceof AppError)) throw error;
      // Existing owned/participating plan IDs remain available for cancel
      // or withdrawal, without exposing host cards or private logistics.
      const rows = await prisma.experience.findMany({
        where: input.role === 'hosted' ? { hostId: me } : { requests: { some: { requesterId: me, status: { in: ['PENDING','APPROVED'] } } } },
        select: { id: true, title: true, category: true, city: true, startsAt: true, status: true, isActive: true },
        orderBy: { createdAt: 'desc' }, take: 100,
      });
      return res.json({ experiences: rows, safetyOnly: true });
    }
    // Joined plans include the caller's own pending requests, not just approvals.
    // Exclude blocked hosts exactly as browsing/detail does; only the caller's
    // request status is projected. Pending rows never reveal private logistics.
    const blocks = await prisma.block.findMany({
      where: { OR: [{ blockerId: me }, { blockedId: me }] },
      select: { blockerId: true, blockedId: true },
    });
    const blockedIds = [...new Set(blocks.map((b) => b.blockerId === me ? b.blockedId : b.blockerId))];
    const rows = await prisma.experience.findMany({
      where: input.role === 'hosted'
        ? { hostId: me }
        : {
            requests: { some: { requesterId: me, status: { in: ['PENDING', 'APPROVED'] } } },
            host: eligibleMemberWhere(context, context.email),
            hostId: { notIn: blockedIds },
            isActive: true,
            status: { not: 'DRAFT' },
          },
      include: {
        host: { select: { ...hostSelect, email: true } },
        requests: { where: { requesterId: me }, select: { status: true }, take: 1 },
      },
      orderBy: input.role === 'hosted' ? { createdAt: 'desc' } : [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    const eligible = await eligibleMemberIds(rows.map((r) => r.hostId), context, context.email);
    const visible = rows.filter((r) => r.hostId === me || eligible.has(r.hostId));
    const counts = await approvedCountsByExperience(visible.map((r) => r.id));
    const pendingRows = input.role === 'hosted' && visible.length ? await prisma.experienceRequest.findMany({
      where: {
        experienceId: { in: visible.map((r) => r.id) }, status: 'PENDING',
        requesterId: { notIn: blockedIds }, requester: eligibleMemberWhere(context, context.email),
      },
      select: { experienceId: true, requesterId: true },
    }) : [];
    const pendingEligible = await eligibleMemberIds(pendingRows.map((r) => r.requesterId), context, context.email);
    const pendingCounts = new Map<string, number>();
    for (const r of pendingRows) if (pendingEligible.has(r.requesterId)) pendingCounts.set(r.experienceId, (pendingCounts.get(r.experienceId) ?? 0) + 1);
    res.json({
      requestStatusesIncluded: true,
      experiences: visible.map(({ host, requests, ...r }) => {
        const ownStatus = input.role === 'joined' ? requests[0]?.status : undefined;
        const participant = r.hostId === me || ownStatus === 'APPROVED';
        const upcoming = !!r.startsAt && r.startsAt > context.now && r.isActive && (r.status === 'OPEN' || r.status === 'FULL');
        return {
          ...publicExperience(r),
          venue: participant ? r.venue : null,
          logistics: participant ? r.logistics : null,
          bookingUrl: participant ? r.bookingUrl : null,
          host: shapeHost(host),
          isDemo: isDemoAccount(host.email),
          approvedCount: counts.get(r.id) ?? 0,
          ...(ownStatus === 'PENDING' || ownStatus === 'APPROVED' ? { myRequestStatus: ownStatus } : {}),
          ...(input.role === 'hosted' ? { pendingRequestCount: upcoming ? pendingCounts.get(r.id) ?? 0 : 0 } : {}),
          seeAgainOpen: participant && r.isActive && r.status !== 'CANCELLED' && r.status !== 'DRAFT' && seeAgainWindow(r.startsAt, context.now, isSimulatedHost(host.email)).open,
        };
      }),
    });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Host a new experience
// ---------------------------------------------------------------------------

const createExperienceSchema = z.object({
  title: z.string().trim().min(2).max(160),
  description: z.string().trim().max(2000).optional(),
  category: experienceCategory,
  city: z.string().trim().min(2).max(80),
  startsAt: z.string().datetime(),
  priceCents: z.number().int().min(0).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('USD'),
  capacity: z.number().int().min(1).max(50),
  requestId: z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/).optional(),
  imageUrl: z.string().refine(isTrustedExperienceCover, 'Choose a SIMP cover image.').optional(),
  venue: z.string().trim().min(2).max(200).optional(),
  logistics: z.string().trim().max(2000).optional(),
});

// Discover support before relying on one-guest capacity or retry semantics.
experiencesRouter.get('/experiences/publish-capabilities', requireAuth, requireMemberEligibility, (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ minGuestCapacity: 1, maxGuestCapacity: 50, requestId: true });
});

experiencesRouter.post('/experiences', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const input = createExperienceSchema.parse(req.body);
    const hostId = req.userId!;
    const startsAt = new Date(input.startsAt);
    // Canonical validated payload; no duplicate private text in the durable receipt.
    const data = {
      title: input.title,
      description: input.description ?? null,
      category: input.category,
      city: input.city,
      startsAt,
      priceCents: input.priceCents ?? null,
      currency: input.currency,
      capacity: input.capacity,
      imageUrl: input.imageUrl ?? null,
      venue: input.venue ?? null,
      logistics: input.logistics ?? null,
    };
    const payloadHash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
    const result = await prisma.$transaction(async (tx) => {
      if (input.requestId) {
        const lockKey = 'simp-plan-publish:' + JSON.stringify([hostId, input.requestId]);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      }
      // Recheck the actual session after any lock wait.
      await assertMemberEligibility(hostId, tx, undefined, req.sessionFamilyId);
      if (input.requestId) {
        const prior = await tx.experiencePublishReceipt.findUnique({
          where: { hostId_requestId: { hostId, requestId: input.requestId } },
          include: { experience: true },
        });
        if (prior) {
          if (prior.payloadHash !== payloadHash) {
            throw new AppError('plan_publish_conflict', 409, 'This publish request was already used with different plan details. Check My Plans before trying again.');
          }
          if (!prior.experience || prior.experience.hostId !== hostId) {
            throw new AppError('plan_publish_unavailable', 409, 'This plan was already published but is no longer available.');
          }
          return { experience: prior.experience, replayed: true };
        }
      }
      if (startsAt <= new Date()) {
        throw new AppError('starts_at_not_future', 400, 'Experience must start in the future.');
      }
      const experience = await tx.experience.create({
        data: { ...data, hostId, status: 'OPEN', isActive: true },
      });
      if (input.requestId) {
        await tx.experiencePublishReceipt.create({
          data: { hostId, requestId: input.requestId, payloadHash, experienceId: experience.id },
        });
      }
      return { experience, replayed: false };
    });
    res.set('Cache-Control', 'no-store');
    if (result.replayed) res.set('X-Idempotent-Replay', 'true');
    res.status(result.replayed ? 200 : 201).json(publicExperience(result.experience));
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Plan participants + post-plan "see again"
// ---------------------------------------------------------------------------

/** "See again" opens this long after the plan starts, and stays open for 14 days. */
export const SEE_AGAIN_OPENS_AFTER_MS = 2 * 60 * 60 * 1000;
export const SEE_AGAIN_CLOSES_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

export function seeAgainWindow(startsAtValue: Date | null, now = new Date(), skipWait = false) {
  if (!startsAtValue) return { opensAt: null, closesAt: null, open: false };
  const startsAt = startsAtValue;
  const opensAt = skipWait ? now : new Date(startsAt.getTime() + SEE_AGAIN_OPENS_AFTER_MS);
  const closesAt = new Date(startsAt.getTime() + SEE_AGAIN_CLOSES_AFTER_MS);
  return { opensAt, closesAt, open: now >= opensAt && now <= closesAt };
}

/** Host + approved guests of an experience, excluding blocked/inactive accounts, as seen by `me`. */
async function loadPlanPeople(experience: { id: string; hostId: string }, me: string, context: MemberContext) {
  const approved = await prisma.experienceRequest.findMany({
    where: { experienceId: experience.id, status: 'APPROVED' },
    select: { requesterId: true },
  });
  const ids = [...new Set([experience.hostId, ...approved.map((r) => r.requesterId)])].filter((id) => id !== me);
  if (ids.length === 0) return [];
  const [users, blocks, matches] = await Promise.all([
    prisma.user.findMany({
      where: { id: { in: ids }, ...eligibleMemberWhere(context, context.email) },
      select: hostSelect,
    }),
    prisma.block.findMany({
      where: { OR: [{ blockerId: me, blockedId: { in: ids } }, { blockedId: me, blockerId: { in: ids } }] },
      select: { blockerId: true, blockedId: true },
    }),
    prisma.match.findMany({
      where: { isActive: true, OR: [{ userAId: me, userBId: { in: ids } }, { userBId: me, userAId: { in: ids } }] },
      select: { id: true, kind: true, userAId: true, userBId: true, conversation: { select: { id: true } } },
    }),
  ]);
  const blockedIds = new Set(blocks.map((b) => (b.blockerId === me ? b.blockedId : b.blockerId)));
  const matchByUser = new Map(matches.map((m) => [m.userAId === me ? m.userBId : m.userAId, m]));
  const eligible = await eligibleMemberIds(ids, context, context.email);
  return users
    .filter((u) => eligible.has(u.id) && !blockedIds.has(u.id))
    .map((u) => {
      const m = matchByUser.get(u.id);
      return {
        ...shapeHost(u),
        isHost: u.id === experience.hostId,
        matchId: m?.id ?? null,
        conversationId: m?.conversation?.id ?? null,
        matched: m?.kind === 'MUTUAL',
      };
    });
}

// ---------------------------------------------------------------------------
// Experience detail
// ---------------------------------------------------------------------------

experiencesRouter.get('/experiences/:id', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const id = z.string().min(1).parse(req.params.id);
    const me = req.userId!;
    const experience = await prisma.experience.findUnique({
      where: { id },
      include: { host: { select: { ...hostSelect, email: true } } },
    });
    if (!experience) {
      throw new AppError('experience_not_found', 404, 'Experience not found.');
    }
    const viewer = await prisma.user.findUnique({ where: { id: me }, select: { email: true } });
    if (!sameDemoAudience(viewer?.email, experience.host.email) || (experience.hostId !== me && !(await counterpartEligible(experience.hostId, memberContext(req))))) {
      throw new AppError('experience_not_found', 404, 'Experience not found.');
    }
    const block = await prisma.block.findFirst({
      where: { OR: [{ blockerId: me, blockedId: experience.hostId }, { blockerId: experience.hostId, blockedId: me }] },
      select: { id: true },
    });
    if (block || !experience.isActive) throw new AppError('experience_not_found', 404, 'Experience not found.');
    const isHost = experience.hostId === me;
    if (experience.status === 'DRAFT' && !isHost) {
      throw new AppError('experience_not_found', 404, 'Experience not found.');
    }
    const [approvedCount, myRequest] = await Promise.all([
      prisma.experienceRequest.count({ where: { experienceId: id, status: 'APPROVED' } }),
      prisma.experienceRequest.findUnique({
        where: { experienceId_requesterId: { experienceId: id, requesterId: me } },
        select: { id: true, status: true, note: true, createdAt: true },
      }),
    ]);
    // Who's going + the post-plan "see again" state. Only the host and approved guests get this.
    const isParticipant = isHost || myRequest?.status === 'APPROVED';
    let plan: null | {
      people: Awaited<ReturnType<typeof loadPlanPeople>>;
      seeAgain: { open: boolean; opensAt: Date | null; closesAt: Date | null; mine: string[] };
    } = null;
    if (isParticipant && experience.status !== 'CANCELLED') {
      const [people, mine] = await Promise.all([
        loadPlanPeople(experience, me, memberContext(req)),
        prisma.experienceSeeAgain.findMany({
          where: { experienceId: id, fromUserId: me },
          select: { toUserId: true },
        }),
      ]);
      // Sample plans have a simulated host, so testers can try "see again" without waiting.
      const win = seeAgainWindow(experience.startsAt, new Date(), isSimulatedHost(experience.host.email));
      plan = { people, seeAgain: { ...win, mine: mine.map((m) => m.toUserId) } };
    }
    res.json({
      ...publicExperience(experience),
      isDemo: isDemoAccount(experience.host.email),
      plan,
      venue: isHost || myRequest?.status === 'APPROVED' ? experience.venue : null,
      logistics: isHost || myRequest?.status === 'APPROVED' ? experience.logistics : null,
      host: shapeHost(experience.host),
      approvedCount,
      myRequest,
      isHost,
    });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Update a hosted experience (host only)
// ---------------------------------------------------------------------------

const updateExperienceSchema = z
  .object({
    title: z.string().trim().min(2).max(160).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    startsAt: z.string().datetime().optional(),
    capacity: z.number().int().min(1).max(50).optional(),
    imageUrl: z.string().refine(isTrustedExperienceCover, 'Choose a SIMP cover image.').nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'Provide at least one field to update.' });

experiencesRouter.patch('/experiences/:id', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const id = z.string().min(1).parse(req.params.id);
    const input = updateExperienceSchema.parse(req.body);
    const updated = await prisma.$transaction(async (tx) => {
      await lockPlan(tx,id);
      await assertMemberEligibility(req.userId!, tx, undefined, req.sessionFamilyId);
      const experience = await getHostedExperience(id, req.userId!, tx);
      let nextStatus: typeof experience.status | undefined;

      if (input.startsAt !== undefined) {
        const startsAt = new Date(input.startsAt);
        if (startsAt <= new Date()) {
          throw new AppError('starts_at_not_future', 400, 'Experience must start in the future.');
        }
      }
      if (input.capacity !== undefined) {
        const approvedCount = await tx.experienceRequest.count({
          where: { experienceId: id, status: 'APPROVED' },
        });
        if (input.capacity < approvedCount) {
          throw new AppError(
            'capacity_too_small',
            400,
            `Capacity cannot be less than the ${approvedCount} already approved guest(s).`,
          );
        }
        if (experience.status === 'OPEN' || experience.status === 'FULL') nextStatus = input.capacity === approvedCount ? 'FULL' : 'OPEN';
      }

      const updated = await tx.experience.update({
        where: { id: experience.id },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.startsAt !== undefined ? { startsAt: new Date(input.startsAt) } : {}),
          ...(input.capacity !== undefined ? { capacity: input.capacity } : {}),
          ...(nextStatus !== undefined ? { status: nextStatus } : {}),
          ...(input.imageUrl !== undefined ? { imageUrl: input.imageUrl } : {}),
        },
      });

      return updated;
    });
    res.json(publicExperience(updated));
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Cancel a hosted experience (host only)
// ---------------------------------------------------------------------------

experiencesRouter.post('/experiences/:id/cancel', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const id = z.string().min(1).parse(req.params.id);
    const {experience,updated,guests} = await prisma.$transaction(async (tx)=>{
      await lockPlan(tx,id);
      const experience = await getHostedExperience(id, req.userId!, tx);
      if (experience.status === 'CANCELLED') {
        throw new AppError('already_cancelled', 400, 'This experience is already cancelled.');
      }
      const updated = await tx.experience.update({
        where: { id: experience.id },
        data: { status: 'CANCELLED' },
      });

      // Notify all approved + pending guests that the experience was cancelled.
      const guests = await tx.experienceRequest.findMany({
        where: { experienceId: id, status: { in: ['PENDING', 'APPROVED'] } },
        select: { requesterId: true },
      });
      return {experience,updated,guests};
    });
    for (const guest of guests) {
      if (!await stillUnblocked(req.userId!,guest.requesterId).catch(()=>false)) continue;
      void notify({
        userId: guest.requesterId,
        actorId: req.userId!,
        type: 'EXPERIENCE' as NotificationType,
        entityId: id,
        title: 'Experience cancelled',
        body: `"${experience.title}" was cancelled by the host.`,
        data: { experienceId: id, route: `/experiences/${id}` },
      }).catch(() => {});
      getRealtimeServer()?.to(`user:${guest.requesterId}`).emit('experience:cancelled', {
        experienceId: id,
      });
    }

    res.json(publicExperience(updated));
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Request to join an experience
// ---------------------------------------------------------------------------

const joinRequestSchema = z.object({
  note: z.string().trim().max(500).optional(),
});

experiencesRouter.post('/experiences/:id/requests', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const id = z.string().min(1).parse(req.params.id);
    const input = joinRequestSchema.parse(req.body);
    const me = req.userId!;

    const result = await prisma.$transaction(async (tx) => {
      await lockPlan(tx,id);
      const experience = await tx.experience.findUnique({where:{id}});
      if (!experience) throw new AppError('experience_not_found',404,'Experience not found.');
      if (experience.hostId === me) throw new AppError('cannot_request_own',403,'You cannot request to join your own experience.');
      await lockRelationshipPairs(tx,[[me,experience.hostId]]);
      const context = await assertMemberEligibility(me,tx,undefined,req.sessionFamilyId);
      const host = await tx.user.findUnique({where:{id:experience.hostId},select:{email:true}});
      if (!host || !sameDemoAudience(context.email,host.email) || !await counterpartEligible(experience.hostId,context,tx)) throw new AppError('experience_not_found',404,'Experience not found.');
      if (experience.status !== 'OPEN' || !experience.isActive) throw new AppError('experience_not_open',400,'This experience is not accepting requests.');
      if (!experience.startsAt || experience.startsAt <= new Date()) throw new AppError('experience_started',400,'This experience has already started.');
      const block = await tx.block.findFirst({where:{OR:[{blockerId:me,blockedId:experience.hostId},{blockerId:experience.hostId,blockedId:me}]},select:{id:true}});
      if (block) throw new AppError('blocked',403,'You cannot request to join this experience.');
      const existing = await tx.experienceRequest.findFirst({where:{experienceId:id,requesterId:me,status:{in:['PENDING','APPROVED']}},select:{id:true,status:true}});
      if (existing) throw new AppError('request_exists',409,existing.status === 'APPROVED' ? 'You are already joining this experience.' : 'You already have a pending request for this experience.');
      const joinRequest = await tx.experienceRequest.upsert({where:{experienceId_requesterId:{experienceId:id,requesterId:me}},create:{experienceId:id,requesterId:me,note:input.note,status:'PENDING'},update:{note:input.note,status:'PENDING'}});
      // Only the isolated simulated-host audience has automatic fixture approval.
      if (isSimulatedHost(host.email)) {
        const count = await tx.experienceRequest.count({where:{experienceId:id,status:'APPROVED'}});
        if (experience.capacity == null || count < experience.capacity) {
          const approved = await tx.experienceRequest.update({where:{id:joinRequest.id},data:{status:'APPROVED'}});
          await ensurePlanConnection(tx,experience.hostId,me,id);
          await tx.planMessage.create({data:{experienceId:id,senderId:experience.hostId,body:'Welcome to this sample plan!'}});
          if (experience.capacity != null && count+1 >= experience.capacity) await tx.experience.update({where:{id},data:{status:'FULL'}});
          return {request:approved,experience,simulated:true};
        }
      }
      return {request:joinRequest,experience,simulated:false};
    });
    const {request:joinRequest,experience,simulated} = result;
    if (!simulated && await stillUnblocked(me,experience.hostId).catch(()=>false)) {
      void notify({userId:experience.hostId,actorId:me,type:'EXPERIENCE' as NotificationType,entityId:id,title:'New join request',body:`Someone wants to join "${experience.title}". Review their request.`,data:{experienceId:id,requestId:joinRequest.id,route:`/experiences/${id}`}}).catch(()=>{});
      getRealtimeServer()?.to(`user:${experience.hostId}`).emit('experience:request',{experienceId:id,requestId:joinRequest.id});
    }

    res.status(201).json({
      request: {
        id: joinRequest.id,
        status: joinRequest.status,
        note: joinRequest.note,
        createdAt: joinRequest.createdAt,
      },
    });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Cancel my pending join request
// ---------------------------------------------------------------------------

experiencesRouter.delete('/experiences/:id/requests/mine', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const id = z.string().min(1).parse(req.params.id);
    const me = req.userId!;
    const {updated,host} = await prisma.$transaction(async (tx)=>{
      await lockPlan(tx,id);
      const existing = await tx.experienceRequest.findFirst({where:{experienceId:id,requesterId:me,status:{in:['PENDING','APPROVED']}},select:{id:true,status:true}});
      if (!existing) throw new AppError('request_not_found',404,'No active request found for this experience.');
      const updated = await tx.experienceRequest.update({where:{id:existing.id},data:{status:'CANCELLED'}});
      let host: {hostId:string;title:string} | null = null;
      if (existing.status === 'APPROVED') {
        const plan = await tx.experience.findUnique({where:{id},select:{status:true,capacity:true,hostId:true,title:true,startsAt:true}});
        if (plan?.status === 'FULL' && plan.startsAt && plan.startsAt > new Date()) {
          const count=await tx.experienceRequest.count({where:{experienceId:id,status:'APPROVED'}});
          if (plan.capacity == null || count < plan.capacity) await tx.experience.update({where:{id},data:{status:'OPEN'}});
        }
        host = plan;
      }
      return {updated,host};
    });
    if (host && await stillUnblocked(me,host.hostId).catch(()=>false)) {
      void notify({userId:host.hostId,actorId:me,type:'EXPERIENCE' as NotificationType,entityId:id,title:'Guest left',body:`A guest left "${host.title}".`,data:{experienceId:id,route:`/experiences/${id}`}}).catch(()=>{});
      getRealtimeServer()?.to(`user:${host.hostId}`).emit('experience:guest-left',{experienceId:id});
    }

    res.json(updated);
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// List join requests (host only)
// ---------------------------------------------------------------------------

experiencesRouter.get('/experiences/:id/requests', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const id = z.string().min(1).parse(req.params.id);
    const experience = await getHostedExperience(id, req.userId!);
    const rows = await prisma.experienceRequest.findMany({
      where: { experienceId: experience.id, requester: eligibleMemberWhere(memberContext(req), memberContext(req).email) },
      orderBy: { createdAt: 'desc' },
      include: {
        requester: {
          select: {
            id: true,
            profile: { select: { displayName: true, birthDate: true } },
            photos: { where: publicPhotoWhere(), orderBy: { position: 'asc' as const }, take: 1, select: { url: true } },
          },
        },
      },
    });
    const eligible = await eligibleMemberIds(rows.map((r) => r.requesterId), memberContext(req), memberContext(req).email);
    res.json({
      requests: rows.filter((r) => eligible.has(r.requesterId)).map((r) => ({
        id: r.id,
        note: r.note,
        status: r.status,
        createdAt: r.createdAt,
        requester: {
          id: r.requester.id,
          displayName: r.requester.profile?.displayName ?? null,
          age: r.requester.profile ? calculateAge(r.requester.profile.birthDate) : null,
          photoUrl: r.requester.photos[0]?.url ?? null,
        },
      })),
    });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------------------
// Approve a join request (host only)
// ---------------------------------------------------------------------------

experiencesRouter.post(
  '/experiences/:id/requests/:requestId/approve',
  requireAuth, requireMemberEligibility,
  async (req: AuthedRequest, res, next) => {
    try {
      const experienceId = z.string().min(1).parse(req.params.id);
      const requestId = z.string().min(1).parse(req.params.requestId);
      const me = req.userId!;

      const updated = await prisma.$transaction(async (tx) => {
        // Lock the experience row so concurrent approves can't overfill capacity.
        await lockPlan(tx, experienceId);

        const joinRequest = await tx.experienceRequest.findUnique({
          where: { id: requestId },
          include: {
            experience: { select: { id: true, hostId: true, capacity: true, status: true, title: true, startsAt: true, isActive: true } },
            requester: { select: { profile: { select: { displayName: true } } } },
          },
        });
        if (!joinRequest || joinRequest.experienceId !== experienceId) {
          throw new AppError('request_not_found', 404, 'Request not found.');
        }
        if (joinRequest.experience.hostId !== me) {
          throw new AppError('not_host', 403, 'Only the host can approve requests.');
        }
        await lockRelationshipPairs(tx, [[me, joinRequest.requesterId]]);
        await eligiblePlanPair(tx, req, joinRequest.requesterId);
        const blocked = await tx.block.findFirst({ where: { OR: [{ blockerId: me, blockedId: joinRequest.requesterId }, { blockerId: joinRequest.requesterId, blockedId: me }] } });
        if (blocked) throw new AppError('blocked', 403, 'This request is unavailable.');
        if (joinRequest.status === 'APPROVED') {
          const approvedCount = await tx.experienceRequest.count({where:{experienceId,status:'APPROVED'}});
          return { approved: { ...joinRequest, requester: { ...joinRequest.requester, id: joinRequest.requesterId } }, approvedCount, experienceStatus:joinRequest.experience.status, notificationId:null, transitioned:false };
        }
        if (joinRequest.status !== 'PENDING') {
          throw new AppError('request_not_pending', 400, 'Only pending requests can be approved.');
        }
        if (!joinRequest.experience.isActive || !joinRequest.experience.startsAt || joinRequest.experience.startsAt <= new Date()) {
          throw new AppError('experience_not_open', 400, 'This experience is not accepting guests.');
        }
        if (joinRequest.experience.status !== 'OPEN' && joinRequest.experience.status !== 'FULL') {
          throw new AppError('experience_not_open', 400, 'This experience is not accepting guests.');
        }

        const approvedCount = await tx.experienceRequest.count({
          where: { experienceId, status: 'APPROVED' },
        });
        const capacity = joinRequest.experience.capacity;
        if (capacity != null && approvedCount >= capacity) {
          throw new AppError('experience_full', 409, 'This experience is full.');
        }

        const approved = await tx.experienceRequest.update({
          where: { id: requestId },
          data: { status: 'APPROVED' },
          include: {
            experience: { select: { id: true, title: true } },
            requester: { select: { id: true, profile: { select: { displayName: true } } } },
          },
        });

        if (capacity != null && approvedCount + 1 >= capacity) {
          await tx.experience.update({ where: { id: experienceId }, data: { status: 'FULL' } });
        }
        await ensurePlanConnection(tx, me, approved.requesterId, experienceId);
        const notification = await createNotification(tx, {
          userId: approved.requesterId, actorId: me, type: 'EXPERIENCE' as NotificationType,
          entityId: experienceId, title: "You're in!", body: "Your request to join a plan was approved.",
          data: { experienceId, requestId: approved.id, route: `/experiences/${experienceId}` },
        });
        return { approved, approvedCount: approvedCount + 1, experienceStatus: capacity != null && approvedCount + 1 >= capacity ? 'FULL' as const : 'OPEN' as const, notificationId:notification.id, transitioned:true };
      });

      const { approved: approvedRequest, approvedCount: newApprovedCount, experienceStatus, notificationId, transitioned } = updated;
      if (transitioned && notificationId && await stillUnblocked(me, approvedRequest.requesterId).catch(() => false)) {
        void dispatchNotification(notificationId).catch(() => {});
        getRealtimeServer()?.to(`user:${approvedRequest.requesterId}`).emit('experience:approved', {experienceId, requestId: approvedRequest.id});
      }

      res.json({
        request: {
          id: approvedRequest.id,
          status: approvedRequest.status,
          note: approvedRequest.note,
          createdAt: approvedRequest.createdAt,
          requester: {
            id: approvedRequest.requester.id,
            displayName: approvedRequest.requester.profile?.displayName ?? null,
            age: null,
            photoUrl: null,
          },
        },
        approvedCount: newApprovedCount,
        experienceStatus,
      });
    } catch (error) {
      next(error);
    }
  },
);

// ---------------------------------------------------------------------------
// Decline a join request (host only)
// ---------------------------------------------------------------------------

experiencesRouter.post(
  '/experiences/:id/requests/:requestId/decline',
  requireAuth,
  async (req: AuthedRequest, res, next) => {
    try {
      const experienceId = z.string().min(1).parse(req.params.id);
      const requestId = z.string().min(1).parse(req.params.requestId);
      const {experience,declined} = await prisma.$transaction(async (tx)=>{
        await lockPlan(tx,experienceId);
        const experience = await getHostedExperience(experienceId, req.userId!, tx);

        const joinRequest = await tx.experienceRequest.findUnique({ where: { id: requestId } });
        if (!joinRequest || joinRequest.experienceId !== experience.id) {
          throw new AppError('request_not_found', 404, 'Request not found.');
        }
        if (joinRequest.status !== 'PENDING') {
          throw new AppError('request_not_pending', 400, 'Only pending requests can be declined.');
        }

        const declined = await tx.experienceRequest.update({
          where: { id: requestId },
          data: { status: 'DECLINED' },
          include: {
            requester: {
              select: {
                id: true,
                profile: { select: { displayName: true, birthDate: true } },
                photos: { where: publicPhotoWhere(), orderBy: { position: 'asc' }, take: 1, select: { url: true } },
              },
            },
          },
        });
        return {experience,declined};
      });
      if (await stillUnblocked(req.userId!,declined.requesterId).catch(()=>false)) {
        void notify({
          userId: declined.requesterId,
          actorId: req.userId!,
          type: 'EXPERIENCE' as NotificationType,
          entityId: experience.id,
          title: 'Request declined',
          body: `Your request to join "${experience.title}" wasn't approved this time.`,
          data: { experienceId: experience.id, requestId: declined.id, route: `/experiences/${experience.id}` },
        }).catch(() => {});

        getRealtimeServer()?.to(`user:${declined.requesterId}`).emit('experience:declined', {
          experienceId: experience.id,
          requestId: declined.id,
        });
      }

      res.json({
        request: {
          id: declined.id,
          status: declined.status,
          note: declined.note,
          createdAt: declined.createdAt,
          requester: {
            id: declined.requester.id,
            displayName: declined.requester.profile?.displayName ?? null,
            age: declined.requester.profile ? calculateAge(declined.requester.profile.birthDate) : null,
            photoUrl: declined.requester.photos[0]?.url ?? null,
          },
        },
      });
    } catch (error) {
      next(error);
    }
  },
);

// ---------------------------------------------------------------------------
// Remove an approved guest (host only)
// ---------------------------------------------------------------------------

experiencesRouter.delete(
  '/experiences/:id/requests/:requestId',
  requireAuth,
  async (req: AuthedRequest, res, next) => {
    try {
      const experienceId = z.string().min(1).parse(req.params.id);
      const requestId = z.string().min(1).parse(req.params.requestId);
      const {experience,removed} = await prisma.$transaction(async (tx)=>{
        await lockPlan(tx,experienceId);
        const experience = await getHostedExperience(experienceId, req.userId!, tx);

        const joinRequest = await tx.experienceRequest.findUnique({ where: { id: requestId } });
        if (!joinRequest || joinRequest.experienceId !== experience.id) {
          throw new AppError('request_not_found', 404, 'Request not found.');
        }
        if (joinRequest.status !== 'APPROVED') {
          throw new AppError('request_not_approved', 400, 'Only approved guests can be removed.');
        }

        const removed = await tx.experienceRequest.update({
          where: { id: requestId },
          data: { status: 'CANCELLED' },
          include: {
            requester: {
              select: {
                id: true,
                profile: { select: { displayName: true, birthDate: true } },
                photos: { where: publicPhotoWhere(), orderBy: { position: 'asc' }, take: 1, select: { url: true } },
              },
            },
          },
        });

        // Reopen if the experience was FULL.
        if (experience.status === 'FULL') {
          await tx.experience.update({
            where: { id: experienceId },
            data: { status: 'OPEN' },
          });
        }
        return {experience,removed};
      });
      if (await stillUnblocked(req.userId!,removed.requesterId).catch(()=>false)) {
        void notify({
          userId: removed.requesterId,
          actorId: req.userId!,
          type: 'EXPERIENCE' as NotificationType,
          entityId: experienceId,
          title: 'Removed from experience',
          body: `You were removed from "${experience.title}".`,
          data: { experienceId, route: `/experiences/${experienceId}` },
        }).catch(() => {});
        getRealtimeServer()?.to(`user:${removed.requesterId}`).emit('experience:removed', {
          experienceId,
        });
      }

      res.json({
        request: {
          id: removed.id,
          status: removed.status,
          note: removed.note,
          createdAt: removed.createdAt,
          requester: {
            id: removed.requester.id,
            displayName: removed.requester.profile?.displayName ?? null,
            age: removed.requester.profile ? calculateAge(removed.requester.profile.birthDate) : null,
            photoUrl: removed.requester.photos[0]?.url ?? null,
          },
        },
      });
    } catch (error) {
      next(error);
    }
  },
);

// ---------------------------------------------------------------------------
// Admin: curate an experience (kept as-is; admin acts as host)
// ---------------------------------------------------------------------------

experiencesRouter.post(
  '/admin/experiences',
  requireAuth,
  requireRole('ADMIN', 'SUPER_ADMIN'),
  async (req: AuthedRequest, res, next) => {
    try {
      const input = z
        .object({
          title: z.string().trim().min(2).max(160),
          description: z.string().trim().max(2000).optional(),
          category: experienceCategory,
          city: z.string().trim().min(2).max(80),
          startsAt: z.string().datetime().optional(),
          priceCents: z.number().int().min(0).optional(),
          currency: z.string().regex(/^[A-Z]{3}$/).default('USD'),
          provider: z.string().trim().max(160).optional(),
          capacity: z.number().int().min(1).optional(),
          bookingUrl: z.string().url().optional(),
          imageUrl: z.string().refine(isTrustedExperienceCover, 'Choose a SIMP cover image.').optional(),
          isActive: z.boolean().default(false),
        })
        .parse(req.body);
      if (input.isActive) await assertMemberEligibility(req.userId!);
      const experience = await prisma.experience.create({
        data: {
          ...input,
          hostId: req.userId!,
          status: input.isActive ? 'OPEN' : 'DRAFT',
          startsAt: input.startsAt ? new Date(input.startsAt) : null,
        },
      });
      res.status(201).json(publicExperience(experience));
    } catch (error) {
      next(error);
    }
  },
);

// ---------------------------------------------------------------------------
// After the plan: "who would you like to see again?" (private until mutual)
// ---------------------------------------------------------------------------

const seeAgainSchema = z.object({ userId: z.string().min(1), again: z.boolean() });

experiencesRouter.post('/experiences/:id/see-again', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const experienceId = z.string().min(1).parse(req.params.id);
    const me = req.userId!;
    const input = seeAgainSchema.parse(req.body);
    if (input.userId === me) throw new AppError('invalid_target', 400, 'Pick someone else from the plan.');

    const result = await prisma.$transaction(async (tx) => {
      await lockPlan(tx, experienceId);
      const experience = await tx.experience.findUnique({where:{id:experienceId}});
      if (!experience || !experience.isActive || experience.status === 'CANCELLED' || experience.status === 'DRAFT') throw new AppError('experience_not_found',404,'Experience not found.');
      await lockRelationshipPairs(tx, [[me,input.userId],[me,experience.hostId],[input.userId,experience.hostId]]);
      const context = await eligiblePlanPair(tx,req,input.userId);
      const host = await tx.user.findUnique({where:{id:experience.hostId},select:{email:true}});
      if (!host || !sameDemoAudience(context.email,host.email) || (experience.hostId !== me && !await counterpartEligible(experience.hostId,context,tx))) throw new AppError('experience_not_found',404,'Experience not found.');
      const blocked = await tx.block.findFirst({where:{OR:[
        {blockerId:me,blockedId:input.userId},{blockerId:input.userId,blockedId:me},
        {blockerId:me,blockedId:experience.hostId},{blockerId:experience.hostId,blockedId:me},
        {blockerId:input.userId,blockedId:experience.hostId},{blockerId:experience.hostId,blockedId:input.userId},
      ]},select:{id:true}});
      if (blocked) throw new AppError('not_on_this_plan',403,'You can only choose people who were on this plan.');
      const simulatedHost = isSimulatedHost(host.email);
      if (!seeAgainWindow(experience.startsAt,new Date(),simulatedHost).open) throw new AppError('see_again_closed',400,'You can say who you would like to see again after the plan has happened.');
      const approved = await tx.experienceRequest.findMany({where:{experienceId,requesterId:{in:[me,input.userId]},status:'APPROVED'},select:{requesterId:true}});
      const participants = new Set([experience.hostId,...approved.map(r=>r.requesterId)]);
      if (!participants.has(me) || !participants.has(input.userId)) throw new AppError('not_on_this_plan',403,'You can only choose people who were on this plan.');
      const notificationIds: string[] = [];
      if (!input.again) {
        await tx.experienceSeeAgain.deleteMany({where:{experienceId,fromUserId:me,toUserId:input.userId}});
        return {body:{again:false,matched:false},notificationIds};
      }
      const [userAId,userBId] = [me,input.userId].sort() as [string,string];
      const existing = await tx.match.findUnique({where:{userAId_userBId:{userAId,userBId}}});
      if (existing && !existing.isActive) {
        await tx.experienceSeeAgain.deleteMany({where:{experienceId,fromUserId:me,toUserId:input.userId}});
        return {body:{again:false,matched:false},notificationIds};
      }
      await tx.experienceSeeAgain.upsert({where:{experienceId_fromUserId_toUserId:{experienceId,fromUserId:me,toUserId:input.userId}},create:{experienceId,fromUserId:me,toUserId:input.userId},update:{}});
      let reciprocal = await tx.experienceSeeAgain.findUnique({where:{experienceId_fromUserId_toUserId:{experienceId,fromUserId:input.userId,toUserId:me}},select:{id:true}});
      if (!reciprocal && simulatedHost && input.userId === experience.hostId) {
        reciprocal = await tx.experienceSeeAgain.upsert({where:{experienceId_fromUserId_toUserId:{experienceId,fromUserId:input.userId,toUserId:me}},create:{experienceId,fromUserId:input.userId,toUserId:me},update:{},select:{id:true}});
      }
      if (!reciprocal) return {body:{again:true,matched:false},notificationIds};
      const match = existing
        ? (existing.kind === 'MUTUAL' && existing.experienceId) ? existing : await tx.match.update({where:{id:existing.id},data:{kind:'MUTUAL',experienceId:existing.experienceId ?? experienceId}})
        : await tx.match.create({data:{userAId,userBId,kind:'MUTUAL',experienceId,conversation:{create:{}}}});
      if (existing) await tx.conversation.createMany({data:[{matchId:match.id}],skipDuplicates:true});
      // Persist one notification per person in the same successful transition, not on retry.
      if (!existing || existing.kind !== 'MUTUAL') for (const [userId,otherId] of [[me,input.userId],[input.userId,me]] as const) {
        const notification = await createNotification(tx,{userId,actorId:otherId,type:'MATCH' as NotificationType,entityId:match.id,title:"It's a match",body:'You have a mutual connection from a plan.',data:{experienceId,route:`/matches/${match.id}`}});
        notificationIds.push(notification.id);
      }
      return {body:{again:true,matched:true,matchId:match.id},notificationIds};
    });
    if (result.notificationIds.length && await stillUnblocked(me,input.userId).catch(()=>false)) {
      for (const id of result.notificationIds) void dispatchNotification(id).catch(()=>{});
    }
    return res.json(result.body);
  } catch (error) {
    next(error);
  }
});
