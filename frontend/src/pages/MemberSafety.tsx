import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch } from '../api/client';
import { blockUser, reportUser, REPORT_REASONS, type ReportReason } from '../api/moderation';
import { useAuth } from '../store/auth';

type SafetyContact = { userId: string; displayName: string; matchId: string; isActive: boolean };
export default function MemberSafety() {
  const id = useAuth((s) => s.user?.id);
  const [contacts, setContacts] = useState<SafetyContact[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState('');
  const [reason, setReason] = useState<ReportReason>(REPORT_REASONS[0]);
  useEffect(() => {
    let active = true;
    setContacts([]); setSelected(''); setError(''); setMessage(''); setLoading(true);
    apiFetch<{ contacts: SafetyContact[] }>('/users/me/safety-contacts')
      .then((v) => { if (active) { if (!Array.isArray(v.contacts)) throw new Error(); setContacts(v.contacts); } })
      .catch(() => { if (active) setError('Could not load your safety contacts. Try again when connected.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [id]);
  async function takeAction(action: 'block' | 'report') {
    if (busy || !contacts.some((c) => c.userId === selected) || !id) return;
    if (action === 'block' && !window.confirm('Block this person?')) return;
    setBusy(true); setError(''); setMessage('');
    try {
      if (action === 'block') { const result = await blockUser(selected); if (!result.ok) throw new Error(); }
      else { const result = await reportUser(selected, reason); if (!result.reportId) throw new Error(); }
      if (useAuth.getState().user?.id === id) setMessage(action === 'block' ? 'Person blocked.' : 'Report received.');
    } catch { if (useAuth.getState().user?.id === id) setError('Action could not be confirmed. Check your connection and try again.'); }
    finally { setBusy(false); }
  }
  return <main className="mx-auto min-h-screen max-w-md space-y-5 bg-ink-950 px-6 py-12 text-white">
    <Link to="/settings" className="text-gold-300">Account settings</Link>
    <h1 className="display-heading text-3xl">Safety contacts</h1>
    <p className="text-sm text-white/70">You can report or block existing matches while your member access is restricted. This list does not open their profiles or messages.</p>
    {loading ? <p role="status">Loading contacts…</p> : !contacts.length && !error ? <p>No existing contacts found.</p> : null}
    {contacts.length > 0 && <>
      <label className="block">Contact<select className="input-luxe mt-2 w-full" disabled={busy} value={selected} onChange={(e) => setSelected(e.target.value)}><option value="">Choose a person</option>{contacts.map((c) => <option key={c.matchId} value={c.userId}>{c.displayName}</option>)}</select></label>
      <label className="block">Report reason<select className="input-luxe mt-2 w-full" disabled={busy} value={reason} onChange={(e) => setReason(e.target.value as ReportReason)}>{REPORT_REASONS.map((r) => <option key={r}>{r}</option>)}</select></label>
      <button className="btn-gold-outline min-h-11 w-full" disabled={busy || !selected} onClick={() => void takeAction('report')}>Submit report</button>
      <button className="btn-gold-outline min-h-11 w-full" disabled={busy || !selected} onClick={() => void takeAction('block')}>Block person</button>
    </>}
    {error && <p role="alert" className="text-red-300">{error}</p>}
    {message && <p role="status">{message}</p>}
    <Link to="/settings/blocked" className="block min-h-11 text-gold-300">View blocked people</Link>
    <Link to="/home" className="block min-h-11 text-gold-300">Return to account requirements</Link>
  </main>;
}
