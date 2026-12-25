import express from 'express';
import request from 'supertest';
import { ZodError } from 'zod';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/utils/errors.js';
import { publicMessage, publicExperience, isTrustedExperienceCover } from '../src/services/member-media.js';
const { db } = vi.hoisted(() => ({ db: {
  $transaction: vi.fn(),
  experience: { findUnique: vi.fn(), create: vi.fn() },
  experienceRequest: { findFirst: vi.fn() },
  planMessage: { findFirst: vi.fn(), create: vi.fn() },
  report: { upsert: vi.fn() },
  user: { findUnique: vi.fn(), findMany: vi.fn() },
  block: { findMany: vi.fn(), findFirst: vi.fn() },
  tosVersion: { findFirst: vi.fn() },
} }));
vi.mock('../src/config/db.js', () => ({ prisma: db }));
vi.mock('../src/middleware/auth.js', () => ({
  requireAuth: (req: any, _res: any, next: any) => { req.userId = 'member'; next(); },
  requireRole: () => (_req: any, _res: any, next: any) => next(),
  requireVerifiedEmail: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('../src/services/notification.service.js', () => ({ createNotification: vi.fn(), dispatchNotification: vi.fn(), notify: vi.fn() }));
vi.mock('../src/sockets/realtime.js', () => ({ getRealtimeServer: () => null }));
vi.mock('../src/services/analytics.service.js', () => ({ trackAnalytics: vi.fn() }));
vi.mock('../src/services/cloudinary.service.js', () => ({ cloudinaryThumbnailUrl: (url: string) => url }));
const { messagesRouter } = await import('../src/routes/messages.routes.js');
const { experiencesRouter } = await import('../src/routes/experiences.routes.js');
const { planChatRouter } = await import('../src/routes/plan-chat.routes.js');
const app = express(); app.use(express.json()); app.use(messagesRouter); app.use(experiencesRouter); app.use(planChatRouter);
app.use((err: any, _req: any, res: any, _next: any) => res.status(err instanceof AppError ? err.status : err instanceof ZodError ? 400 : 500).json({ error: err.code || 'validation' }));
const external = 'https://tracking.example.test/private.png';
const staticCover = 'https://mysimp.com/landing/rooftop-dinner.png';
beforeEach(() => {
  vi.clearAllMocks();
  db.$transaction.mockImplementation(async (cb:any)=>cb(db));
  db.experience.findUnique.mockResolvedValue({ id: 'plan', hostId: 'member', isActive: true, status: 'OPEN' });
  db.experienceRequest.findFirst.mockResolvedValue(null);
  db.planMessage.findFirst.mockResolvedValue({ id: 'msg', senderId: 'other', body: 'actual text' });
  db.report.upsert.mockResolvedValue({ id: 'case' });
  db.user.findUnique.mockImplementation(async ({ where }: any) => ({ id: where.id, email: where.id+'@fixture.invalid', status: 'ACTIVE', deletedAt: null, emailVerified: true, ageConfirmedAt: new Date(), profile: { displayName: 'Synthetic Member', bio: 'A complete synthetic profile for tests', city: 'Test City', birthDate: new Date('1990-01-01'), profileCompletedAt: new Date() }, tosAcceptances: [{tosVersionId:'tos-current',type:'tos',version:'1'},{tosVersionId:'privacy-current',type:'privacy',version:'1'}], photos: [], _count: { photos: 1, interests: 3, prompts: 1 } }));
  db.tosVersion.findFirst.mockImplementation(async ({ where }: any) => ({ id: where.type+'-current',type:where.type,version:'1' }));
  db.experience.create.mockImplementation(async (args: any) => ({ id: 'plan', imageUrl: args.data.imageUrl }));
});
describe('member attachment safety', () => {
  it('rejects IMAGE and TEXT-with-attachment before storing anything', async () => {
    for (const messageType of ['IMAGE','TEXT']) { const r = await request(app).post('/conversations/thread/messages').send({ body: 'hello', messageType, imageUrl: external }); expect(r.status).toBe(400); expect(r.body.error).toBe('message_images_unavailable'); }
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('retains a plain-text URL but removes legacy attachment URLs and image bodies', () => {
    expect(publicMessage({body: external, messageType:'TEXT', imageUrl: external})).toEqual({body:external,messageType:'TEXT',imageUrl:null});
    expect(publicMessage({body: external,messageType:'IMAGE',imageUrl:external}).body).toBe('[Image unavailable]');
    expect(publicMessage({body:'private',deletedAt:new Date()}).body).toBe('[Deleted]');
  });
  it('only allows the exact shipped editorial cover, not lookalike hosts/paths/queries', async () => {
    const valid = { title:'Dinner plan',category:'DINNER',city:'Test',startsAt:new Date(Date.now()+3600000).toISOString(),capacity:4 };
    for (const url of [external,staticCover+'?id=123','https://mysimp.com.evil.test/landing/rooftop-dinner.png','https://mysimp.com/unknown.png']) {
      expect((await request(app).post('/experiences').send({...valid,imageUrl:url})).status).toBe(400);
      expect(publicExperience({imageUrl:url}).imageUrl).toBeNull();
    }
    expect(isTrustedExperienceCover(staticCover)).toBe(true);
    expect((await request(app).post('/experiences').send({...valid,imageUrl:staticCover})).body.imageUrl).toBe(staticCover);
    expect((await request(app).post('/experiences').send(valid)).status).toBe(201);
  });
});
describe('group chat report', () => {
  const report = () => request(app).post('/experiences/plan/chat/msg/report').send({ category:'HARASSMENT', details:'<b>my note</b>' });
  it('records an idempotent report against actual stored sender and evidence', async () => {
    expect((await report()).status).toBe(201);
    const args = db.report.upsert.mock.calls[0][0];
    expect(args.where.reporterId_contextKey).toEqual({reporterId:'member',contextKey:'plan-message:msg:HARASSMENT'});
    expect(args.create).toMatchObject({reporterId:'member',reportedId:'other',experienceId:'plan',category:'HARASSMENT'});
    expect(args.create.details).toContain('actual text'); expect(args.create.details).not.toContain('<b>');
  });
  it('keeps report access when an approved guest loses member eligibility, without returning chat content', async () => {
    db.user.findUnique.mockResolvedValue(null);
    db.experience.findUnique.mockResolvedValue({id:'plan',hostId:'host',isActive:false,status:'CANCELLED'});
    db.experienceRequest.findFirst.mockResolvedValue({id:'approved-guest'});
    const r = await report(); expect(r.status).toBe(201); expect(r.body).toEqual({reportId:'case'});
    expect(db.user.findUnique).not.toHaveBeenCalled();
    expect((await request(app).post('/experiences/plan/chat').send({body:'hello'})).status).toBe(403);
    expect(db.planMessage.create).not.toHaveBeenCalled();
  });
  it('rejects nonparticipants and own/unknown message IDs', async () => {
    db.experience.findUnique.mockResolvedValueOnce({id:'plan',hostId:'stranger',isActive:true,status:'OPEN'});
    expect((await report()).status).toBe(403);
    db.planMessage.findFirst.mockResolvedValueOnce({id:'msg',senderId:'member',body:'mine'});
    expect((await report()).status).toBe(404);
    db.planMessage.findFirst.mockResolvedValueOnce(null);
    expect((await report()).status).toBe(404);
    expect(db.report.upsert).not.toHaveBeenCalled();
  });
  it('rejects empty-after-sanitize group chat', async () => {
    expect((await request(app).post('/experiences/plan/chat').send({body:'<script>bad()</script>'})).status).toBe(400);
    expect(db.planMessage.create).not.toHaveBeenCalled();
  });
});
