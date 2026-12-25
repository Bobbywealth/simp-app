import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/utils/errors.js';
import { lockRelationshipPairs } from '../src/services/relationship-lock.js';

const fixtureUrl = process.env.SIMP_DIRECT_CHAT_FIXTURE_URL ?? '';
const isolated = process.env.SIMP_DIRECT_CHAT_LOCAL_TEST === '1' &&
  fixtureUrl === 'postgresql://simp_test@127.0.0.1:55432/simp_chat_fixture';
const mocks = vi.hoisted(() => ({ dispatch: vi.fn(async () => undefined), events: [] as string[] }));
vi.mock('../src/middleware/auth.js', () => ({ requireAuth: (req: any, _res: any, next: any) => { req.userId = 'direct-fixture-a'; next(); } }));
vi.mock('../src/middleware/member-eligibility.js', () => ({ requireMemberEligibility: (_req: any, _res: any, next: any) => next(), memberContext: () => ({}) }));
vi.mock('../src/services/member-eligibility.service.js', () => ({
  requireEligiblePair: vi.fn(async () => undefined),
  eligibleMemberIds: vi.fn(async (ids: string[]) => new Set(ids)),
  eligibleMemberWhere: () => ({}),
}));
vi.mock('../src/services/analytics.service.js', () => ({ trackAnalytics: vi.fn(async () => undefined) }));
vi.mock('../src/sockets/realtime.js', () => ({
  getRealtimeServer: () => ({
    sockets: { adapter: { rooms: new Map() } },
    to: () => ({ emit: (event: string) => mocks.events.push(event) }),
  }),
}));
vi.mock('../src/services/notification.service.js', () => ({
  createNotification: (tx: any, data: any) => tx.notification.create({ data }),
  dispatchNotification: mocks.dispatch,
}));

describe.skipIf(!isolated)('isolated direct chat relationship and retry races', () => {
  it('serializes identical retries, blocks conflicting retries and waits for committed block/unmatch', async () => {
    process.env.DATABASE_URL = fixtureUrl;
    const { PrismaClient } = await import('@prisma/client');
    const { prisma } = await import('../src/config/db.js');
    const { messagesRouter } = await import('../src/routes/messages.routes.js');
    const locker = new PrismaClient();
    const app = express();
    app.use(express.json());
    app.use(messagesRouter);
    app.use((err: any, _req: any, res: any, _next: any) =>
      res.status(err instanceof AppError ? err.status : 500).json({ error: err.code ?? 'unknown' }));
    const a = 'direct-fixture-a', b = 'direct-fixture-b', match = 'direct-fixture-match', conversation = 'direct-fixture-convo';
    const path = '/conversations/' + conversation + '/messages';
    try {
      await prisma.user.createMany({ data: [
        { id: a, email: 'a@direct.fixture.invalid', passwordHash: 'synthetic-only' },
        { id: b, email: 'b@direct.fixture.invalid', passwordHash: 'synthetic-only' },
      ] });
      await prisma.match.create({ data: { id: match, userAId: a, userBId: b } });
      await prisma.conversation.create({ data: { id: conversation, matchId: match } });
      const input = { body: 'One synthetic message', clientId: 'exact-retry-fixture' };
      const [first, retry] = await Promise.all([request(app).post(path).send(input), request(app).post(path).send(input)]);
      expect(first.status).toBe(201);
      expect(retry.status).toBe(201);
      expect(first.body.id).toBe(retry.body.id);
      expect(await prisma.message.count({ where: { conversationId: conversation } })).toBe(1);
      expect(await prisma.notification.count({ where: { entityId: conversation } })).toBe(1);
      expect(mocks.dispatch).toHaveBeenCalledTimes(1);
      expect((await request(app).post(path).send({ ...input, body: 'Different text' })).status).toBe(409);
      expect((await request(app).get(path)).body.messages).toHaveLength(1);
      for (const blocked of [false, true]) {
        let acquired!: () => void, release!: () => void;
        const ready = new Promise<void>(r => { acquired = r; });
        const hold = new Promise<void>(r => { release = r; });
        const mutation = locker.$transaction(async tx => {
          await lockRelationshipPairs(tx, [[a, b]]);
          if (blocked) await tx.block.create({ data: { blockerId: b, blockedId: a } });
          else await tx.match.update({ where: { id: match }, data: { isActive: false } });
          acquired(); await hold;
        }, { timeout: 10000 });
        await ready;
        let finished = 0;
        const send = request(app).post(path).send({ body: 'Do not persist' }).then(r => { finished++; return r; });
        const read = request(app).get(path).then(r => { finished++; return r; });
        const detail = request(app).get('/messages/' + first.body.id).then(r => { finished++; return r; });
        const summary = request(app).get('/conversations/' + conversation).then(r => { finished++; return r; });
        const receipt = request(app).post('/conversations/' + conversation + '/read').send({}).then(r => { finished++; return r; });
        const create = request(app).post('/matches/' + match + '/conversation').send({}).then(r => { finished++; return r; });
        try { await new Promise(r => setTimeout(r, 200)); expect(finished).toBe(0); }
        finally { release(); await mutation; }
        const results = await Promise.all([send, read, detail, summary, receipt, create]);
        expect(results.map(r => r.status)).toEqual(Array(6).fill(blocked ? 403 : 409));
        expect(await prisma.message.count({ where: { conversationId: conversation } })).toBe(1);
        expect(await prisma.notification.count({ where: { entityId: conversation } })).toBe(1);
        expect(mocks.dispatch).toHaveBeenCalledTimes(1);
        if (!blocked) await prisma.match.update({ where: { id: match }, data: { isActive: true } });
      }
    } finally {
      await prisma.user.deleteMany({ where: { id: { in: [a, b] } } });
      await locker.$disconnect();
      await prisma.$disconnect();
    }
  }, 20000);
});
