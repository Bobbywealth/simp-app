import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { getConversations } from '../api/messages';
import type { ConversationSummary } from '../types';
import { getRealtimeSocket } from '../lib/realtime';
import { SimpLogo } from '../components/SimpLogo';
import { ShareButton } from '../components/ShareButton';
import { useAuth } from '../store/auth';

import { memberGateEpoch, useMemberGate } from '../store/memberGate';

export default function Messages() {
  const userId = useAuth((state) => state.user?.id);
  const epoch = useMemberGate(state => state.epoch);
  if (!userId) return <p role="alert">Sign in to view your conversations.</p>;
  return <ScopedInbox key={JSON.stringify([userId, epoch])} userId={userId} epoch={epoch}/>;
}

function ScopedInbox({ userId, epoch }: { userId: string; epoch: number }) {
  const navigate = useNavigate();
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<(append?: boolean) => void>(() => {});

  useEffect(() => {
    let active = true;
    let inFlight = false;
    let pendingRefresh = false;
    let pendingAppend = false;
    let revision = 0;
    let pagesLoaded = 1;
    let nextCursor: string | null = null;
    let initialized = false;
    const current = () => active && useAuth.getState().user?.id === userId && memberGateEpoch() === epoch;
    const run = async (append = false) => {
      if (!current()) return;
      if (inFlight) {
        if (!append) pendingRefresh = true;
        else if (nextCursor) { pendingAppend = true; setLoadingMore(true); }
        return;
      }
      if (append && !nextCursor) return;
      inFlight = true;
      const requestRevision = revision;
      const valid = () => current() && requestRevision === revision;
      if (append) setLoadingMore(true);
      else if (!initialized) setLoading(true);
      setError(null);
      try {
        const rows: ConversationSummary[] = [];
        let cursor = append ? nextCursor : null;
        let fetchedPages = 0;
        const targetPages = append ? 1 : pagesLoaded;
        do {
          const response = await getConversations(cursor ?? undefined);
          if (!valid()) return;
          rows.push(...response.conversations);
          fetchedPages++;
          const proposedCursor: string | null = response.hasMore ? response.nextCursor : null;
          cursor = proposedCursor && proposedCursor !== cursor ? proposedCursor : null;
        } while (cursor && fetchedPages < targetPages);
        if (!valid()) return;
        // Re-fetch the loaded page window so revoked/deleted rows don't survive
        // a refresh merely because they happened to be on an older page.
        setConversations(previous => [...new Map([...(append ? previous : []), ...rows].map(row => [row.id, row])).values()]);
        pagesLoaded = append ? pagesLoaded + fetchedPages : fetchedPages;
        nextCursor = cursor;
        setHasMore(Boolean(cursor));
        initialized = true;
      } catch {
        if (!valid()) return;
        // An unavailable authorized read cannot validate cached private previews.
        setConversations([]);
        setHasMore(false);
        nextCursor = null;
        pagesLoaded = 1;
        initialized = false;
        setError('Unable to verify your conversations. Try again.');
      } finally {
        inFlight = false;
        if (current()) {
          setLoading(false);
          setLoadingMore(false);
          if (pendingRefresh) {
            pendingRefresh = false;
            void run();
          } else if (pendingAppend) {
            pendingAppend = false;
            void run(true);
          }
        }
      }
    };
    controller.current = append => void run(append);
    const refresh = () => { if (document.visibilityState !== 'hidden') void run(); };
    const onBlock = (payload: { userId?: string; byUserId?: string } | null) => {
      if (!current()) return;
      const peer = payload?.byUserId ?? payload?.userId;
      if (!peer || peer === userId) return;
      revision++; // A read started before this revocation can never restore it.
      setConversations(rows => rows.filter(row => row.otherUser.userId !== peer));
      void run();
    };
    const socket = getRealtimeSocket();
    // Socket payloads may be delayed or out of order. Do not trust their text,
    // unread counts or conversation membership; use an authenticated read.
    socket.on('inbox:update', refresh);
    socket.on('connect', refresh);
    socket.on('safety:block', onBlock);
    window.addEventListener('focus', refresh);
    window.addEventListener('simp:inbox-read', refresh);
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(() => { if (!inFlight) refresh(); }, 15_000);
    void run();
    return () => {
      active = false;
      controller.current = () => {};
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('simp:inbox-read', refresh);
      document.removeEventListener('visibilitychange', refresh);
      socket.off('inbox:update', refresh);
      socket.off('connect', refresh);
      socket.off('safety:block', onBlock);
    };
  }, [userId, epoch]);

  return (
    <div className="relative flex min-h-screen flex-col bg-ink-950 text-white">
      <div className="pointer-events-none absolute inset-0 bg-ink-radial" />
      <header className="relative z-10 mx-auto flex w-full max-w-2xl items-end justify-between gap-3 px-6 pb-6 pt-safe">
        <div className="pt-5">
          <p className="text-[10px] font-semibold uppercase tracking-[0.26em] text-gold-300">Connections</p>
          <h1 className="display-heading mt-1 text-4xl font-light leading-none">Correspondence</h1>
          <p className="mt-2 max-w-xs text-sm leading-relaxed text-white/60">
            A quieter place for the people you chose. Write back when you have something real to say.
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate('/notifications')}
          className="mb-1 flex h-11 w-11 items-center justify-center rounded-full border border-white/10 bg-white/5 text-gold-300 transition hover:border-gold-400/40"
          aria-label="Open notifications"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.7">
            <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
          </svg>
        </button>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-2xl flex-1 px-5 pb-28 sm:px-6">
        {loading && <InboxSkeleton />}
        {!loading && error && (
          <div className="mx-2 mt-16 rounded-2xl border border-red-400/20 bg-red-500/5 p-6 text-center">
            <p className="text-sm text-white/70">{error}</p>
            <button type="button" onClick={() => controller.current()} className="btn-gold-outline mt-4 px-5 py-2 text-xs uppercase tracking-[0.18em]">
              Try again
            </button>
          </div>
        )}
        {!loading && !error && conversations.length === 0 && (
          <div className="flex flex-col items-center px-6 py-16 text-center">
            <SimpLogo size={58} variant="emblem" />
            <h2 className="display-heading mt-5 text-2xl font-light">Make a plan. Keep in touch.</h2>
            <p className="mt-2 text-sm leading-relaxed text-white/60">Connect through an experience and keep the conversation going here.</p>
            <button type="button" onClick={() => navigate('/discover')} className="btn-gold mt-6 px-7 py-3 text-xs font-semibold uppercase tracking-[0.18em]">
              Browse plans
            </button>
            <div className="mt-6">
              <ShareButton text="Join me on SIMP and make a plan!" />
            </div>
          </div>
        )}
        {!loading && conversations.length > 0 && (
          <><ul className="divide-y divide-white/[0.08]">
            {conversations.map((conversation, index) => (
              <motion.li
                key={conversation.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: Math.min(index * 0.035, 0.25) }}
              >
                <button
                  type="button"
                  onClick={() => navigate(`/messages/${conversation.id}`)}
                  className="flex w-full items-center gap-5 px-1 py-5 text-left transition hover:bg-white/[0.035] focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold-400"
                >
                  <div className="relative h-20 w-16 shrink-0 overflow-hidden rounded-[1.15rem] border border-white/15 bg-ink-800">
                    {conversation.otherUser.thumbnailUrl || conversation.otherUser.photoUrl ? (
                      <img
                        src={conversation.otherUser.thumbnailUrl ?? conversation.otherUser.photoUrl ?? undefined}
                        alt={conversation.otherUser.displayName}
                        className="h-full w-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-xl text-white/60">
                        {conversation.otherUser.displayName.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate font-serif text-lg text-white">{conversation.otherUser.displayName}</h2>
                      {conversation.otherUser.isVerified && (
                        <span className="flex h-4 w-4 items-center justify-center rounded-full bg-gold-400 text-[9px] font-bold text-black" aria-label="Verified profile">✓</span>
                      )}
                      <span className="ml-auto shrink-0 text-[10px] text-white/60">
                        {formatTime(conversation.latestMessage?.createdAt ?? conversation.updatedAt)}
                      </span>
                    </div>
                    <div className="mt-2 flex items-center gap-2">
                      <p className={`min-w-0 flex-1 truncate text-sm ${conversation.unreadCount ? 'font-medium text-white/90' : 'text-white/60'}`}>
                        {conversation.latestMessage
                          ? conversation.latestMessage.deletedAt
                            ? 'Message removed'
                            : conversation.latestMessage.body
                          : 'Say hello when you’re ready.'}
                      </p>
                      {conversation.unreadCount > 0 && (
                        <span className="flex min-w-5 items-center justify-center rounded-full bg-gold-400 px-1.5 py-0.5 text-[10px] font-bold text-black">
                          {conversation.unreadCount > 99 ? '99+' : conversation.unreadCount}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              </motion.li>
            ))}
          </ul>{hasMore && <button className="btn-gold-outline mx-auto mt-7 flex" disabled={loadingMore} onClick={() => controller.current(true)}>{loadingMore ? 'Loading…' : 'Load more conversations'}</button>}</>
        )}
      </main>
    </div>
  );
}

function InboxSkeleton() {
  return (
    <div className="overflow-hidden rounded-3xl border border-white/[0.08] bg-black/20">
      {[0, 1, 2, 3].map((item) => (
        <div key={item} className="flex items-center gap-3 border-b border-white/[0.06] px-4 py-4 last:border-0">
          <div className="h-16 w-16 animate-pulse rounded-full bg-white/[0.07]" />
          <div className="flex-1 space-y-2">
            <div className="h-4 w-28 animate-pulse rounded bg-white/[0.07]" />
            <div className="h-3 w-4/5 animate-pulse rounded bg-white/[0.05]" />
          </div>
        </div>
      ))}
    </div>
  );
}

function formatTime(value: string) {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
