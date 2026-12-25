import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({
  findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), transaction: vi.fn(),
  assertMember: vi.fn(), verify: vi.fn(), configured: vi.fn(), start: vi.fn(), stop: vi.fn(), remove: vi.fn(),
  analytics: vi.fn(), warn: vi.fn(), inspect: vi.fn(),
}));
vi.mock('../src/config/db.js', () => ({ prisma: {
  liveStream: { findFirst: f.findFirst, findMany: f.findMany, updateMany: f.updateMany },
  $transaction: f.transaction,
} }));
vi.mock('../src/services/member-eligibility.service.js', () => ({ assertMemberEligibility: f.assertMember }));
vi.mock('../src/services/livekit.service.js', () => ({
  verifyBroadcasterMedia: f.verify, livekitPublicConfig: f.configured,
  startRecording: f.start, stopRecording: f.stop, deleteRoomForModeration: f.remove, inspectBroadcasterMedia: f.inspect,
}));
vi.mock('../src/services/analytics.service.js', () => ({ trackAnalytics: f.analytics }));
vi.mock('../src/sockets/realtime.js', () => ({ getRealtimeServer: () => null }));
vi.mock('../src/utils/logger.js', () => ({ logger: { warn: f.warn } }));

const { activatePendingBroadcast, startPendingBroadcastReconciliation } =
  await import('../src/services/live-publication.service.js');
beforeEach(() => {
  vi.resetAllMocks();
  f.findFirst.mockResolvedValue({ id: 'synthetic-room' });
  f.findMany.mockResolvedValue([]);
  f.updateMany.mockResolvedValue({ count: 1 });
  f.transaction.mockImplementation(async (callback) => callback({ liveStream: { updateMany: f.updateMany } }));
  f.assertMember.mockResolvedValue({});
  f.verify.mockResolvedValue(true);
  f.inspect.mockResolvedValue('unknown');
  f.configured.mockReturnValue({ url: 'https://example.invalid' });
  f.start.mockResolvedValue(null);
  f.stop.mockResolvedValue(null);
  f.remove.mockResolvedValue(undefined);
  f.analytics.mockResolvedValue(undefined);
});
afterEach(() => { vi.useRealTimers(); });

it('only promotes a recent pending session after authoritative provider and current eligibility checks', async () => {
  expect(await activatePendingBroadcast('synthetic-room', 'synthetic-member')).toBe(true);
  expect(f.verify).toHaveBeenCalledExactlyOnceWith('synthetic-room', 'synthetic-member');
  expect(f.assertMember).toHaveBeenCalledOnce();
  expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ id: 'synthetic-room', broadcasterId: 'synthetic-member', status: 'PENDING' }),
    data: expect.objectContaining({ status: 'LIVE', publishedAt: expect.any(Date) }),
  }));
  expect(f.start).toHaveBeenCalledExactlyOnceWith('synthetic-room');
});

it('does not publish on unavailable or incomplete provider media', async () => {
  f.verify.mockResolvedValue(false);
  expect(await activatePendingBroadcast('synthetic-room', 'synthetic-member')).toBe(false);
  expect(f.transaction).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
});

it('does not publish an ineligible host even with provider media', async () => {
  f.assertMember.mockRejectedValue(new Error('synthetic eligibility rejection'));
  await expect(activatePendingBroadcast('synthetic-room', 'synthetic-member')).rejects.toThrow();
  expect(f.updateMany).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
});

it('does not duplicate recording if concurrent promotion lost the compare-and-set', async () => {
  f.updateMany.mockResolvedValue({ count: 0 });
  expect(await activatePendingBroadcast('synthetic-room', 'synthetic-member')).toBe(true);
  expect(f.start).not.toHaveBeenCalled();
  expect(f.analytics).not.toHaveBeenCalled();
});

it('does not revive ended, unknown or expired pending sessions', async () => {
  f.findFirst.mockResolvedValue(null);
  expect(await activatePendingBroadcast('synthetic-room', 'synthetic-member')).toBe(false);
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.updateMany).not.toHaveBeenCalled();
});

it('bounded reconciliation expires abandoned previews and verifies legacy pending clients only', async () => {
  vi.useFakeTimers();
  f.findMany.mockResolvedValueOnce([{ id: 'expired-room', recordingEgressId: null }])
    .mockResolvedValueOnce([{ id: 'expired-room', recordingEgressId: null }])
    .mockResolvedValueOnce([{ id: 'legacy-room', broadcasterId: 'legacy-host' }]);
  const stopWorker = startPendingBroadcastReconciliation();
  try {
    await vi.advanceTimersByTimeAsync(15_001);
    expect(f.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: expect.objectContaining({ status: 'PENDING', startedAt: expect.objectContaining({ lt: expect.any(Date) }) }),
      take: 12,
    }));
    expect(f.findMany).toHaveBeenNthCalledWith(3, expect.objectContaining({
      where: expect.objectContaining({ status: 'PENDING' }), take: 12,
    }));
    expect(f.remove).toHaveBeenCalledExactlyOnceWith('expired-room');
    expect(f.verify).toHaveBeenCalledExactlyOnceWith('legacy-room', 'legacy-host');
    expect(f.start).toHaveBeenCalledExactlyOnceWith('legacy-room');
  } finally { stopWorker(); }
});
