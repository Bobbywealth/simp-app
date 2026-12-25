// Demo-account seed endpoint — used to populate the App Store review
// account (`review@sim-p.app`). Only active when the deployment sets
// ENABLE_DEMO_SEED=true AND a super administrator explicitly invokes it.
// Keep disabled in production except for a controlled reviewer setup.

import { Router } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { prisma } from '../config/db.js';
import { requireAuth, requireRole, invalidateUserAuthCache } from '../middleware/auth.js';
import { AppError } from '../utils/errors.js';
import { strongPasswordSchema } from '../validation/auth.js';

export const demoRouter = Router();

const seedSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.literal('review@sim-p.app')),
  password: strongPasswordSchema,
  displayName: z.string().min(2).max(40),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((date) => {
    const parsed = new Date(date);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return false;
    const cutoff = new Date();
    cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 18);
    return parsed <= cutoff;
  }, 'Reviewer must be at least 18.'),
  city: z.string().max(80),
  occupation: z.string().max(80),
  heightCm: z.number().int().min(120).max(230).optional(),
});

// Only mount the actual handler when the env flag is on. The route is
// still registered so it shows up in route listings, but every call
// returns 404 unless explicitly enabled.
demoRouter.post('/demo/seed', (req, res, next) => {
  if (process.env.ENABLE_DEMO_SEED !== 'true') return res.status(404).json({ error: 'not_found' });
  next();
}, requireAuth, requireRole('SUPER_ADMIN'), async (req, res, next) => {
  try {
    const input = seedSchema.parse(req.body);

    const passwordHash = await bcrypt.hash(input.password, 12);
    const user = await prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({ where: { email: input.email }, select: { role: true } });
      if (existing && existing.role !== 'USER') throw new AppError('review_account_conflict', 403, 'Reserved reviewer account is not a regular member.');
      const user = await tx.user.upsert({
      where: { email: input.email },
      update: {
        passwordHash,
        emailVerified: true,
        emailVerifiedAt: new Date(),
        ageConfirmedAt: new Date(),
        ageConfirmedIp: '127.0.0.1',
        onboardingStep: 7,
        onboardingCompletedAt: new Date(),
        onboardingState: {},
      },
      create: {
        email: input.email,
        passwordHash,
        emailVerified: true,
        emailVerifiedAt: new Date(),
        ageConfirmedAt: new Date(),
        ageConfirmedIp: '127.0.0.1',
        onboardingState: { displayName: input.displayName },
        onboardingStep: 7,
        onboardingCompletedAt: new Date(),
        notificationPreference: { create: {} },
        discoveryPreference: { create: {} },
      },
    });

    // Revoke every existing refresh token, including recently rotated tokens
    // that would otherwise be accepted by the auth refresh grace period.
    const revokedAt = new Date();
    await tx.refreshToken.updateMany({
      where: { userId: user.id },
      data: { revokedAt, reuseDetectedAt: revokedAt, replacedById: null },
    });

    // Profile.
    await tx.profile.upsert({
      where: { userId: user.id },
      update: {
        displayName: input.displayName,
        bio:
          'Demo account for App Store reviewers. Complete, verified ' +
          'SIMP profile. Match with me, send me a message, ' +
          'browse my photos.',
        birthDate: new Date(input.birthDate),
        gender: 'WOMAN',
        lookingFor: 'MEN',
        city: input.city,
        occupation: input.occupation,
        heightCm: input.heightCm ?? null,
        isVerified: true,
        verificationStatus: 'APPROVED',
        profileCompletedAt: new Date(),
      },
      create: {
        userId: user.id,
        displayName: input.displayName,
        bio:
          'Demo account for App Store reviewers. Complete, verified ' +
          'SIMP profile. Match with me, send me a message, ' +
          'browse my photos.',
        birthDate: new Date(input.birthDate),
        gender: 'WOMAN',
        lookingFor: 'MEN',
        city: input.city,
        occupation: input.occupation,
        heightCm: input.heightCm ?? null,
        isVerified: true,
        verificationStatus: 'APPROVED',
        profileCompletedAt: new Date(),
      },
    });

    // Photos.
    await tx.photo.deleteMany({ where: { userId: user.id } });
    await tx.photo.createMany({
      data: [
        {
          userId: user.id,
          url: 'https://mysimp.com/icons/icon-512.png',
          position: 0,
          width: 512,
          height: 512,
          bytes: 19638,
          mimeType: 'image/png',
          status: 'APPROVED',
        },
        {
          userId: user.id,
          url: 'https://mysimp.com/screenshots/desktop-wide.png',
          position: 1,
          width: 1920,
          height: 1080,
          bytes: 561928,
          mimeType: 'image/png',
          status: 'APPROVED',
        },
      ],
    });

      return user;
    }, { isolationLevel: 'Serializable' });

    // Existing signed access JWTs remain valid until their configured expiry.
    invalidateUserAuthCache(user.id);
    res.json({
      ok: true,
      userId: user.id,
      email: user.email,
      message: 'Demo account seeded. Disable ENABLE_DEMO_SEED in the next deploy.',
    });
  } catch (error) {
    next(error);
  }
});
