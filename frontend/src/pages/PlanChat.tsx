import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  getExperience,
  getPlanChat,
  sendPlanChat,
  reportPlanMessage, PLAN_REPORT_CATEGORIES, type PlanReportCategory,
  type PlanChatMessage,
} from '../api/experiences';
import { getRealtimeSocket } from '../lib/realtime';
import { ApiError } from '../api/client';
import { useAuth } from '../store/auth';
import { memberGateEpoch, useMemberGate } from '../store/memberGate';

const POLL_MS = 10_000;
const CLOSED_MESSAGE = 'This chat is no longer open to you. Only people on the plan can participate.';
const isAccessDenied = (error: unknown) => error instanceof ApiError && [401, 403, 404, 409, 451].includes(error.status ?? 0);

/** Group chat for a plan: the host and everyone the host approved. */
export default function PlanChat() {
  const { id } = useParams<{ id: string }>();
  const viewerId = useAuth(state => state.user?.id);
  const epoch = useMemberGate(state => state.epoch);
  if (!id || !viewerId) return <p role="alert">{CLOSED_MESSAGE}</p>;
  // Route, account and session changes discard drafts and previously authorized private content.
  return <ScopedPlanChat key={JSON.stringify([id, viewerId, epoch])} id={id} viewerId={viewerId} epoch={epoch} />;
}

function ScopedPlanChat({ id, viewerId, epoch }: { id: string; viewerId: string; epoch: number }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState('Plan chat');
  const [messages, setMessages] = useState<PlanChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);
  const [connectionNotice, setConnectionNotice] = useState('');
  const [sendNotice, setSendNotice] = useState('');
  const [composer, setComposer] = useState('');
  const [sending, setSending] = useState(false);
  const [reportTarget, setReportTarget] = useState<PlanChatMessage | null>(null);
  const [reportCategory, setReportCategory] = useState<PlanReportCategory>('HARASSMENT');
  const [reportDetails, setReportDetails] = useState('');
  const [reporting, setReporting] = useState(false);
  const [reportNotice, setReportNotice] = useState('');
  const scrollerRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const activeRef = useRef(true);
  const closedRef = useRef(false);
  const generation = useRef(0);
  const refreshing = useRef(false);
  const sendInFlight = useRef(false);
  const current = useCallback(() => activeRef.current && !closedRef.current && useAuth.getState().user?.id === viewerId && memberGateEpoch() === epoch, [viewerId, epoch]);
  const closeChat = useCallback(() => {
    if (!activeRef.current || closedRef.current) return;
    closedRef.current = true; generation.current++;
    setClosed(true); setError(CLOSED_MESSAGE); setLoading(false); setTitle('Plan chat');
    setMessages([]); setHasMore(false); setNextCursor(null); setComposer('');
    setReportTarget(null); setReportDetails(''); setReportNotice(''); setSendNotice(''); setConnectionNotice('');
  }, []);
  const handleAccessError = useCallback((cause: unknown) => {
    if (!current() || !isAccessDenied(cause)) return false;
    closeChat(); return true;
  }, [current, closeChat]);

  const merge = useCallback((incoming: PlanChatMessage[]) => {
    setMessages((current) => {
      const byId = new Map(current.map((m) => [m.id, m]));
      for (const m of incoming) byId.set(m.id, m);
      return [...byId.values()].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    });
  }, []);

  const loadInitial = useCallback(async () => {
    if (!current()) return;
    const attempt = ++generation.current;
    const valid = () => current() && generation.current === attempt;
    setLoading(true); setError(null);
    try {
      const [detail, chat] = await Promise.all([getExperience(id), getPlanChat(id)]);
      if (!valid()) return;
      setTitle(detail.title); setMessages(chat.messages);
      setHasMore(chat.hasMore); setNextCursor(chat.nextCursor);
      setConnectionNotice('');
    } catch (cause) {
      if (!valid()) return;
      if (!handleAccessError(cause)) setError('Could not load the chat. Check your connection and try again.');
    } finally {
      if (valid()) setLoading(false);
    }
  }, [current, id, handleAccessError]);

  useEffect(() => {
    activeRef.current = true;
    void loadInitial();
    return () => { activeRef.current = false; generation.current++; };
  }, [loadInitial]);

  const refreshNewest = useCallback(async () => {
    if (!current() || loading || error || refreshing.current) return;
    refreshing.current = true;
    try {
      const chat = await getPlanChat(id);
      if (!current()) return;
      merge(chat.messages);
      setConnectionNotice('');
    } catch (cause) {
      if (!current()) return;
      if (!handleAccessError(cause)) setConnectionNotice('Connection interrupted. Checking for new messages…');
    } finally {
      refreshing.current = false;
    }
  }, [current, loading, error, id, merge, handleAccessError]);

  // Never trust a message body's realtime payload as proof of current access.
  // A signal prompts an authenticated read; removal/cancellation immediately
  // fences older reads and hides cached chat contents.
  useEffect(() => {
    const socket = getRealtimeSocket();
    const onMessage = (payload: { experienceId?: string }) => {
      if (payload?.experienceId === id) void refreshNewest();
    };
    const onRevoked = (payload: { experienceId?: string }) => {
      if (payload?.experienceId === id && current()) closeChat();
    };
    socket.on('plan:message', onMessage);
    socket.on('plan:changed', onMessage);
    socket.on('experience:removed', onRevoked);
    socket.on('experience:cancelled', onRevoked);
    const timer = window.setInterval(() => void refreshNewest(), POLL_MS);
    return () => {
      socket.off('plan:message', onMessage);
      socket.off('plan:changed', onMessage);
      socket.off('experience:removed', onRevoked);
      socket.off('experience:cancelled', onRevoked);
      window.clearInterval(timer);
    };
  }, [id, closeChat, current, refreshNewest]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  async function loadOlder() {
    if (!current() || !nextCursor) return;
    try {
      const chat = await getPlanChat(id, nextCursor);
      if (!current()) return;
      stickRef.current = false;
      merge(chat.messages); setHasMore(chat.hasMore); setNextCursor(chat.nextCursor);
    } catch (cause) {
      if (current() && !handleAccessError(cause)) setConnectionNotice('Earlier messages could not load. Try again.');
    }
  }

  async function onSend(e: FormEvent) {
    e.preventDefault();
    const body = composer.trim();
    if (!current() || !body || sendInFlight.current) return;
    sendInFlight.current = true;
    setSending(true); setSendNotice('');
    try {
      const res = await sendPlanChat(id, body);
      if (!current()) return;
      setComposer(''); stickRef.current = true; merge([res.message]);
    } catch (cause) {
      if (current() && !handleAccessError(cause)) setSendNotice('Message not confirmed. Check the chat before retrying.');
    } finally {
      sendInFlight.current = false;
      if (current()) setSending(false);
    }
  }

  async function submitReport(e: FormEvent) {
    e.preventDefault();
    if (!current() || !reportTarget || reporting) return;
    setReporting(true); setReportNotice('');
    try {
      await reportPlanMessage(id, reportTarget.id, reportCategory, reportDetails.trim() || undefined);
      if (current()) { setReportTarget(null); setReportDetails(''); setReportNotice('Report submitted for review.'); }
    } catch { if (current()) setReportNotice('Report could not be submitted. Please try again.'); }
    finally { if (current()) setReporting(false); }
  }

  return (
    <div className="relative flex h-screen min-h-0 flex-col bg-ink-950 text-white">
      <header className="relative z-10 flex items-center justify-between border-b border-white/10 px-5 pb-3 pt-safe pt-5">
        <button
          onClick={() => navigate(id ? `/experiences/${id}` : '/experiences')}
          className="text-xs font-medium uppercase tracking-[0.2em] text-white/60 hover:text-white"
        >
          ‹ Plan
        </button>
        <div className="min-w-0 px-3 text-center">
          <p className="text-[10px] font-semibold uppercase tracking-[0.28em] text-gold-300">Group chat</p>
          <h1 className="truncate text-sm text-white/85">{title}</h1>
        </div>
        <span className="w-12" />
      </header>

      {loading && <p className="p-8 text-center text-sm text-white/60">Loading…</p>}
      {error && !loading && <div className="p-8 text-center text-sm text-white/60"><p role="alert">{error}</p>{!closed && <button type="button" className="mt-4 min-h-11 underline" onClick={() => void loadInitial()}>Try again</button>}</div>}

      {!loading && !error && (
        <>
          <div
            ref={scrollerRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
            className="relative z-10 flex-1 space-y-3 overflow-y-auto px-4 py-4"
          >
            {hasMore && (
              <button onClick={() => void loadOlder()} className="mx-auto block text-xs uppercase tracking-[0.16em] text-white/60 hover:text-white/70">
                Earlier messages
              </button>
            )}
            {messages.length === 0 && (
              <p className="py-16 text-center text-sm text-white/60">No messages yet. Say hello to everyone going.</p>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`flex ${m.mine ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 ${m.mine ? 'bg-gold-400 text-ink-950' : 'border border-white/10 bg-white/[0.05] text-white'}`}>
                  {!m.mine && <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-gold-200">{m.senderName ?? 'Guest'}</p>}
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{m.body}</p>
                  <p className={`mt-1 text-[10px] ${m.mine ? 'text-ink-950/60' : 'text-white/60'}`}>
                    {new Date(m.createdAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                  </p>
                  {!m.mine && <button type="button" className="mt-1 text-xs underline text-white/80" onClick={() => { setReportTarget(m); setReportCategory('HARASSMENT'); setReportDetails(''); setReportNotice(''); }}>Report message</button>}
                </div>
              </div>
            ))}
          </div>

          {connectionNotice && <p role="status" className="px-4 py-2 text-sm text-white/80">{connectionNotice}</p>}
          {sendNotice && <p role="status" className="px-4 py-2 text-sm text-white/80">{sendNotice}</p>}
          {reportNotice && <p role="status" className="px-4 py-2 text-sm text-white/80">{reportNotice}</p>}
          {reportTarget && <form onSubmit={submitReport} className="relative z-20 border-t border-white/10 p-4 space-y-2" aria-label="Report group chat message">
            <p className="font-semibold">Report message from {reportTarget.senderName ?? 'Guest'}</p>
            <label className="block text-sm">Reason<select value={reportCategory} onChange={(e) => setReportCategory(e.target.value as PlanReportCategory)} className="input-luxe block w-full">{PLAN_REPORT_CATEGORIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label className="block text-sm">Additional details (optional)<textarea value={reportDetails} onChange={(e) => setReportDetails(e.target.value)} maxLength={1000} rows={2} className="input-luxe block w-full" /></label>
            <div className="flex gap-3"><button type="button" disabled={reporting} onClick={() => setReportTarget(null)} className="min-h-11 underline">Cancel</button><button type="submit" disabled={reporting} className="btn-gold min-h-11 px-4">Submit report</button></div>
          </form>}
          <form onSubmit={onSend} className="relative z-10 flex items-end gap-2 border-t border-white/10 px-4 py-3" style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 12px)' }}>
            <textarea
              value={composer}
              onChange={(e) => setComposer(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              maxLength={1000}
              rows={1}
              aria-label="Message the group"
              placeholder="Message everyone on this plan…"
              className="input-luxe max-h-32 min-h-11 flex-1 resize-none"
            />
            <button type="submit" disabled={sending || !composer.trim()} className="btn-gold min-h-11 px-5 text-xs font-semibold uppercase tracking-[0.16em] disabled:opacity-50">
              Send
            </button>
          </form>
        </>
      )}
    </div>
  );
}
