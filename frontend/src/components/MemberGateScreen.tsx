import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../store/auth';
import { type MemberGate, type LegalStep, memberGateEpoch, clearMemberGate, useMemberGate } from '../store/memberGate';
import { checkMemberEligibility } from '../api/memberEligibility';
import { getLegalStatus } from '../api/legal';
import { ApiError } from '../api/client';
import { LegalGateModal } from './LegalGateModal';

const copy: Record<MemberGate['reason'], [string, string]> = {
  email_verification_required: ['Verify your email', 'Open your verification email before using member features. Your account is still signed in.'],
  adult_profile_required: ['Review your date of birth', 'SIMP is for adults only. Enter your accurate date of birth; if you are under 18, you cannot use member features.'],
  profile_required: ['Set up your profile', 'Complete your profile before using member features.'],
  profile_incomplete: ['Complete your profile', 'Add the remaining required profile details before using member features.'],
  photo_review_pending: ['Your photo is awaiting approval', 'Your submitted photo is being reviewed. You do not need to upload it again. Member features become available after approval and all other requirements are met.'],
  legal_compliance_required: ['Review current safety and privacy terms', 'Please review the current agreements before using member features.'],
};

export function legalMissing(status: Awaited<ReturnType<typeof getLegalStatus>>): LegalStep[] {
  const missing: LegalStep[] = [];
  if (status.ageConfirmed !== true) missing.push('age');
  if (status.tosAccepted !== true || !status.tosCurrentVersion || status.tosVersion !== status.tosCurrentVersion) missing.push('tos');
  if (status.privacyAccepted !== true || !status.privacyCurrentVersion || status.privacyVersion !== status.privacyCurrentVersion) missing.push('privacy');
  return missing;
}

export function MemberGateScreen({ gate }: { gate: MemberGate }) {
  const { user, logout, refresh } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [missing, setMissing] = useState<LegalStep[] | null>(null);
  const [title, description] = copy[gate.reason];

  async function recheck() {
    if (busy) return;
    setBusy(true);
    setError('');
    const epoch = memberGateEpoch();
    const revision = useMemberGate.getState().revision;
    try {
      // No previous mutation is automatically replayed.
      if (await checkMemberEligibility()) {
        await refresh();
      } else setError('There is still a required step. Review the instructions above.');
    } catch (e) {
      // Compatibility with the previous API, where only live broadcasts were gated.
      if (gate.reason === 'legal_compliance_required' && e instanceof ApiError && e.status === 404) {
        try {
          const status = await getLegalStatus();
          if (!legalMissing(status).length && epoch === memberGateEpoch()) clearMemberGate(epoch, revision);
          else setError('The current agreements have not been confirmed.');
        } catch { setError('Could not verify your current agreements. Try again.'); }
      } else setError('Could not verify your account. Reconnect and try again.');
    } finally { setBusy(false); }
  }

  async function openLegal() {
    setBusy(true);
    setError('');
    const epoch = memberGateEpoch();
    try {
      const steps = legalMissing(await getLegalStatus());
      if (epoch !== memberGateEpoch()) return;
      if (steps.length) setMissing(steps);
      else { setBusy(false); void recheck(); }
    } catch { setError('Could not load the current agreements. Try again.'); }
    finally { setBusy(false); }
  }

  return <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-5 bg-ink-950 px-6 py-12 text-white">
    <p className="text-xs font-semibold uppercase tracking-widest text-gold-300">Account requirements</p>
    <h1 className="display-heading text-3xl">{title}</h1>
    <p className="text-sm leading-relaxed text-white/70">{description}</p>
    <p className="text-sm text-white/70">Your saved progress stays with your account. Any previous action still needs to be submitted after you finish.</p>
    {gate.reason === 'profile_incomplete' && gate.photoReviewPending && <p className="text-sm text-gold-300">Your photo is also awaiting approval; you do not need to upload it again.</p>}
    {gate.reason === 'photo_review_pending' ? null : gate.reason === 'legal_compliance_required' ?
      <button type="button" disabled={busy} className="btn-gold min-h-11" onClick={() => void openLegal()}>Review agreements</button> :
      <Link className="btn-gold flex min-h-11 items-center justify-center" to={gate.reason === 'email_verification_required' ? '/verify-email-pending' : gate.reason !== 'adult_profile_required' && user?.onboardingCompletedAt ? '/profile/edit' : '/profile-setup'}>{gate.reason === 'email_verification_required' ? 'Open verification' : 'Review profile'}</Link>}
    <button type="button" className="btn-gold-outline min-h-11" disabled={busy} onClick={() => void recheck()}>{busy ? 'Checking…' : 'Check requirements again'}</button>
    {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    <nav aria-label="Safety and account" className="flex flex-col gap-3 border-t border-white/10 pt-5 text-sm text-gold-300">
      <Link className="min-h-11" to="/member-safety">Report or block someone</Link>
      <Link className="min-h-11" to="/settings">Account settings &amp; account deletion</Link>
      <Link className="min-h-11" to="/experiences/mine">Manage existing plans</Link>
      <button type="button" className="min-h-11 text-left" onClick={() => void logout().then(() => navigate('/login', { replace: true }))}>Log out</button>
    </nav>
    {missing && <LegalGateModal missing={missing} context="member" onClose={() => setMissing(null)} onComplete={() => { setMissing(null); void recheck(); }} />}
  </main>;
}
