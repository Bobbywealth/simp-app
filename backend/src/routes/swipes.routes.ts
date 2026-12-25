import { publicPhotoWhere } from '../services/photo-visibility.js';
import { Router } from 'express';
import { prisma } from '../config/db.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { requireMemberEligibility, memberContext } from '../middleware/member-eligibility.js';
import { eligibleMemberWhere, eligibleMemberIds } from '../services/member-eligibility.service.js';
import { lockRelationshipPairs } from '../services/relationship-lock.js';
import { AppError } from '../utils/errors.js';
import { getTodayUsage, utcUsageDay } from '../services/swipe-rate-limit.js';
import { env } from '../config/env.js';

export const swipesRouter = Router();

// The member-to-member swipe product is retired for every client, not just
// the App Store reviewer. Old clients receive an explicit terminal response;
// no quota use, notification, like, swipe, or new match is created here.
swipesRouter.post('/swipes', requireAuth, (_req, _res, next) => {
  next(new AppError('swipe_discovery_retired', 410, 'Connect through shared plans and See Again instead.'));
});

swipesRouter.get('/swipes/usage', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const usage = await getTodayUsage(prisma, req.userId!);
    res.json({
      day: utcUsageDay(),
      likesUsed: usage.likes,
      superLikesUsed: usage.superLikes,
      rewindsUsed: usage.rewinds,
      limits: {
        likes: env.FREE_DAILY_LIKES,
        superLikes: env.FREE_DAILY_SUPER_LIKES,
      },
    });
  } catch (error) {
    next(error);
  }
});

swipesRouter.get('/swipes/received-notes', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit ?? '20'), 10) || 20));
    const notes = await prisma.swipe.findMany({
      where: {
        swipedId: req.userId!,
        action: { in: ['LIKE', 'SUPERLIKE'] },
        note: { not: null },
        swiper: eligibleMemberWhere(memberContext(req), memberContext(req).email),
      },
      include: {
        swiper: {
          select: {
            id: true,
            profile: { select: { displayName: true } },
            photos: { where: publicPhotoWhere(), take: 1, orderBy: { position: 'asc' } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    const eligible = await eligibleMemberIds(notes.map((n) => n.swiperId), memberContext(req), memberContext(req).email);
    const blocks = await prisma.block.findMany({ where: { OR: [{ blockerId: req.userId! }, { blockedId: req.userId! }] }, select: { blockerId: true, blockedId: true } });
    const blocked = new Set(blocks.map((b) => b.blockerId === req.userId ? b.blockedId : b.blockerId));
    res.json({
      notes: notes.filter((n) => eligible.has(n.swiperId) && !blocked.has(n.swiperId)).map((note) => ({
        swipeId: note.id,
        fromUserId: note.swiperId,
        fromName: note.swiper.profile?.displayName ?? 'Someone',
        fromPhotoUrl: note.swiper.photos[0]?.url ?? null,
        note: note.note,
        createdAt: note.createdAt,
      })),
    });
  } catch (error) {
    next(error);
  }
});

swipesRouter.delete('/swipes/:id', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.userId!;
    const result = await prisma.$transaction(async (tx) => {
      const latest = await tx.swipe.findFirst({ where: { swiperId: userId }, orderBy: { createdAt: 'desc' } });
      if (!latest || latest.id !== req.params.id) {
        throw new AppError('only_latest_swipe_rewindable', 409, 'Only your latest swipe can be rewound.');
      }
      await lockRelationshipPairs(tx, [[userId,latest.swipedId]]);
      const userAId = userId < latest.swipedId ? userId : latest.swipedId;
      const userBId = userId < latest.swipedId ? latest.swipedId : userId;
      await tx.match.updateMany({
        // Only retire a legacy swipe-derived match; a plan-derived connection
        // (including mutual See Again) remains intact.
        where: { userAId, userBId, isActive: true, kind: 'MUTUAL', experienceId: null },
        data: { isActive: false, deactivatedAt: new Date(), deactivatedById: userId },
      });
      await tx.swipe.delete({ where: { id: latest.id } });
      await tx.dailyUsage.upsert({
        where: { userId_day: { userId, day: utcUsageDay() } },
        create: { userId, day: utcUsageDay(), rewinds: 1 },
        update: { rewinds: { increment: 1 } },
      });
      return { swipedId: latest.swipedId };
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});
