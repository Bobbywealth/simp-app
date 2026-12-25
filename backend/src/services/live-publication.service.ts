import { prisma } from '../config/db.js';
import { assertMemberEligibility } from './member-eligibility.service.js';
import { deleteRoomForModeration, inspectBroadcasterMedia, livekitPublicConfig, startRecording, stopRecording, verifyBroadcasterMedia } from './livekit.service.js';
import { trackAnalytics } from './analytics.service.js';
import { AppError } from '../utils/errors.js';
import { getRealtimeServer } from '../sockets/realtime.js';
import { logger } from '../utils/logger.js';

const PENDING_LIFETIME_MS = 10 * 60 * 1000;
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
        const changed = await prisma.liveStream.updateMany({
          where: { id: row.id, status: 'PENDING', startedAt: { lt: cutoff } },
          data: { status: 'ENDED', endedAt: new Date(), viewerCount: 0, providerCleanupPending: true },
        });
        if (!changed.count) continue;
      }
      if (!livekitPublicConfig()) return;
      // Expired pending streams are hidden immediately, with durable retry
      // until the media provider confirms their room has been closed.
      const cleanup = await prisma.liveStream.findMany({
        where: { status: 'ENDED', providerCleanupPending: true },
        orderBy: { endedAt: 'asc' }, take: CHECK_BATCH,
        select: { id: true, recordingEgressId: true },
      });
      await Promise.all(cleanup.map(async (row) => {
        try {
          await deleteRoomForModeration(row.id);
          await prisma.liveStream.updateMany({ where: { id: row.id, status: 'ENDED' }, data: { providerCleanupPending: false } });
          void stopRecording(row.id, row.recordingEgressId).catch(() => undefined);
        } catch { /* durable marker preserves the next retry */ }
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
          // An authoritative member eligibility rejection removes existing
          // provider media as well as future token and socket access.
          try { await deleteRoomForModeration(row.id); } catch { return; }
          const revoked = await prisma.liveStream.updateMany({ where: { id: row.id, status: 'LIVE' }, data: { status: 'ENDED', endedAt: new Date(), viewerCount: 0 } });
          if (revoked.count) {
            getRealtimeServer()?.to(`stream:${row.id}`).emit('live:ended', { streamId: row.id, reason: 'eligibility_revoked' });
            void stopRecording(row.id, row.recordingEgressId).catch(() => undefined);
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
        try {
          await deleteRoomForModeration(row.id);
        } catch {
          return;
        }
        const closed = await prisma.liveStream.updateMany({
          where: { id: row.id, status: 'LIVE', mediaMissingSince: row.mediaMissingSince },
          data: { status: 'ENDED', endedAt: now, viewerCount: 0 },
        });
        if (closed.count) {
          getRealtimeServer()?.to(`stream:${row.id}`).emit('live:ended', { streamId: row.id, reason: 'provider_disconnect' });
          void stopRecording(row.id, row.recordingEgressId).catch(() => undefined);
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
