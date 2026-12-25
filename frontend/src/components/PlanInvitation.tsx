import { useEffect, useRef, useState } from 'react';
import { Share } from '@capacitor/share';
import { isNative } from '../capacitor';
import { planInvitationUrl, PLAN_INVITATION_TEXT } from '../lib/plan-invitation';
import type { ExperienceDetail } from '../api/experiences';

export function canInviteToPlan(plan: ExperienceDetail, now = Date.now()) {
  return plan.isHost === true && plan.isDemo === false && plan.isActive === true &&
    plan.status === 'OPEN' && Number.isFinite(Date.parse(plan.startsAt)) &&
    Date.parse(plan.startsAt) > now && (plan.capacity === null || plan.approvedCount < plan.capacity) &&
    Boolean(planInvitationUrl(plan.id));
}

export function PlanInvitation({ plan }: { plan: ExperienceDetail }) {
  const [now, setNow] = useState(Date.now);
  const [message, setMessage] = useState('');
  const [manual, setManual] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    const remaining = Date.parse(plan.startsAt) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(remaining, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [plan.startsAt, now]);
  const url = planInvitationUrl(plan.id);
  if (!url || !canInviteToPlan(plan, now)) return null;
  const copy = async () => {
    if (busy.current || !canInviteToPlan(plan)) return;
    busy.current = true; setMessage('');
    try {
      await navigator.clipboard.writeText(url);
      setMessage('Invitation link copied. Paste it into a message to invite someone.');
      setManual(false);
    } catch {
      setManual(true); setMessage('Copy is unavailable. Select and copy the link below.');
    } finally { busy.current = false; }
  };
  const share = async () => {
    if (busy.current || !canInviteToPlan(plan)) return;
    busy.current = true; setMessage('');
    try {
      if (isNative()) {
        await Share.share({ title: 'SIMP invitation', text: PLAN_INVITATION_TEXT, url, dialogTitle: 'Invite someone' });
      } else if (typeof navigator.share === 'function') {
        await navigator.share({ title: 'SIMP invitation', text: PLAN_INVITATION_TEXT, url });
      } else {
        busy.current = false; await copy(); return;
      }
      setMessage('Share sheet closed. SIMP cannot confirm whether an invitation was sent.');
    } catch (error) {
      if ((error as Error)?.name !== 'AbortError') {
        setMessage('Sharing was unavailable or cancelled. You can copy the invitation link instead.');
      }
    } finally { busy.current = false; }
  };
  return <section aria-label="Invite someone" className="my-4 rounded-2xl border border-gold-400/30 bg-gold-400/10 p-4">
    <h2 className="text-lg font-semibold">Invite someone</h2>
    <p className="mt-1 text-sm">Share a link to your open plan. They will need an eligible SIMP account to request a spot, and you still decide who joins. Your private venue and arrival details stay private.</p>
    <div className="mt-4 flex flex-wrap gap-3">
      <button type="button" className="btn-gold min-h-11 px-4" onClick={() => void share()}>Invite someone</button>
      <button type="button" className="btn-gold-outline min-h-11 px-4" onClick={() => void copy()}>Copy invitation link</button>
    </div>
    {message && <p role="status" className="mt-3 text-sm">{message}</p>}
    {manual && <input aria-label="Invitation link" readOnly value={url} className="mt-2 w-full rounded border bg-transparent p-3 text-sm" onFocus={(event) => event.target.select()} />}
  </section>;
}
