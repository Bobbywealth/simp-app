import { useRef, useState } from 'react';
import { pendingPlanDestination } from '../lib/plan-invitation';
import { useLocation, useNavigate } from 'react-router-dom';
import { me, resendVerification } from '../api/auth';
import { checkMemberEligibility } from '../api/memberEligibility';
import { memberGateEpoch } from '../store/memberGate';
import { useAuth } from '../store/auth';
import { Button } from '../components/Button';
import { SimpLogo } from '../components/SimpLogo';

export default function VerifyEmailPending() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, setUser, logout } = useAuth();
  const busy = useRef(false);
  const [action, setAction] = useState<'checking' | 'sending' | 'logout' | null>(null);
  const [message, setMessage] = useState(() => {
    const sent = location.state?.verificationEmailSent;
    return sent === false
      ? 'Your account was created, but email delivery could not be confirmed. Check your inbox and spam folder, or request another link below.'
      : sent === true
        ? 'Your verification email was accepted for delivery. Check your inbox and spam folder.'
        : 'Open the verification link in your inbox, or request another email below.';
  });
  const [error, setError] = useState<string | null>(null);

  async function check() {
    if (busy.current) return;
    busy.current = true;
    setAction('checking');
    setError(null);
    const epoch = memberGateEpoch();
    try {
      const current = await me();
      if (epoch !== memberGateEpoch()) return;
      setUser(current);
      if (current.emailVerified) {
        setMessage('Your email is verified. Checking the remaining account requirements.');
        // Only the current backend eligibility result may clear or replace a
        // previously recorded member gate; verification alone is not enough.
        await checkMemberEligibility();
        if (epoch !== memberGateEpoch()) return;
        navigate(current.profile && current.onboardingCompletedAt ? (pendingPlanDestination(current.id) ?? '/experiences') : '/profile-setup', { replace: true });
      } else {
        setMessage('Your email is not verified yet. Open the link in your inbox, then check again.');
      }
    } catch {
      if (epoch === memberGateEpoch()) setError('Could not check your account requirements. Please try again.');
    } finally {
      busy.current = false;
      setAction(null);
    }
  }

  async function resend() {
    if (busy.current) return;
    busy.current = true;
    setAction('sending');
    setError(null);
    let verified = false;
    try {
      const result = await resendVerification();
      verified = result.alreadyVerified;
      if (!verified) {
        setMessage(result.verificationEmailSent === true
          ? 'A new verification email was accepted for delivery. Check your inbox and spam folder.'
          : 'Email delivery could not be confirmed. Check your inbox before trying again.');
      }
    } catch (value) {
      setError((value as Error).message);
    } finally {
      busy.current = false;
      setAction(null);
    }
    if (verified) await check();
  }

  async function signOut() {
    if (busy.current) return;
    busy.current = true;
    setAction('logout');
    try {
      await logout();
      navigate('/login', { replace: true });
    } finally {
      busy.current = false;
      setAction(null);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-ink-950 px-6 text-center text-white">
      <div className="pointer-events-none absolute inset-0 bg-ink-radial" />
      <main className="relative z-10 w-full max-w-sm">
        <SimpLogo size={64} variant="emblem" />
        <p className="mt-5 text-[10px] font-semibold uppercase tracking-[0.24em] text-gold-300">Secure your account</p>
        <h1 className="display-heading mt-2 text-3xl font-light">Verify your email</h1>
        <p className="mt-4 text-sm text-white/60">Verify your account email: <span className="text-white">{user?.email}</span>.</p>
        <div className="mt-6 rounded-2xl border border-white/10 bg-white/[0.04] p-4 text-sm text-white/65" role="status">{message}</div>
        {error && <p className="mt-3 text-xs text-red-700" role="alert">{error}</p>}
        <div className="mt-7 space-y-3">
          <Button disabled={action !== null} loading={action === 'checking'} onClick={() => void check()}>I verified my email</Button>
          <button type="button" disabled={action !== null} onClick={() => void resend()} className="w-full min-h-11 text-xs uppercase tracking-[0.18em] text-gold-300 disabled:opacity-40">{action === 'sending' ? 'Sending…' : 'Resend email'}</button>
          <button type="button" disabled={action !== null} onClick={() => void signOut()} className="w-full min-h-11 text-xs text-white/70 disabled:opacity-40">Return to sign in</button>
        </div>
      </main>
    </div>
  );
}
