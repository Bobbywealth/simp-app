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
  startRecording: f.start, stopRecordingForCleanup: f.stop, deleteRoomForModeration: f.remove, inspectBroadcasterMedia: f.inspect,
}));
vi.mock('../src/services/analytics.service.js', () => ({ trackAnalytics: f.analytics }));
vi.mock('../src/sockets/realtime.js', () => ({ getRealtimeServer: () => null }));
vi.mock('../src/utils/logger.js', () => ({ logger: { warn: f.warn } }));

const { activatePendingBroadcast, startPendingBroadcastReconciliation, closeBroadcast, cleanupEndedBroadcast } =
  await import('../src/services/live-publication.service.js');
beforeEach(() => {
  vi.resetAllMocks();
  f.findFirst.mockResolvedValue({ id: 'synthetic-room', providerCleanupRevision: 1 });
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

it('never ends a published legacy-client stream on a provider timeout or outage', async () => {
  vi.useFakeTimers();
  const active={id:'live-fixture',broadcasterId:'host-fixture',recordingEgressId:null,mediaMissingSince:new Date(Date.now()-60000)};
  f.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([active]);
  f.inspect.mockResolvedValue('unknown');
  const stop=startPendingBroadcastReconciliation();
  try {
    await vi.advanceTimersByTimeAsync(15001);
    expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:{lastPublicationCheckAt:expect.any(Date)}}));
    expect(f.remove).not.toHaveBeenCalled();
  } finally {stop();}
});

it('requires a second confirmed missing-provider result after grace before closing the room', async () => {
  vi.useFakeTimers();
  const active={id:'live-fixture',broadcasterId:'host-fixture',recordingEgressId:null,mediaMissingSince:null};
  f.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([active]);
  f.inspect.mockResolvedValue('missing');
  const stop=startPendingBroadcastReconciliation();
  try {
    await vi.advanceTimersByTimeAsync(15001);
    expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({mediaMissingSince:expect.any(Date)})}));
    expect(f.remove).not.toHaveBeenCalled();
    f.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([{...active,mediaMissingSince:new Date(Date.now()-40000)}]);
    await vi.advanceTimersByTimeAsync(15000);
    expect(f.remove).toHaveBeenCalledExactlyOnceWith('live-fixture');
    expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({AND:[{status:'LIVE',mediaMissingSince:expect.any(Date)}]}),data:expect.objectContaining({status:'ENDED'})}));
  } finally {stop();}
});

it('keeps durable cleanup marker on expired pending room when provider closure fails', async () => {
  vi.useFakeTimers();
  const expired={id:'old-preview',recordingEgressId:null};
  f.findMany.mockResolvedValueOnce([expired]).mockResolvedValueOnce([expired]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
  f.remove.mockRejectedValue(new Error('synthetic provider outage'));
  const stop=startPendingBroadcastReconciliation();
  try {
    await vi.advanceTimersByTimeAsync(15001);
    expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:'ENDED',providerCleanupPending:true})}));
    expect(f.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({data:{providerCleanupPending:false}}));
  } finally {stop();}
});

it('host end hides before provider failure and retries both room and recording before clearing marker', async () => {
  expect(await closeBroadcast('active-fixture','broadcaster',{broadcasterId:'host'})).toBe(true);
  expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:'ENDED', providerCleanupPending:true})}));
  expect(f.remove).not.toHaveBeenCalled();
  f.remove.mockRejectedValueOnce(new Error('provider timeout'));
  expect(await cleanupEndedBroadcast('active-fixture')).toBe(false);
  expect(f.stop).not.toHaveBeenCalled();
  f.stop.mockRejectedValueOnce(new Error('egress still active'));
  expect(await cleanupEndedBroadcast('active-fixture')).toBe(false);
  expect(f.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({data:{providerCleanupPending:false}}));
  expect(await cleanupEndedBroadcast('active-fixture')).toBe(true);
  expect(f.stop).toHaveBeenCalledTimes(2);
  expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:{providerCleanupPending:false}}));
});

it('preserves a cleanup marker changed by late recording or concurrent DB update', async () => {
  f.updateMany.mockResolvedValueOnce({count:0});
  expect(await cleanupEndedBroadcast('ended-fixture')).toBe(false);
  expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({providerCleanupPending:true,providerCleanupRevision:1})}));
});
