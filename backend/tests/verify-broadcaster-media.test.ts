import { beforeEach, expect, it, vi } from 'vitest';
import { ParticipantInfo_State, TrackSource, TrackType } from 'livekit-server-sdk';
const f = vi.hoisted(() => ({
  env: { LIVEKIT_URL: 'https://example.invalid', LIVEKIT_API_KEY: 'test', LIVEKIT_API_SECRET: 'test' },
  getParticipant: vi.fn(),
}));
vi.mock('livekit-server-sdk', async (importOriginal) => {
  const sdk = await importOriginal<typeof import('livekit-server-sdk')>();
  return { ...sdk, RoomServiceClient: class { getParticipant = f.getParticipant; }, EgressClient: class {} };
});
vi.mock('../src/config/env.js', () => ({ env: f.env }));
vi.mock('../src/config/db.js', () => ({ prisma: {} }));
vi.mock('../src/utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));

const { verifyBroadcasterMedia } = await import('../src/services/livekit.service.js');
const audio = { sid: 'synthetic-mic', source: TrackSource.MICROPHONE, type: TrackType.AUDIO };
const video = { sid: 'synthetic-camera', source: TrackSource.CAMERA, type: TrackType.VIDEO };
const host = { identity: 'test-host', state: ParticipantInfo_State.ACTIVE, tracks: [audio, video] };

beforeEach(() => {
  f.env.LIVEKIT_API_SECRET = 'test';
  f.getParticipant.mockReset().mockResolvedValue(host);
});

it('accepts only authoritative provider active broadcaster camera and microphone tracks', async () => {
  expect(await verifyBroadcasterMedia('synthetic-room', 'test-host')).toBe(true);
  expect(f.getParticipant).toHaveBeenCalledExactlyOnceWith('synthetic-room', 'test-host');
});
it.each([
  { ...host, identity: 'other-member' },
  { ...host, state: ParticipantInfo_State.JOINED },
  { ...host, tracks: [] },
  { ...host, tracks: [audio] },
  { ...host, tracks: [video] },
  { ...host, tracks: [{ ...audio, sid: '' }, video] },
  { ...host, tracks: [audio, { ...video, source: TrackSource.SCREEN_SHARE }] },
])('rejects mismatched, unconnected or incomplete provider media', async (participant) => {
  f.getParticipant.mockResolvedValue(participant);
  expect(await verifyBroadcasterMedia('synthetic-room', 'test-host')).toBe(false);
});
it('fails closed on unavailable provider and incomplete configuration', async () => {
  f.getParticipant.mockRejectedValue(new Error('synthetic timeout'));
  expect(await verifyBroadcasterMedia('synthetic-room', 'test-host')).toBe(false);
  f.getParticipant.mockClear();
  f.env.LIVEKIT_API_SECRET = '';
  expect(await verifyBroadcasterMedia('synthetic-room', 'test-host')).toBe(false);
  expect(f.getParticipant).not.toHaveBeenCalled();
});
