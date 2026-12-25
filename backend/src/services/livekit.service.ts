// LiveKit Cloud integration for SIMP live streaming.

import {
  AccessToken,
  EgressClient,
  EncodedFileOutput,
  EncodedFileType,
  RoomServiceClient,
  ParticipantInfo_State,
  TrackSource,
  TrackType,
  VideoCodec,
  VideoGrant,
  type EncodedOutputs,
} from 'livekit-server-sdk';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { prisma } from '../config/db.js';
import { logger } from '../utils/logger.js';

const roomClient = new RoomServiceClient(
  env.LIVEKIT_URL ?? 'https://invalid.livekit.cloud',
  env.LIVEKIT_API_KEY ?? 'invalid',
  env.LIVEKIT_API_SECRET ?? 'invalid',
);
// Publication reconciliation has a short timeout so an unavailable
// provider cannot stall the worker or the host confirmation request.
const publicationRoomClient = new RoomServiceClient(
  env.LIVEKIT_URL ?? 'https://invalid.livekit.cloud',
  env.LIVEKIT_API_KEY ?? 'invalid',
  env.LIVEKIT_API_SECRET ?? 'invalid',
  { requestTimeout: 3, failover: false },
);
const egressClient = new EgressClient(
  env.LIVEKIT_URL ?? 'https://invalid.livekit.cloud',
  env.LIVEKIT_API_KEY ?? 'invalid',
  env.LIVEKIT_API_SECRET ?? 'invalid',
);

function assertConfigured() {
  if (!env.LIVEKIT_URL || !env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET) {
    throw new AppError('livekit_not_configured', 503, 'Live streaming is not configured on this server.');
  }
}

export interface LivekitConfig {
  url: string;
  recordingEnabled: boolean;
}

export function livekitPublicConfig(): LivekitConfig | null {
  if (!env.LIVEKIT_URL || !env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET) return null;
  return {
    url: env.LIVEKIT_URL,
    recordingEnabled: env.LIVEKIT_RECORDING_ENABLED === 'true',
  };
}

export async function issueLiveToken(input: {
  userId: string;
  roomName: string;
  isBroadcaster: boolean;
  displayName: string;
  ttlSeconds?: number;
}): Promise<{ token: string; url: string }> {
  assertConfigured();
  const ttl = Math.min(Math.max(input.ttlSeconds ?? 60 * 60 * 4, 60), 60 * 60 * 8);
  const grant: VideoGrant = {
    room: input.roomName,
    roomJoin: true,
    canPublish: input.isBroadcaster,
    canSubscribe: true,
    canPublishData: true,
    canUpdateOwnMetadata: true,
  };
  const at = new AccessToken(env.LIVEKIT_API_KEY!, env.LIVEKIT_API_SECRET!, {
    identity: input.userId,
    name: input.displayName,
    ttl,
  });
  at.addGrant(grant);
  at.metadata = JSON.stringify({ userId: input.userId, isBroadcaster: input.isBroadcaster });
  const token = await at.toJwt();
  return { token, url: env.LIVEKIT_URL! };
}

/** Confirm media from the authoritative provider, not the client or a
 *  successful token issuance. A failed provider lookup is not evidence
 *  of publication and never makes a pending stream visible. */
export async function inspectBroadcasterMedia(streamId: string, broadcasterId: string): Promise<'published' | 'present' | 'missing' | 'unknown'> {
  if (!livekitPublicConfig()) return 'unknown';
  try {
    const participant = await publicationRoomClient.getParticipant(streamId, broadcasterId);
    if (participant.identity !== broadcasterId) return 'unknown';
    if (participant.state === ParticipantInfo_State.DISCONNECTED) return 'missing';
    if (participant.state !== ParticipantInfo_State.ACTIVE) return 'present';
    const hasTracks = participant.tracks.some((t) => t.source === TrackSource.CAMERA && t.type === TrackType.VIDEO && Boolean(t.sid))
      && participant.tracks.some((t) => t.source === TrackSource.MICROPHONE && t.type === TrackType.AUDIO && Boolean(t.sid));
    return hasTracks ? 'published' : 'present';
  } catch (error) {
    const failure = error as { code?: string; status?: number; statusCode?: number };
    return failure.code === 'not_found' || failure.status === 404 || failure.statusCode === 404 ? 'missing' : 'unknown';
  }
}
export async function verifyBroadcasterMedia(streamId: string, broadcasterId: string): Promise<boolean> {
  return await inspectBroadcasterMedia(streamId, broadcasterId) === 'published';
}

export async function startRecording(streamId: string): Promise<string | null> {
  if (env.LIVEKIT_RECORDING_ENABLED !== 'true') return null;
  assertConfigured();
  try {
    const active = await prisma.liveStream.findFirst({ where: { id: streamId, status: 'LIVE' }, select: { id: true } });
    if (!active) return null;
    // Always write to the default LiveKit Cloud storage. For custom S3
    // buckets, add `LIVEKIT_RECORDING_TEMPLATE` + an S3 EncodedFileOutput
    // — see docs/LIVEKIT_SETUP.md.
    const fileOutput = new EncodedFileOutput({
      fileType: EncodedFileType.MP4,
      filepath: `streams/${streamId}/`,
    });
    const output: EncodedOutputs = { file: fileOutput };
    // Use LiveKit's default 1080p H264 encoding. The deprecated overload
    // accepts the layout + audio/video toggles; we leave encoding preset
    // unset so LiveKit Cloud picks the right profile.
    const egress = await egressClient.startRoomCompositeEgress(
      streamId,
      output,
      'speaker',
      undefined,
      false,
      false,
    );
    const saved = await prisma.liveStream.updateMany({
      where: { id: streamId, status: 'LIVE' },
      data: { recordingEgressId: egress.egressId, recordingUrl: null },
    });
    if (!saved.count) {
      // The stream ended while the provider was starting its recording.
      // Keep durable cleanup pending until room and all recording egresses
      // are confirmed stopped, even if cleanup previously ran.
      await prisma.liveStream.updateMany({ where: { id: streamId, status: 'ENDED' }, data: { providerCleanupPending: true, providerCleanupRevision: { increment: 1 } } });
      await egressClient.stopEgress(egress.egressId);
      return null;
    }
    logger.info({ event: 'live_recording_started', streamId, egressId: egress.egressId });
    return egress.egressId;
  } catch (error) {
    logger.warn({
      event: 'live_recording_start_failed',
      streamId,
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export async function stopRecording(streamId: string, egressId?: string | null): Promise<string | null> {
  if (env.LIVEKIT_RECORDING_ENABLED !== 'true') return null;
  try {
    if (egressId) {
      await egressClient.stopEgress(egressId);
    } else {
      const list = await egressClient.listEgress({ roomName: streamId, active: true });
      await Promise.all(
        list.map(async (e) => {
          if (e.egressId) await egressClient.stopEgress(e.egressId).catch(() => undefined);
        }),
      );
    }
    return egressId ?? null;
  } catch (error) {
    logger.warn({
      event: 'live_recording_stop_failed',
      streamId,
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** Strict egress cleanup for ended streams: don't clear durable retry
 * state when the provider status is unknown or an egress still runs. */
export async function stopRecordingForCleanup(streamId: string): Promise<void> {
  assertConfigured();
  const gone = (error: unknown) => {
    const failure = error as { code?: string; status?: number; statusCode?: number };
    return failure.code === 'not_found' || failure.status === 404 || failure.statusCode === 404;
  };
  let active;
  try { active = await egressClient.listEgress({ roomName: streamId, active: true }); }
  catch (error) { if (gone(error)) return; throw error; }
  await Promise.all(active.map(async (egress) => {
    if (!egress.egressId) throw new Error('Active egress has no identifier.');
    try { await egressClient.stopEgress(egress.egressId); }
    catch (error) { if (!gone(error)) throw error; }
  }));
  try {
    const remaining = await egressClient.listEgress({ roomName: streamId, active: true });
    if (remaining.length) throw new Error('Live recording has not stopped yet.');
  } catch (error) { if (!gone(error)) throw error; }
}

export async function listRecordings(streamId: string): Promise<Array<{ egressId: string; status: string; location?: string }>> {
  try {
    const egresses = await egressClient.listEgress({ roomName: streamId });
    return egresses
      .filter((e) => e.status === 2 /* COMPLETE */ || e.status === 3 /* FAILED */)
      .map((e) => ({
        egressId: e.egressId ?? '',
        status: e.status === 2 ? 'complete' : 'failed',
        location: (e as { location?: string }).location,
      }));
  } catch {
    return [];
  }
}

export async function deleteRoom(streamId: string): Promise<void> {
  try {
    await roomClient.deleteRoom(streamId);
  } catch {
    // Room may not exist yet; ignore.
  }
}

/** Moderation must not report success when the media provider refused termination. */
export async function deleteRoomForModeration(streamId: string): Promise<void> {
  assertConfigured();
  try { await roomClient.deleteRoom(streamId); }
  catch (error) {
    const failure = error as { code?: string; status?: number; statusCode?: number };
    if (failure.code === 'not_found' || failure.status === 404 || failure.statusCode === 404) return;
    throw new AppError('live_termination_failed', 502, 'The video provider could not confirm termination. Retry before considering this stream ended.');
  }
}
