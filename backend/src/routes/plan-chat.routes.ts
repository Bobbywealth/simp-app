import { Router } from 'express';
import type { Prisma } from '@prisma/client';
import { publicPhotoWhere } from '../services/photo-visibility.js';
import { z } from 'zod';
import { prisma } from '../config/db.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { requireMemberEligibility } from '../middleware/member-eligibility.js';
import { eligibleMemberIds, counterpartEligible, assertMemberEligibility, type MemberContext } from '../services/member-eligibility.service.js';
import { sanitizeMessage } from '../utils/sanitize.js';
import { AppError } from '../utils/errors.js';
import { getRealtimeServer } from '../sockets/realtime.js';

export const planChatRouter = Router();

const bodySchema = z.object({ body: z.string().trim().min(1).max(1000) });

/** Loads the plan and makes sure the caller is its host or an approved guest. */
async function requireParticipant(db: Prisma.TransactionClient, experienceId: string, me: string, context: MemberContext) {
  const experience = await db.experience.findUnique({
    where: { id: experienceId },
    select: { id: true, hostId: true, title: true, isActive: true, status: true },
  });
  if (!experience || !experience.isActive || experience.status === 'CANCELLED') {
    throw new AppError('experience_not_found', 404, 'Plan not found.');
  }
  if (experience.hostId !== me) {
    if (!(await counterpartEligible(experience.hostId, context, db))) throw new AppError('experience_not_found',404,'Plan not found.');
    const hostBlock = await db.block.findFirst({ where: { OR: [{ blockerId: me, blockedId: experience.hostId }, { blockerId: experience.hostId, blockedId: me }] } });
    if (hostBlock) throw new AppError('experience_not_found',404,'Plan not found.');
    const approved = await db.experienceRequest.findFirst({
      where: { experienceId, requesterId: me, status: 'APPROVED' },
      select: { id: true },
    });
    if (!approved) throw new AppError('not_on_this_plan', 403, 'Only people on this plan can use its chat.');
  }
  return experience;
}

async function blockedWith(db: Prisma.TransactionClient, me: string): Promise<Set<string>> {
  const blocks = await db.block.findMany({
    where: { OR: [{ blockerId: me }, { blockedId: me }] },
    select: { blockerId: true, blockedId: true },
  });
  return new Set(blocks.map((b) => (b.blockerId === me ? b.blockedId : b.blockerId)));
}

async function senderCards(db: Prisma.TransactionClient, ids: string[]) {
  if (ids.length === 0) return new Map<string, { displayName: string | null; photoUrl: string | null }>();
  const users = await db.user.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      profile: { select: { displayName: true } },
      photos: { where: publicPhotoWhere(), orderBy: { position: 'asc' }, take: 1, select: { url: true } },
    },
  });
  return new Map(users.map((u) => [u.id, { displayName: u.profile?.displayName ?? null, photoUrl: u.photos[0]?.url ?? null }]));
}

// Messages, oldest first within the page. `before` pages backwards through history.
planChatRouter.get('/experiences/:id/chat', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const experienceId = z.string().min(1).parse(req.params.id);
    const me = req.userId!;
    const query = z
      .object({ before: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) })
      .parse(req.query);
    // Membership changes lock the same Experience row for update. Reading
    // under a shared lock prevents a post-removal read from racing that change.
    const pageResult = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Experience" WHERE id = ${experienceId} FOR SHARE`;
      const context = await assertMemberEligibility(me, tx, undefined, req.sessionFamilyId);
      await requireParticipant(tx, experienceId, me, context);
      const blocked = await blockedWith(tx, me);
      const rows = await tx.planMessage.findMany({
        where: {
          experienceId,
          deletedAt: null,
          ...(blocked.size ? { senderId: { notIn: [...blocked] } } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
        ...(query.before ? { cursor: { id: query.before }, skip: 1 } : {}),
      });
      const hasMore = rows.length > query.limit;
      const page = (hasMore ? rows.slice(0, query.limit) : rows).reverse();
      const eligible = await eligibleMemberIds(page.map((m) => m.senderId), context, context.email, tx);
      const visible = page.filter((m) => m.senderId === me || eligible.has(m.senderId));
      const cards = await senderCards(tx, [...new Set(visible.map((m) => m.senderId))]);
      return {
        messages: visible.map((m) => ({
          id: m.id, senderId: m.senderId,
          senderName: cards.get(m.senderId)?.displayName ?? null,
          senderPhotoUrl: cards.get(m.senderId)?.photoUrl ?? null,
          body: sanitizeMessage(m.body), createdAt: m.createdAt, mine: m.senderId === me,
        })),
        nextCursor: hasMore ? page[0]?.id ?? null : null, hasMore,
      };
    });
    res.json(pageResult);
  } catch (error) {
    next(error);
  }
});

planChatRouter.post('/experiences/:id/chat', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const experienceId = z.string().min(1).parse(req.params.id);
    const me = req.userId!;
    const input = bodySchema.parse(req.body);
    const body = sanitizeMessage(input.body).trim();
    if (!body) throw new AppError('empty_message', 400, 'Enter a message.');

    const { payload, recipientIds } = await prisma.$transaction(async (tx) => {
      // Approvals, withdrawals, removals and plan cancellation already lock
      // Experience FOR UPDATE. Recheck authorization after acquiring that lock.
      await tx.$queryRaw`SELECT id FROM "Experience" WHERE id = ${experienceId} FOR UPDATE`;
      const context = await assertMemberEligibility(me, tx, undefined, req.sessionFamilyId);
      const experience = await requireParticipant(tx, experienceId, me, context);
      const message = await tx.planMessage.create({ data: { experienceId, senderId: me, body } });
      const card = (await senderCards(tx, [me])).get(me);
      const approved = await tx.experienceRequest.findMany({ where: { experienceId, status: 'APPROVED' }, select: { requesterId: true } });
      const blocked = await blockedWith(tx, me);
      const eligible = await eligibleMemberIds([experience.hostId, ...approved.map((a) => a.requesterId)], context, context.email, tx);
      return {
        payload: {
          id: message.id, senderId: me, senderName: card?.displayName ?? null,
          senderPhotoUrl: card?.photoUrl ?? null, body: message.body, createdAt: message.createdAt,
        },
        recipientIds: [...eligible].filter((id) => id !== me && !blocked.has(id)),
      };
    });
    // Socket routing can race a later membership change; emit only a refresh
    // signal, never a private message body. Updated clients reauthorize via GET;
    // older installed clients ignore this new event and retain their polling.
    for (const userId of recipientIds) {
      getRealtimeServer()?.to(`user:${userId}`).emit('plan:changed', { experienceId });
    }
    res.status(201).json({ message: { ...payload, mine: true } });
  } catch (error) {
    next(error);
  }
});

// Report a specific group-chat message to the existing moderation queue. The
// server binds the report to the stored message/sender, not client allegations.
const planReportSchema = z.object({
  category: z.enum(['HARASSMENT','HATE_SPEECH','SCAM','INAPPROPRIATE_SEXUAL_CONTENT','UNDERAGE_USER','THREAT_VIOLENCE','SPAM','OTHER']),
  details: z.string().trim().max(1000).optional(),
});
planChatRouter.post('/experiences/:id/chat/:messageId/report', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const experienceId = z.string().min(1).parse(req.params.id);
    const messageId = z.string().min(1).parse(req.params.messageId);
    const me = req.userId!;
    const input = planReportSchema.parse(req.body);
    // Reporting is a safety escape, not an interaction; retain it after loss
    // of onboarding or counterpart eligibility, blocking, or plan cancellation.
    // Caller must still be the host or an approved guest; no chat data is returned.
    const plan = await prisma.experience.findUnique({ where: { id: experienceId }, select: { hostId: true } });
    if (!plan) throw new AppError('experience_not_found', 404, 'Plan not found.');
    if (plan.hostId !== me && !(await prisma.experienceRequest.findFirst({ where: { experienceId, requesterId: me, status: 'APPROVED' }, select: { id: true } }))) {
      throw new AppError('not_on_this_plan', 403, 'Only people on this plan can report a message.');
    }
    const message = await prisma.planMessage.findFirst({ where: { id: messageId, experienceId }, select: { id: true, senderId: true, body: true } });
    if (!message || message.senderId === me) throw new AppError('message_not_found', 404, 'Message not found.');
    const contextKey = `plan-message:${message.id}:${input.category}`;
    const report = await prisma.report.upsert({
      where: { reporterId_contextKey: { reporterId: me, contextKey } },
      update: {},
      create: {
        reporterId: me, reportedId: message.senderId, experienceId,
        category: input.category, reason: 'Group chat message', contextKey,
        details: `Message ID: ${message.id}\nMessage: ${sanitizeMessage(message.body).slice(0, 1000)}${input.details ? `\nReported details: ${sanitizeMessage(input.details)}` : ''}`,
      },
    });
    res.status(201).json({ reportId: report.id });
  } catch (error) {
    next(error);
  }
});
