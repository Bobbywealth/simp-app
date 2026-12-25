import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../config/db.js';
import { publicMessage } from '../services/member-media.js';
import { publicPhotoWhere } from '../services/photo-visibility.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { requireMemberEligibility, memberContext } from '../middleware/member-eligibility.js';
import { eligibleMemberWhere, eligibleMemberIds, requireEligiblePair } from '../services/member-eligibility.service.js';
import { AppError } from '../utils/errors.js';
import { getRealtimeServer } from '../sockets/realtime.js';
import {
  authorizeConversation,
  markMessagesDelivered,
  markMessagesRead,
  sendMessage,
} from '../services/messaging.service.js';
import { cloudinaryThumbnailUrl } from '../services/cloudinary.service.js';
import { lockRelationshipPairs } from '../services/relationship-lock.js';
import { trackAnalytics } from '../services/analytics.service.js';

export const messagesRouter = Router();

const sendSchema = z.object({
  body: z.string().trim().min(1).max(2_000),
  clientId: z.string().trim().min(8).max(100).optional(),
  messageType: z.enum(['TEXT', 'IMAGE']).default('TEXT'),
  imageUrl: z.string().url().optional(),
}).refine(
  (data) => data.messageType !== 'IMAGE' || (data.imageUrl && data.imageUrl.length > 0),
  { message: 'imageUrl is required when messageType is IMAGE', path: ['imageUrl'] },
);
const receiptSchema = z.object({ throughMessageId: z.string().min(1).optional() });

messagesRouter.get('/conversations', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.userId!;
    const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit ?? '20'), 10) || 20));
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const blocks = await prisma.block.findMany({
      where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      select: { blockerId: true, blockedId: true },
    });
    const blockedIds = blocks.map((item) => (item.blockerId === userId ? item.blockedId : item.blockerId));

    const conversations = await prisma.conversation.findMany({
      where: {
        match: {
          isActive: true,
          OR: [{ userAId: userId }, { userBId: userId }],
          userAId: { notIn: blockedIds },
          userBId: { notIn: blockedIds },
          userA: eligibleMemberWhere(memberContext(req), memberContext(req).email),
          userB: eligibleMemberWhere(memberContext(req), memberContext(req).email),
        },
      },
      include: {
        match: {
          include: {
            userA: { select: { id: true, profile: true, photos: { where: publicPhotoWhere(), take: 1, orderBy: { position: 'asc' } } } },
            userB: { select: { id: true, profile: true, photos: { where: publicPhotoWhere(), take: 1, orderBy: { position: 'asc' } } } },
          },
        },
        messages: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' }, take: 1, include: { sender: { select: { status: true, deletedAt: true } } } },
        _count: {
          select: { messages: { where: { senderId: { not: userId }, readAt: null, deletedAt: null } } },
        },
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    const hasMore = conversations.length > limit;
    const page = hasMore ? conversations.slice(0, limit) : conversations;
    const eligible = await eligibleMemberIds(page.map((c) => c.match.userAId === userId ? c.match.userBId : c.match.userAId), memberContext(req), memberContext(req).email);
    res.json({
      conversations: page.filter((c) => eligible.has(c.match.userAId === userId ? c.match.userBId : c.match.userAId)).map((conversation) => {
        const other =
          conversation.match.userAId === userId
            ? conversation.match.userB
            : conversation.match.userA;
        return {
          id: conversation.id,
          matchId: conversation.matchId,
          updatedAt: conversation.updatedAt,
          otherUser: {
            userId: other.id,
            displayName: other.profile?.displayName ?? 'SIMP member',
            photoUrl: other.photos[0]?.url ?? null,
            thumbnailUrl: other.photos[0] ? cloudinaryThumbnailUrl(other.photos[0].url) : null,
            isVerified: other.profile?.isVerified ?? false,
          },
          latestMessage: conversation.messages[0]
            ? {
                ...publicMessage(conversation.messages[0]),
                body:
                  conversation.messages[0].sender.status === 'DELETED' ||
                  conversation.messages[0].sender.deletedAt
                    ? '[Deleted]'
                    : publicMessage(conversation.messages[0]).body,
              }
            : null,
          unreadCount: conversation._count.messages,
        };
      }),
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
      hasMore,
    });
  } catch (error) {
    next(error);
  }
});

messagesRouter.get('/conversations/unread-count', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const count = await prisma.message.count({
      where: {
        senderId: { not: req.userId! },
        readAt: null,
        deletedAt: null,
        conversation: {
          match: {
            isActive: true,
            OR: [{ userAId: req.userId! }, { userBId: req.userId! }],
            userA: eligibleMemberWhere(memberContext(req), memberContext(req).email),
            userB: eligibleMemberWhere(memberContext(req), memberContext(req).email),
          },
        },
      },
    });
    res.json({ count });
  } catch (error) {
    next(error);
  }
});

messagesRouter.post('/matches/:matchId/conversation', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const conversation = await prisma.$transaction(async (tx) => {
      const userId = req.userId!;
      const initial = await tx.match.findUnique({ where: { id: req.params.matchId } });
      if (!initial || (initial.userAId !== userId && initial.userBId !== userId)) {
        throw new AppError('match_not_found', 404, 'Match not found.');
      }
      await lockRelationshipPairs(tx, [[initial.userAId, initial.userBId]]);
      const match = await tx.match.findUnique({ where: { id: req.params.matchId } });
      if (!match || (match.userAId !== userId && match.userBId !== userId)) {
        throw new AppError('match_not_found', 404, 'Match not found.');
      }
      if (!match.isActive) throw new AppError('match_inactive', 409, 'This match is no longer active.');
      const otherId = match.userAId === userId ? match.userBId : match.userAId;
      await requireEligiblePair(userId, otherId, tx);
      const block = await tx.block.findFirst({ where: { OR: [{ blockerId: userId, blockedId: otherId }, { blockerId: otherId, blockedId: userId }] } });
      if (block) throw new AppError('messaging_blocked', 403, 'Messaging is unavailable.');
      return tx.conversation.upsert({
        where: { matchId: match.id }, create: { matchId: match.id }, update: {},
      });
    });
    res.status(201).json({ conversationId: conversation.id });
  } catch (error) {
    next(error);
  }
});

messagesRouter.get('/conversations/:id', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const { result, photo } = await prisma.$transaction(async (tx) => {
      const result = await authorizeConversation(tx, req.params.id!, req.userId!);
      const photo = await tx.photo.findFirst({ where: { userId: result.other.id, ...publicPhotoWhere() }, orderBy: { position: 'asc' } });
      return { result, photo };
    });
    const other = result.other;
    res.json({
      id: result.conversation.id,
      matchId: result.conversation.matchId,
      otherUser: {
        userId: other.id,
        displayName: other.profile?.displayName ?? 'SIMP member',
        photoUrl: photo?.url ?? null,
        thumbnailUrl: photo ? cloudinaryThumbnailUrl(photo.url) : null,
      },
    });
  } catch (error) {
    next(error);
  }
});

messagesRouter.get('/conversations/:id/messages', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const conversationId = req.params.id!;
    const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit ?? '40'), 10) || 40));
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const rows = await prisma.$transaction(async (tx) => {
      await authorizeConversation(tx, conversationId, req.userId!);
      return tx.message.findMany({
        where: { conversationId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        include: { sender: { select: { status: true, deletedAt: true } } },
      });
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    res.json({
      messages: [...page].reverse().map((msg) => ({
        ...publicMessage(msg),
        body: msg.sender.status === 'DELETED' || msg.sender.deletedAt ? '[Deleted]' : publicMessage(msg).body,
      })),
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
      hasMore,
    });
  } catch (error) {
    next(error);
  }
});

messagesRouter.post(
  '/conversations/:id/messages',
  requireAuth, requireMemberEligibility,
  async (req: AuthedRequest, res, next) => {
    try {
      const input = sendSchema.parse(req.body);
      const message = await sendMessage({
        conversationId: req.params.id!,
        senderId: req.userId!,
        ...input,
      });
      // Server-side message_sent event for funnel analysis. Per-user
      // first_message milestone is tracked client-side via trackMilestone.
      setImmediate(() => {
        void trackAnalytics({
          event: 'message_sent',
          userId: req.userId!,
          source: 'server',
          properties: { conversationId: req.params.id! },
        });
      });
      res.status(201).json(message);
    } catch (error) {
      next(error);
    }
  },
);

messagesRouter.post('/conversations/:id/delivered', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const input = receiptSchema.parse(req.body);
    const result = await markMessagesDelivered(req.params.id!, req.userId!, input.throughMessageId);
    getRealtimeServer()?.to(`conversation:${req.params.id}`).emit('message:delivered', {
      conversationId: req.params.id,
      userId: req.userId,
      at: result.at,
      throughMessageId: input.throughMessageId,
    });
    res.json({ ok: true, deliveredAt: result.at });
  } catch (error) {
    next(error);
  }
});

messagesRouter.post('/conversations/:id/read', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const input = receiptSchema.parse(req.body);
    const result = await markMessagesRead(req.params.id!, req.userId!, input.throughMessageId);
    getRealtimeServer()?.to(`conversation:${req.params.id}`).emit('message:read', {
      conversationId: req.params.id,
      userId: req.userId,
      at: result.at,
      throughMessageId: input.throughMessageId,
    });
    res.json({ ok: true, readAt: result.at });
  } catch (error) {
    next(error);
  }
});

messagesRouter.get('/messages/:id', requireAuth, requireMemberEligibility, async (req: AuthedRequest, res, next) => {
  try {
    const message = await prisma.$transaction(async (tx) => {
      const initial = await tx.message.findUnique({ where: { id: req.params.id }, select: { conversationId: true } });
      if (!initial) throw new AppError('message_not_found', 404, 'Message not found.');
      try {
        await authorizeConversation(tx, initial.conversationId, req.userId!);
      } catch (error) {
        if (error instanceof AppError && error.code === 'not_your_conversation') {
          throw new AppError('message_not_found', 404, 'Message not found.');
        }
        throw error;
      }
      const current = await tx.message.findUnique({ where: { id: req.params.id } });
      if (!current) throw new AppError('message_not_found', 404, 'Message not found.');
      return current;
    });
    res.json(publicMessage(message));
  } catch (error) {
    next(error);
  }
});

messagesRouter.delete('/messages/:id', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const message = await prisma.message.findUnique({ where: { id: req.params.id } });
    if (!message || message.senderId !== req.userId) {
      throw new AppError('message_not_found', 404, 'Message not found.');
    }
    if (Date.now() - message.createdAt.getTime() > 15 * 60 * 1_000) {
      throw new AppError('delete_window_expired', 409, 'Messages can be removed for 15 minutes.');
    }
    const updated = await prisma.message.update({
      where: { id: message.id },
      data: { body: '', deletedAt: new Date() },
    });
    getRealtimeServer()?.to(`conversation:${message.conversationId}`).emit('message:deleted', {
      conversationId: message.conversationId,
      messageId: message.id,
      deletedAt: updated.deletedAt,
    });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});
