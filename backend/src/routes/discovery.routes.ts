import { Router } from 'express';
import { prisma } from '../config/db.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { AppError } from '../utils/errors.js';

export const discoveryRouter = Router();

// Retired profile-deck endpoints remain addressable for old app versions but
// do not return new candidate profiles. The interest catalog is unrelated to
// swipe discovery and remains available; plan discovery has its own routes.
discoveryRouter.get(['/discovery','/explore','/discovery/explore'], requireAuth, (_req, _res, next) => {
  next(new AppError('profile_discovery_retired', 410, 'Browse upcoming plans instead.'));
});

discoveryRouter.get(
  '/interests',
  requireAuth,
  async (req: AuthedRequest, res, next) => {
    try {
      const userId = req.userId!;
      const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? '20'), 10) || 20));

      const interests = await prisma.interest.findMany({
        take: limit,
        orderBy: { label: 'asc' },
      });

      const userInterests = await prisma.userInterest.findMany({
        where: { userId },
        include: { interest: true },
      });
      const userSlugs = new Set(userInterests.map((ui) => ui.interest.slug));

      res.json({
        interests: interests.map((i) => ({
          slug: i.slug,
          label: i.label,
          userHasIt: userSlugs.has(i.slug),
        })),
      });
    } catch (error) {
      next(error);
    }
  },
);
