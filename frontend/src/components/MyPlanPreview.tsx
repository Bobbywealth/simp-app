import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getMyExperiences, type Experience } from '../api/experiences';
import { useAuth } from '../store/auth';
import { getRealtimeSocket } from '../lib/realtime';
import { actionablePlanPreviews, planActionLabel } from '../lib/my-plans';
import { formatExperienceDate } from '../lib/experiences';

export function MyPlanPreview() {
  const account = useAuth((s) => s.user?.id);
  const [data, setData] = useState<{hosted: Experience[]; joined: Experience[]; complete: boolean; loading: boolean}>({hosted:[], joined:[], complete:false,loading:true});
  const seq = useRef(0);
  const load = useCallback(async () => {
    const run = ++seq.current;
    const results = await Promise.allSettled([getMyExperiences('hosted'),getMyExperiences('joined')]);
    if (seq.current !== run || useAuth.getState().user?.id !== account) return;
    const [hosted, joined] = results.map((r) => r.status === 'fulfilled' && !r.value.safetyOnly ? r.value : null);
    setData({hosted: hosted?.experiences ?? [], joined: joined?.experiences ?? [], complete: hosted?.requestStatusesIncluded === true && joined?.requestStatusesIncluded === true, loading:false});
  }, [account]);
  useEffect(() => {
    setData({hosted:[],joined:[],complete:false,loading:true});
    void load();
    const socket = getRealtimeSocket();
    const events = ['connect','experience:request','experience:approved','experience:declined','experience:cancelled','experience:removed','experience:guest-left'];
    const refresh = () => void load();
    events.forEach((name) => socket.on(name, refresh));
    window.addEventListener('focus',refresh);
    return () => { seq.current++; events.forEach((name) => socket.off(name,refresh)); window.removeEventListener('focus',refresh); };
  },[load]);
  const cards = actionablePlanPreviews(data.hosted,data.joined).slice(0,3);
  return <section aria-label="Your plans" className="mb-7 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-sm font-semibold">Your plans</h2>
      <Link className="flex min-h-11 items-center text-sm text-gold-300" to="/experiences/mine">View all ›</Link>
    </div>
    {data.loading ? <p role="status" className="text-xs text-white/60">Checking your plans…</p> : <>
      {cards.map(({plan,role}) => <Link key={plan.id} to={`/experiences/${plan.id}`} className="block min-h-11 border-t border-white/10 py-3">
        <p className="text-sm font-medium">{plan.title}{plan.isDemo && <span className="ml-2 text-xs text-gold-300">(Sample)</span>}</p>
        <p className="text-xs text-white/60">{formatExperienceDate(plan.startsAt)} · {role === 'hosted' ? 'Hosting' : plan.myRequestStatus === 'APPROVED' ? 'Approved' : 'Requested'}</p>
        {planActionLabel(plan,role) && <p className="mt-1 text-xs font-semibold text-gold-300">{planActionLabel(plan,role)}</p>}
      </Link>)}
      {!cards.length && data.complete && <p className="text-xs text-white/60">No active plans or follow-up opportunities are listed. Browse a plan or host your own.</p>}
      {!data.complete && <p className="text-xs text-white/60">Some plan updates could not be confirmed. Open My Plans to check.</p>}
    </>}
  </section>;
}
