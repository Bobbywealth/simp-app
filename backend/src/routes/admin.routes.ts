import { announceBroadcastClosure, cleanupEndedBroadcast, closeBroadcastRow, closeUserBroadcastsLocked } from '../services/live-publication.service.js';
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { prisma } from '../config/db.js';
import { requireAuth, requireRole, invalidateUserAuthCache, type AuthedRequest } from '../middleware/auth.js';
import { lockSessionUser, revokeFamilyRowsLocked } from '../services/session-revocation.service.js';
import { deleteStoredPhoto } from '../services/photo.service.js';
import { deleteVerificationSelfie } from '../services/verification.service.js';
import { cloudinaryDeliveryUrl, cloudinarySignedDeliveryUrl } from '../services/cloudinary.service.js';
import { getFunnelCounts } from '../services/analytics.service.js';
import { listRecordings as listLiveRecordings } from '../services/livekit.service.js';
import { lastLivekitUsage, snapshotLivekitUsage } from '../services/livekit-usage.service.js';
import { AppError } from '../utils/errors.js';
import { getRealtimeServer } from '../sockets/realtime.js';
import {
  BROADCAST_AUDIENCES,
  broadcastToUsers,
  type BroadcastAudience,
  type BroadcastResult,
} from '../services/notification.service.js';

export const adminRouter = Router();

adminRouter.use('/admin', requireAuth, requireRole('ADMIN', 'SUPER_ADMIN'));

const fingerprint = (value: string) =>
  crypto
    .createHmac('sha256', env.IP_HASH_SECRET ?? env.JWT_ACCESS_SECRET)
    .update(value)
    .digest('hex');

adminRouter.get('/admin/stats', async (_req: AuthedRequest, res, next) => {
  try {
    const [users, matches, messages, streams, openReports, pendingVerification] = await Promise.all([
      prisma.user.count({ where: { status: { not: 'DELETED' } } }),
      prisma.match.count({ where: { isActive: true } }),
      prisma.message.count({ where: { deletedAt: null } }),
      prisma.liveStream.count({ where: { status: 'LIVE' } }),
      prisma.report.count({ where: { status: { in: ['OPEN', 'REVIEWING'] } } }),
      prisma.profileVerificationRequest.count({ where: { status: 'PENDING' } }),
    ]);
    res.json({ users, activeMatches: matches, messages, liveStreams: streams, openReports, pendingVerification });
  } catch (error) {
    next(error);
  }
});

adminRouter.get('/admin/users', requireRole('ADMIN', 'SUPER_ADMIN'), async (req: AuthedRequest, res, next) => {
  try {
    const input = z
      .object({
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(30),
        query: z.string().trim().max(120).optional(),
        status: z.enum(['ACTIVE', 'SUSPENDED', 'BANNED', 'DELETED']).optional(),
      })
      .parse(req.query);
    const rows = await prisma.user.findMany({
      where: {
        ...(input.status ? { status: input.status } : {}),
        ...(input.query
          ? {
              OR: [
                { email: { contains: input.query, mode: 'insensitive' } },
                { profile: { displayName: { contains: input.query, mode: 'insensitive' } } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        email: true,
        emailVerified: true,
        role: true,
        status: true,
        statusReason: true,
        suspendedUntil: true,
        createdAt: true,
        profile: {
          select: {
            displayName: true,
            isVerified: true,
            verificationStatus: true,
          },
        },
        _count: { select: { photos: true, reportsReceived: true, moderationActionsReceived: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: input.limit + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > input.limit;
    const users = hasMore ? rows.slice(0, input.limit) : rows;
    res.json({ users, nextCursor: hasMore ? users.at(-1)?.id ?? null : null, hasMore });
  } catch (error) {
    next(error);
  }
});

adminRouter.patch('/admin/users/:id/status', requireRole('ADMIN', 'SUPER_ADMIN'), async (req: AuthedRequest, res, next) => {
  try {
    if (req.params.id === req.userId) {
      throw new AppError('cannot_moderate_self', 400, 'You cannot change your own account status.');
    }
    const input = z
      .object({
        status: z.enum(['ACTIVE', 'SUSPENDED', 'BANNED']),
        reason: z.string().trim().min(3).max(500),
        suspendedUntil: z.string().datetime().optional().nullable(),
      })
      .parse(req.body);
    if (input.status === 'SUSPENDED' && (!input.suspendedUntil || new Date(input.suspendedUntil) <= new Date())) {
      throw new AppError('suspension_end_required', 400, 'Choose when the suspension ends.');
    }
    const target = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!target) throw new AppError('user_not_found', 404, 'User not found.');
    if (target.status === 'DELETED') throw new AppError('deleted_account', 409, 'Deleted accounts cannot be restored.');
    if (target.role === 'SUPER_ADMIN' && req.userRole !== 'SUPER_ADMIN') {
      throw new AppError('insufficient_role', 403, 'Only a Super Admin can moderate this account.');
    }

    const closedStreams = await prisma.$transaction(async (tx) => {
      await lockSessionUser(tx,target.id);
      const current = await tx.user.findUnique({ where: { id: target.id }, select: { status: true, role: true } });
      if (!current || current.status === 'DELETED') throw new AppError('deleted_account', 409, 'Deleted accounts cannot be restored.');
      if (current.role === 'SUPER_ADMIN' && req.userRole !== 'SUPER_ADMIN') throw new AppError('insufficient_role', 403, 'Only a Super Admin can moderate this account.');
      const closedStreams = input.status === 'ACTIVE' ? [] : await closeUserBroadcastsLocked(tx, target.id);
      await tx.user.update({
        where: { id: target.id },
        data: {
          status: input.status,
          statusReason: input.status === 'ACTIVE' ? null : input.reason,
          suspendedUntil:
            input.status === 'SUSPENDED' ? new Date(input.suspendedUntil!) : null,
          bannedAt: input.status === 'BANNED' ? new Date() : null,
        },
      });
      if (input.status !== 'ACTIVE') {
        await Promise.all([
          revokeFamilyRowsLocked(tx,target.id),
          tx.match.updateMany({
            where: {
              isActive: true,
              OR: [{ userAId: target.id }, { userBId: target.id }],
            },
            data: { isActive: false, deactivatedAt: new Date(), deactivatedById: req.userId! },
          }),
        ]);
      }
      await tx.moderationAction.create({
        data: {
          moderatorId: req.userId!,
          targetUserId: target.id,
          targetFingerprint: fingerprint(target.id),
          action: input.status === 'ACTIVE' ? 'RESTORE' : input.status === 'BANNED' ? 'BAN' : 'SUSPEND',
          reason: input.reason,
          metadata: input.suspendedUntil ? { suspendedUntil: input.suspendedUntil } : undefined,
        },
      });
      return closedStreams;
    });
    for (const streamId of closedStreams) {
      announceBroadcastClosure(streamId, 'moderation');
      void cleanupEndedBroadcast(streamId);
    }
    invalidateUserAuthCache(target.id);
    getRealtimeServer()?.to(`user:${target.id}`).emit('account:status', { status: input.status });
    if (input.status !== 'ACTIVE') getRealtimeServer()?.in(`user:${target.id}`).disconnectSockets(true);
    res.json({ ok: true, status: input.status, mediaCleanupPending: closedStreams.length > 0 });
  } catch (error) {
    next(error);
  }
});

// Email delivery is not live yet, so staff can manually confirm a tester's email.
adminRouter.post(
  '/admin/users/:id/verify-email',
  requireRole('ADMIN', 'SUPER_ADMIN'),
  async (req: AuthedRequest, res, next) => {
    try {
      const { reason } = z
        .object({
          reason: z.string().trim().min(3).max(500),
        })
        .parse(req.body);

      const target = await prisma.user.findUnique({
        where: { id: req.params.id },
        select: {
          id: true,
          emailVerified: true,
          status: true,
          role: true,
        },
      });

      if (!target) {
        throw new AppError('user_not_found', 404, 'User not found.');
      }
      if (target.status === 'DELETED') {
        throw new AppError('deleted_account', 409, 'Deleted accounts cannot be verified.');
      }
      if (target.role === 'SUPER_ADMIN' && req.userRole !== 'SUPER_ADMIN') {
        throw new AppError('insufficient_role', 403, 'Only a Super Admin can moderate this account.');
      }

      if (target.emailVerified) {
        res.json({ ok: true, alreadyVerified: true });
        return;
      }

      // Audit via the WARN action + metadata.operation, the same pattern the
      // role-change endpoint uses (no enum migration needed).
      await prisma.$transaction([
        prisma.user.update({
          where: { id: target.id },
          data: { emailVerified: true, emailVerifiedAt: new Date() },
        }),
        prisma.moderationAction.create({
          data: {
            moderatorId: req.userId!,
            targetUserId: target.id,
            targetFingerprint: fingerprint(target.id),
            action: 'WARN',
            reason,
            metadata: { operation: 'EMAIL_VERIFIED_BY_ADMIN' },
          },
        }),
      ]);

      invalidateUserAuthCache(target.id);
      res.json({ ok: true, alreadyVerified: false });
    } catch (error) {
      next(error);
    }
  },
);

adminRouter.patch('/admin/users/:id/role', requireRole('SUPER_ADMIN'), async (req: AuthedRequest, res, next) => {
  try {
    const { role, reason } = z
      .object({
        role: z.enum(['USER', 'MODERATOR', 'ADMIN', 'SUPER_ADMIN']),
        reason: z.string().trim().min(3).max(500),
      })
      .parse(req.body);
    if (req.params.id === req.userId) throw new AppError('cannot_change_own_role', 400, 'Another Super Admin must change your role.');
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE role = 'SUPER_ADMIN' FOR UPDATE`;
      const target = await tx.user.findUnique({ where: { id: req.params.id } });
      if (!target) throw new AppError('user_not_found', 404, 'User not found.');
      if (target.status === 'DELETED') throw new AppError('deleted_account', 409, 'Deleted accounts cannot be edited.');
      if (target.role === 'SUPER_ADMIN' && role !== 'SUPER_ADMIN' && await tx.user.count({ where: { role: 'SUPER_ADMIN', status: 'ACTIVE' } }) <= 1) throw new AppError('last_super_admin', 409, 'Keep at least one active Super Admin.');
      await tx.user.update({ where: { id: target.id }, data: { role } });
      await tx.moderationAction.create({ data: { moderatorId: req.userId!, targetUserId: target.id, targetFingerprint: fingerprint(target.id), action: 'WARN', reason, metadata: { operation: 'ROLE_CHANGE', previousRole: target.role, role } } });
    });
    invalidateUserAuthCache(String(req.params.id));
    res.json({ ok: true, role });
  } catch (error) {
    next(error);
  }
});

adminRouter.get('/admin/reports', async (req: AuthedRequest, res, next) => {
  try {
    const input = z
      .object({
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(30),
        status: z.enum(['OPEN', 'REVIEWING', 'ACTIONED', 'DISMISSED']).optional(),
      })
      .parse(req.query);
    const rows = await prisma.report.findMany({
      where: input.status ? { status: input.status } : {},
      include: {
        reporter: { select: { id: true, profile: { select: { displayName: true } } } },
        reported: { select: { id: true, profile: { select: { displayName: true } } } },
        moderator: { select: { id: true, profile: { select: { displayName: true } } } },
        stream: { select: { id: true, title: true, status: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: input.limit + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > input.limit;
    const reports = hasMore ? rows.slice(0, input.limit) : rows;
    res.json({ reports, nextCursor: hasMore ? reports.at(-1)?.id ?? null : null, hasMore });
  } catch (error) {
    next(error);
  }
});

adminRouter.get('/admin/reports/:id', async (req: AuthedRequest, res, next) => {
  try {
    const report = await prisma.report.findUnique({
      where: { id: req.params.id },
      include: { reporter: { select: { id: true, profile: true } }, reported: { select: { id: true, profile: true } }, stream: true },
    });
    if (!report) throw new AppError('report_not_found', 404, 'Report not found.');
    res.json(report);
  } catch (error) {
    next(error);
  }
});

adminRouter.patch('/admin/reports/:id', async (req: AuthedRequest, res, next) => {
  try {
    const input = z
      .object({
        status: z.enum(['REVIEWING', 'ACTIONED', 'DISMISSED']),
        moderatorNotes: z.string().trim().min(1).max(2_000),
      })
      .parse(req.body);
    const report = await prisma.report.update({
      where: { id: req.params.id },
      data: {
        status: input.status,
        moderatorId: req.userId!,
        moderatorNotes: input.moderatorNotes,
        reviewedAt: new Date(),
        actionedAt: input.status === 'ACTIONED' ? new Date() : null,
      },
    });
    res.json(report);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /admin/live/usage
 *
 * Returns the latest LiveKit Cloud usage summary + the last 30 days of
 * snapshots. Lets the admin page plot trends and spot when the free
 * tier is running out.
 */
adminRouter.get('/admin/live/usage', async (_req: AuthedRequest, res, next) => {
  try {
    const latest = lastLivekitUsage() ?? (await snapshotLivekitUsage());
    const history = await prisma.livekitUsageSnapshot.findMany({
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    res.json({
      current: latest,
      history: history.map((row) => ({
        id: row.id,
        createdAt: row.createdAt,
        participantMinutes: row.participantMinutes,
        participantMinutesLimit: row.participantMinutesLimit,
        recordingStorageGb: row.recordingStorageGb,
        recordingStorageLimitGb: row.recordingStorageLimitGb,
        egressGb: row.egressGb,
        egressLimitGb: row.egressLimitGb,
        planName: row.planName,
      })),
    });
  } catch (error) {
    next(error);
  }
});

adminRouter.post('/admin/live/usage/refresh', async (_req: AuthedRequest, res, next) => {
  try {
    const summary = await snapshotLivekitUsage();
    res.json({ ok: true, summary });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /admin/live/recordings?streamId=...
 *
 * Lists LiveKit egress recordings for one stream, newest first. Used by
 * the moderator review page when a user reports a stream — the moderator
 * can scrub through the captured MP4 / HLS playlist without leaving
 * SIMP. Returns the LiveKit `location` URL when present, which is the
 * signed S3 (or LiveKit Cloud storage) playback URL.
 */
adminRouter.get('/admin/live/recordings', async (req: AuthedRequest, res, next) => {
  try {
    const { streamId } = z.object({ streamId: z.string().min(1).max(80) }).parse(req.query);
    const rows = await listLiveRecordings(streamId);
    res.json({
      recordings: rows.map((r) => ({
        egressId: r.egressId,
        status: r.status,
        url: r.location ?? null,
      })),
    });
  } catch (error) {
    next(error);
  }
});

adminRouter.delete('/admin/photos/:id', async (req: AuthedRequest, res, next) => {
  try {
    const { reason } = z.object({ reason: z.string().trim().min(3).max(500) }).parse(req.body);
    const photo = await prisma.photo.findUnique({ where: { id: req.params.id } });
    if (!photo) throw new AppError('photo_not_found', 404, 'Photo not found.');
    const cleanupKey = photo.publicId ?? `url_${crypto.createHash('sha256').update(photo.url).digest('hex')}`;
    await prisma.$transaction(async tx => {
      await tx.assetDeletionJob.upsert({ where: { publicId: cleanupKey }, create: { publicId: cleanupKey, url: photo.url }, update: { completedAt: null, nextAttemptAt: new Date() } });
      await tx.photo.delete({ where: { id: photo.id } });
      await tx.moderationAction.create({ data: { moderatorId: req.userId!, targetUserId: photo.userId, targetFingerprint: fingerprint(photo.userId), action: 'REMOVE_PHOTO', reason, metadata: { photoId: photo.id } } });
    });
    const deleted = await deleteStoredPhoto(photo).catch(() => false);
    if (deleted) await prisma.assetDeletionJob.update({ where: { publicId: cleanupKey }, data: { completedAt: new Date() } });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

adminRouter.post('/admin/live/:id/end', async (req: AuthedRequest, res, next) => {
  try {
    const { reason } = z.object({ reason: z.string().trim().min(3).max(500) }).parse(req.body);
    const stream = await prisma.liveStream.findUnique({ where: { id: req.params.id } });
    if (!stream) throw new AppError('stream_not_found', 404, 'Stream not found.');
    const closed = await prisma.$transaction(async (tx) => {
      const changed = await closeBroadcastRow(tx, stream.id);
      if (changed) await tx.moderationAction.create({
        data: {
          moderatorId: req.userId!,
          targetUserId: stream.broadcasterId,
          targetFingerprint: fingerprint(stream.broadcasterId),
          action: 'END_STREAM',
          reason,
          metadata: { streamId: stream.id },
        },
      });
      return changed;
    });
    if (closed) announceBroadcastClosure(stream.id, 'moderation');
    const pending = await prisma.liveStream.findUnique({ where: { id: stream.id }, select: { providerCleanupPending: true } });
    if (pending?.providerCleanupPending) void cleanupEndedBroadcast(stream.id);
    res.json({ ok: true, mediaCleanupPending: Boolean(pending?.providerCleanupPending) });
  } catch (error) {
    next(error);
  }
});

adminRouter.get('/admin/verifications', async (req: AuthedRequest, res, next) => {
  try {
    const status = z.enum(['PENDING', 'APPROVED', 'REJECTED']).catch('PENDING').parse(req.query.status);
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const requests = await prisma.profileVerificationRequest.findMany({
      where: { status },
      include: { user: { select: { id: true, email: true, profile: true, photos: { orderBy: { position: 'asc' } } } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 51,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    res.json({
      nextCursor: requests.length > 50 ? requests[49]!.id : null,
      requests: requests.slice(0,50).map((row) => ({
        ...row,
        // Private selfies need signed URLs; selfies uploaded before the private
        // switch live under /image/upload/ and use the regular transform. The
        // stored URL tells us which kind it is.
        selfieUrl:
          row.selfiePublicId && /\/image\/(private|authenticated)\//.test(row.selfieUrl ?? "")
            ? cloudinarySignedDeliveryUrl(row.selfiePublicId, 1_280)
            : row.selfieUrl
              ? cloudinaryDeliveryUrl(row.selfieUrl, 1_280)
              : null,
      })),
    });
  } catch (error) {
    next(error);
  }
});

adminRouter.patch('/admin/verifications/:id', async (req: AuthedRequest, res, next) => {
  try {
    const input = z
      .object({
        status: z.enum(['APPROVED', 'REJECTED']),
        reviewNote: z.string().trim().min(3).max(1_000),
      })
      .parse(req.body);
    const request = await prisma.profileVerificationRequest.findUnique({ where: { id: req.params.id } });
    if (!request || request.status !== 'PENDING') {
      throw new AppError('verification_request_not_found', 404, 'Pending verification request not found.');
    }
    await prisma.$transaction([
      prisma.profileVerificationRequest.update({
        where: { id: request.id },
        data: { status: input.status, reviewNote: input.reviewNote, reviewerId: req.userId!, reviewedAt: new Date() },
      }),
      prisma.profile.update({
        where: { userId: request.userId },
        data: { verificationStatus: input.status, isVerified: input.status === 'APPROVED' },
      }),
      prisma.moderationAction.create({
        data: {
          moderatorId: req.userId!,
          targetUserId: request.userId,
          targetFingerprint: fingerprint(request.userId),
          action: input.status === 'APPROVED' ? 'APPROVE_VERIFICATION' : 'REJECT_VERIFICATION',
          reason: input.reviewNote,
          metadata: { verificationRequestId: request.id },
        },
      }),
    ]);
    // Delete the selfie from Cloudinary after the DB transaction commits,
    // regardless of approve/reject. Selfies are processed for review and
    // then permanently deleted — they're not persistent biometric data.
    if (request.selfiePublicId || request.selfieUrl) {
      await deleteVerificationSelfie({
        publicId: request.selfiePublicId,
        url: request.selfieUrl ?? '',
      }).catch(() => undefined);
    }
    res.json({ ok: true, status: input.status });
  } catch (error) {
    next(error);
  }
});

adminRouter.get('/admin/users/:id/moderation-history', async (req: AuthedRequest, res, next) => {
  try {
    const actions = await prisma.moderationAction.findMany({
      where: { targetUserId: req.params.id },
      include: { moderator: { select: { id: true, profile: { select: { displayName: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    res.json({ actions });
  } catch (error) {
    next(error);
  }
});

/**
 * Funnel analytics for the admin dashboard.
 *
 * Returns counts of each funnel event over a date range plus computed
 * conversion rates between adjacent stages. Useful for at-a-glance
 * health checks ("signup → first match conversion is 12%") without
 * requiring a 3rd-party analytics provider.
 *
 * Example: GET /admin/analytics/funnel?days=7
 */
adminRouter.get('/admin/analytics/funnel', async (req: AuthedRequest, res, next) => {
  try {
    const input = z
      .object({
        days: z.coerce.number().int().min(1).max(180).default(7),
        source: z.enum(['client', 'server']).optional(),
      })
      .parse(req.query);
    const end = new Date();
    const start = new Date(end.getTime() - input.days * 24 * 60 * 60 * 1000);

    const counts = await getFunnelCounts({
      start,
      end,
      ...(input.source ? { source: input.source } : {}),
    });

    // Conversion rates between funnel stages. null = denominator is zero.
    const safeRate = (numerator: number, denominator: number): number | null =>
      denominator === 0 ? null : Math.round((numerator / denominator) * 1000) / 10;

    res.json({
      windowDays: input.days,
      start,
      end,
      counts,
      conversions: {
        signupStartedToCompleted: safeRate(
          counts.signup_completed ?? 0,
          counts.signup_started ?? 0,
        ),
        signupCompletedToOnboarded: safeRate(
          counts.onboarding_completed ?? 0,
          counts.signup_completed ?? 0,
        ),
        onboardedToFirstSwipe: safeRate(
          counts.first_swipe ?? 0,
          counts.onboarding_completed ?? 0,
        ),
        firstSwipeToFirstMatch: safeRate(
          counts.first_match ?? 0,
          counts.first_swipe ?? 0,
        ),
        firstMatchToFirstMessage: safeRate(
          counts.first_message ?? 0,
          counts.first_match ?? 0,
        ),
        firstMessageToPurchase: safeRate(
          counts.purchase_completed ?? 0,
          counts.first_message ?? 0,
        ),
        purchaseStartedToCompleted: safeRate(
          counts.purchase_completed ?? 0,
          counts.purchase_started ?? 0,
        ),
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Cross-user moderation audit log. Returns the last N moderator
 * actions across all targets, with moderator name + target name joined.
 * Used for accountability (who banned who, when) and for compliance
 * audits (every action that affects a user's account status is
 * logged here + a row in ModerationAction per-user).
 */
adminRouter.get('/admin/audit-log', async (req: AuthedRequest, res, next) => {
  try {
    const input = z
      .object({
        limit: z.coerce.number().int().min(1).max(200).default(50),
        cursor: z.string().optional(),
        moderatorId: z.string().optional(),
        actionType: z
          .enum([
            'WARN',
            'SUSPEND',
            'BAN',
            'RESTORE',
            'REMOVE_PHOTO',
            'END_STREAM',
            'APPROVE_VERIFICATION',
            'REJECT_VERIFICATION',
          ])
          .optional(),
      })
      .parse(req.query);
    const where = {
      ...(input.moderatorId ? { moderatorId: input.moderatorId } : {}),
      ...(input.actionType ? { action: input.actionType } : {}),
    };
    const rows = await prisma.moderationAction.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: input.limit + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      include: {
        moderator: { select: { id: true, profile: { select: { displayName: true } } } },
        target: { select: { id: true, profile: { select: { displayName: true } } } },
      },
    });
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    res.json({
      actions: page.map((a) => ({
        id: a.id,
        actionType: a.action,
        reason: a.reason,
        metadata: a.metadata,
        moderator: a.moderator
          ? {
              id: a.moderator.id,
              displayName: a.moderator.profile?.displayName ?? 'Moderator',
            }
          : null,
        targetUser: a.target
          ? {
              id: a.target.id,
              displayName: a.target.profile?.displayName ?? 'User',
            }
          : null,
        targetFingerprint: a.targetFingerprint,
        createdAt: a.createdAt,
      })),
      nextCursor: hasMore && page.length > 0 ? page[page.length - 1]!.id : null,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Abuse monitoring metrics. Returns rolling counts over the requested
 * window so mods can spot abuse spikes (sudden report volume from one
 * user, mass-block patterns, etc.) without running SQL by hand.
 *
 * Heavy operations are rate-limited via the router-level rate limits
 * applied in app.ts.
 */
adminRouter.get('/admin/abuse-metrics', async (req: AuthedRequest, res, next) => {
  try {
    const input = z
      .object({
        hours: z.coerce.number().int().min(1).max(168).default(24),
      })
      .parse(req.query);
    const since = new Date(Date.now() - input.hours * 60 * 60 * 1000);

    const [openReports, recentReports, recentBlocks, recentPhotoDeletions] = await Promise.all([
      prisma.report.count({ where: { status: { in: ['OPEN', 'REVIEWING'] } } }),
      prisma.report.count({ where: { createdAt: { gte: since } } }),
      prisma.block.count({ where: { createdAt: { gte: since } } }),
      // Photo deletions are hard-delete in the current schema
      // (no soft-delete column on Photo). We count admin photo-removal
      // events from ModerationAction.metadata.removedAt instead, so
      // the metric reflects moderator-initiated deletions, not user self-removals.
      prisma.moderationAction.count({
        where: {
          action: 'REMOVE_PHOTO',
          createdAt: { gte: since },
        },
      }),
    ]);

    // Top reporters — find users who have filed the most reports in
    // the window. Useful for catching coordinated bad-faith report
    // campaigns against a target. reporterId is nullable (anonymous
    // reports allowed) so we filter out nulls explicitly.
    const topReportersRaw = await prisma.report.groupBy({
      by: ['reporterId'],
      where: { createdAt: { gte: since }, reporterId: { not: null } },
      _count: { _all: true },
      orderBy: { _count: { reporterId: 'desc' } },
      take: 10,
    });
    // Prisma's groupBy output type infers reporterId as the scalar
    // type but with null filter we know it's non-null at runtime.
    const topReporters = topReportersRaw.map((r) => ({
      reporterId: r.reporterId as string,
      _count: { _all: r._count._all },
    }));

    // Top reported targets — users receiving the most reports.
    // reportedId is also nullable (could be a stream report or anonymous),
    // use explicit non-null filter.
    const topTargetsRaw = await prisma.report.groupBy({
      by: ['reportedId'],
      where: { createdAt: { gte: since }, reportedId: { not: null } },
      _count: { _all: true },
      orderBy: { _count: { reportedId: 'desc' } },
      take: 10,
    });
    const topTargets = topTargetsRaw.map((t) => ({
      reportedId: t.reportedId as string,
      _count: { _all: t._count._all },
    }));

    // Hydrate display names in a single query rather than N queries
    const userIds = Array.from(
      new Set([
        ...topReporters.map((r) => r.reporterId),
        ...topTargets.map((t) => t.reportedId),
      ]),
    );
    const users = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, profile: { select: { displayName: true } } },
    });
    const userMap = new Map(users.map((u) => [u.id, u.profile?.displayName ?? 'User']));

    res.json({
      windowHours: input.hours,
      since,
      totals: {
        openReports,
        recentReports,
        recentBlocks,
        recentPhotoDeletions,
      },
      topReporters: topReporters.map((r) => ({
        userId: r.reporterId,
        displayName: userMap.get(r.reporterId) ?? 'User',
        reportCount: r._count._all,
      })),
      topReportedTargets: topTargets.map((t) => ({
        userId: t.reportedId,
        displayName: userMap.get(t.reportedId) ?? 'User',
        reportCount: t._count._all,
      })),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /admin/notifications/broadcast
 *
 * Admin-only: send a custom push + in-app notification to every user in
 * the requested audience. The body matches the admin composer form on
 * `/admin → Broadcasts`.
 *
 * Returns the broadcast id + delivery counts so the UI can show
 * "X targeted, Y dispatched, Z failed" immediately.
 *
 * Audience tokens are validated against `BROADCAST_AUDIENCES` so admins
 * can't pass arbitrary role strings.
 */
adminRouter.post('/admin/notifications/broadcast', async (req: AuthedRequest, res, next) => {
  try {
    const input = z
      .object({
        title: z.string().trim().min(1).max(120),
        body: z.string().trim().min(1).max(500),
        audience: z.enum(BROADCAST_AUDIENCES as [BroadcastAudience, ...BroadcastAudience[]]),
        route: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .refine((value) => value.startsWith('/') && !value.startsWith('//') && !value.includes('\\'), 'Use an internal app route')
          .optional(),
      })
      .parse(req.body);

    const result: BroadcastResult = await broadcastToUsers({
      actorId: req.userId ?? null,
      audience: input.audience,
      title: input.title,
      body: input.body,
      route: input.route,
    });

    res.status(201).json({
      broadcastId: result.broadcastId,
      targeted: result.targeted,
      dispatched: result.dispatched,
      failed: result.failed,
      audience: input.audience,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /admin/notifications/broadcasts?limit=50&cursor=...
 *
 * Admin-only: history of past broadcasts, newest first. Includes the
 * actor's display name, the audience, title/body, and the targeted /
 * dispatched / failed counters so admins can audit who sent what and
 * how it landed.
 */
adminRouter.get('/admin/notifications/broadcasts', async (req: AuthedRequest, res, next) => {
  try {
    const input = z
      .object({
        limit: z.coerce.number().int().min(1).max(200).default(50),
        cursor: z.string().optional(),
      })
      .parse(req.query);
    const rows = await prisma.broadcast.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: input.limit + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      include: {
        actor: { select: { id: true, profile: { select: { displayName: true } } } },
      },
    });
    const hasMore = rows.length > input.limit;
    const page = hasMore ? rows.slice(0, input.limit) : rows;
    res.json({
      broadcasts: page.map((row) => ({
        id: row.id,
        audience: row.audience,
        title: row.title,
        body: row.body,
        route: row.route,
        targeted: row.targeted,
        dispatched: row.dispatched,
        failed: row.failed,
        createdAt: row.createdAt,
        actor: row.actor
          ? { id: row.actor.id, displayName: row.actor.profile?.displayName ?? 'Admin' }
          : null,
      })),
      nextCursor: hasMore && page.length > 0 ? page[page.length - 1]!.id : null,
    });
  } catch (error) {
    next(error);
  }
});
