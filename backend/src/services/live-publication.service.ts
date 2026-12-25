import type { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { assertMemberEligibility } from './member-eligibility.service.js';
import { deleteRoomForModeration, inspectBroadcasterMedia, livekitPublicConfig, startRecording, stopRecordingForCleanup, verifyBroadcasterMedia } from './livekit.service.js';
import { trackAnalytics } from './analytics.service.js';
import { AppError } from '../utils/errors.js';
import { getRealtimeServer } from '../sockets/realtime.js';
import { logger } from '../utils/logger.js';

export const PENDING_LIFETIME_MS = 10 * 60 * 1000;
const CHECK_INTERVAL_MS = 15 * 1000;
const CHECK_BATCH = 12;
const MISSING_GRACE_MS = 30_000;

export async function activatePendingBroadcast(streamId: string, broadcasterId: string): Promise<boolean> {
  const minCreated = new Date(Date.now() - PENDING_LIFETIME_MS);
  const row = await prisma.liveStream.findFirst({
    where: { id: streamId, broadcasterId, status: 'PENDING', startedAt: { gte: minCreated } },
    select: { id: true },
  });
  if (!row) {
    const active = await prisma.liveStream.findFirst({ where: { id: streamId, broadcasterId, status: 'LIVE' }, select: { id: true } });
    return Boolean(active);
  }
  if (!await verifyBroadcasterMedia(streamId, broadcasterId)) return false;
  // No provider result makes an ineligible member eligible. Re-read current
  // rules and member state inside the transaction immediately before CAS.
  const promoted = await prisma.$transaction(async (tx) => {
    await assertMemberEligibility(broadcasterId, tx);
    const result = await tx.liveStream.updateMany({
      where: {
        id: streamId, broadcasterId, status: 'PENDING', startedAt: { gte: minCreated },
        broadcaster: { status: 'ACTIVE', deletedAt: null },
      },
      data: { status: 'LIVE', publishedAt: new Date(), startedAt: new Date() },
    });
    if (result.count) return true;
    return false;
  });
  if (!promoted) return Boolean(await prisma.liveStream.findFirst({
    where: { id: streamId, broadcasterId, status: 'LIVE' },
    select: { id: true },
  }));
  // Only the winning transition creates a recording/analytics event.
  void trackAnalytics({ event: 'live_started', userId: broadcasterId, source: 'server', properties: { streamId } }).catch(() => undefined);
  void startRecording(streamId).catch(() => undefined);
  return true;
}

const cleanupInFlight = new Map<string, Promise<boolean>>();
export function cleanupEndedBroadcast(streamId: string): Promise<boolean> {
  const current = cleanupInFlight.get(streamId);
  if (current) return current;
  const operation = (async () => {
    if (!livekitPublicConfig()) return false;
    const pending = await prisma.liveStream.findFirst({
      where: { id: streamId, status: 'ENDED', providerCleanupPending: true }, select: { id: true, providerCleanupRevision: true },
    });
    if (!pending) return true;
    try {
      await deleteRoomForModeration(streamId);
      await stopRecordingForCleanup(streamId);
      const cleared = await prisma.liveStream.updateMany({
        // A late-starting recording or other concurrent cleanup marker update
        // must not be erased by this older provider observation.
        where: { id: streamId, status: 'ENDED', providerCleanupPending: true, providerCleanupRevision: pending.providerCleanupRevision },
        data: { providerCleanupPending: false },
      });
      return Boolean(cleared.count);
    } catch {
      // Provider/network failure is never interpreted as successful cleanup.
      return false;
    }
  })().catch(() => false).finally(() => cleanupInFlight.delete(streamId));
  cleanupInFlight.set(streamId, operation);
  return operation;
}

/** CAS the database state first, immediately removing a stream from listings
 * and denying new viewer access even while provider cleanup is unavailable.
 * Only the winning transition sends an ended event; cleanup is retriable. */
export async function closeBroadcastRow(db: Prisma.TransactionClient, streamId: string, expected: Prisma.LiveStreamWhereInput = {}): Promise<boolean> {
  const closed = await db.liveStream.updateMany({
    where: { id: streamId, status: { in: ['PENDING', 'LIVE'] }, AND: [expected] },
    data: { status: 'ENDED', endedAt: new Date(), viewerCount: 0, providerCleanupPending: true, providerCleanupRevision: { increment: 1 } },
  });
  return Boolean(closed.count);
}

/** Caller holds the broadcaster User lock, shared with opening a preview. */
export async function closeUserBroadcastsLocked(tx: Prisma.TransactionClient, broadcasterId: string): Promise<string[]> {
  const rows = await tx.liveStream.findMany({ where: { broadcasterId, status: { in: ['PENDING', 'LIVE'] } }, select: { id: true } });
  const closed: string[] = [];
  for (const row of rows) if (await closeBroadcastRow(tx, row.id, { broadcasterId })) closed.push(row.id);
  return closed;
}

export function announceBroadcastClosure(streamId: string, reason: string) {
  getRealtimeServer()?.to(`stream:${streamId}`).emit('live:ended', { streamId, reason });
}

export async function closeBroadcast(streamId: string, reason: string, expected: Prisma.LiveStreamWhereInput = {}): Promise<boolean> {
  const closed = await closeBroadcastRow(prisma, streamId, expected);
  if (closed) announceBroadcastClosure(streamId, reason);
  return closed;
}

/** Legacy clients publish tracks without calling the confirmation endpoint.
 * The fallback inspects only bounded newly-created pending records. It never
 * reconciles pre-existing production LIVE rows or trusts an old socket event. */
export function startPendingBroadcastReconciliation() {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const cutoff = new Date(Date.now() - PENDING_LIFETIME_MS);
      const stale = await prisma.liveStream.findMany({
        where: { status: 'PENDING', startedAt: { lt: cutoff } },
        orderBy: { startedAt: 'asc' }, take: CHECK_BATCH,
        select: { id: true, recordingEgressId: true },
      });
      for (const row of stale) {
        await closeBroadcast(row.id, 'preview_expired', { status: 'PENDING', startedAt: { lt: cutoff } });
      }
      if (livekitPublicConfig()) {
      // Expired or explicitly ended streams are hidden immediately, with
      // durable retry until both media room and recording egress are closed.
      const cleanup = await prisma.liveStream.findMany({
        where: { status: 'ENDED', providerCleanupPending: true },
        orderBy: [{ lastPublicationCheckAt: { sort: 'asc', nulls: 'first' } }, { endedAt: 'asc' }], take: CHECK_BATCH,
        select: { id: true },
      });
      await Promise.all(cleanup.map(async (row) => {
        await prisma.liveStream.updateMany({ where: { id: row.id, status: 'ENDED', providerCleanupPending: true }, data: { lastPublicationCheckAt: new Date() } });
        await cleanupEndedBroadcast(row.id);
      }));
      const pending = await prisma.liveStream.findMany({
        where: { status: 'PENDING', startedAt: { gte: cutoff } },
        orderBy: [{ lastPublicationCheckAt: { sort: 'asc', nulls: 'first' } }, { startedAt: 'asc' }],
        take: CHECK_BATCH, select: { id: true, broadcasterId: true },
      });
      // Timestamp rotation avoids starving newer streams when several
      // hosts abandon preview. Promise.all is bounded by batch size.
      await Promise.all(pending.map(async (row) => {
        const claimed = await prisma.liveStream.updateMany({
          where: { id: row.id, status: 'PENDING' },
          data: { lastPublicationCheckAt: new Date() },
        });
        if (!claimed.count) return;
        await activatePendingBroadcast(row.id, row.broadcasterId).catch(() => undefined);
      }));
      }
      // New confirmed streams may come from old clients with no broadcaster
      // socket. Only provider-confirmed absence (never timeout/config failure)
      // can close them; require two checks over the disconnect grace period.
      const active = await prisma.liveStream.findMany({
        where: { status: 'LIVE', publishedAt: { not: null } },
        orderBy: [{ lastPublicationCheckAt: { sort: 'asc', nulls: 'first' } }, { startedAt: 'asc' }],
        take: CHECK_BATCH,
        select: { id: true, broadcasterId: true, recordingEgressId: true, mediaMissingSince: true },
      });
      await Promise.all(active.map(async (row) => {
        try {
          await assertMemberEligibility(row.broadcasterId);
        } catch (error) {
          if (!(error instanceof AppError)) return;
          // Authoritative eligibility revocation hides first, even if
          // media-provider termination fails and must retry.
          if (await closeBroadcast(row.id, 'eligibility_revoked', { status: 'LIVE' })) {
            await cleanupEndedBroadcast(row.id);
          }
          return;
        }
        const presence = await inspectBroadcasterMedia(row.id, row.broadcasterId);
        const now = new Date();
        if (presence !== 'missing') {
          await prisma.liveStream.updateMany({ where: { id: row.id, status: 'LIVE' }, data: {
            lastPublicationCheckAt: now,
            ...(presence !== 'unknown' ? { mediaMissingSince: null } : {}),
          } });
          return;
        }
        if (!row.mediaMissingSince || now.getTime() - row.mediaMissingSince.getTime() < MISSING_GRACE_MS) {
          await prisma.liveStream.updateMany({ where: { id: row.id, status: 'LIVE' }, data: {
            lastPublicationCheckAt: now, mediaMissingSince: row.mediaMissingSince ?? now,
          } });
          return;
        }
        if (await closeBroadcast(row.id, 'provider_disconnect', { status: 'LIVE', mediaMissingSince: row.mediaMissingSince })) {
          await cleanupEndedBroadcast(row.id);
        }
      }));
    } catch {
      logger.warn({ event: 'live_publication_reconciliation_failed' });
    } finally {
      running = false;
    }
  }, CHECK_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
