import { Component, lazy, Suspense, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from 'framer-motion';
import { useAuth } from './store/auth';
import { memberGateEpoch } from './store/memberGate';
import { ensurePushTokenRegistered, getDeviceContext, isNative } from './capacitor';
import { canonicalPlanPathFromUrl, invitedPlanPath } from './lib/plan-invitation';
import { registerPushToken } from './api/notifications';
import { AppShell } from './components/AppShell';
import { InstallPrompt } from './components/InstallPrompt';
import { LoadingScreen } from './components/LoadingScreen';
import { PageTransition } from './components/PageTransition';
import { PlansAlias } from './components/PlansAlias';
import { ProtectedRoute } from './components/ProtectedRoute';
import { PwaUpdatePrompt } from './components/PwaUpdatePrompt';
import { usePageViewTracker, useAppLifecycleTracker } from './lib/analytics-pageview';

const Landing = lazy(() => import('./pages/Landing'));
const Welcome = lazy(() => import('./pages/Welcome'));
const Onboarding = lazy(() => import('./pages/Onboarding'));
const Signup = lazy(() => import('./pages/Signup'));
const Login = lazy(() => import('./pages/Login'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const VerifyEmail = lazy(() => import('./pages/VerifyEmail'));
const VerifyEmailPending = lazy(() => import('./pages/VerifyEmailPending'));
const ProfileSetup = lazy(() => import('./pages/ProfileSetup'));
const Home = lazy(() => import('./pages/Home'));
const Live = lazy(() => import('./pages/Live'));
const ProfileView = lazy(() => import('./pages/ProfileView'));
const ProfileEdit = lazy(() => import('./pages/ProfileEdit'));
const Settings = lazy(() => import('./pages/Settings'));
const LiveStream = lazy(() => import('./pages/LiveStream'));
const Matches = lazy(() => import('./pages/Matches'));
const MatchDetail = lazy(() => import('./pages/MatchDetail'));
const Messages = lazy(() => import('./pages/Messages'));
const Conversation = lazy(() => import('./pages/Conversation'));
const Notifications = lazy(() => import('./pages/Notifications'));
const Licenses = lazy(() => import('./pages/Licenses'));
const Admin = lazy(() => import('./pages/Admin'));
const BlockedUsers = lazy(() => import('./pages/BlockedUsers'));
const MemberSafety = lazy(() => import('./pages/MemberSafety'));
const NotFound = lazy(() => import('./pages/NotFound'));
const Verification = lazy(() => import('./pages/Verification'));
const PlanChat = lazy(() => import('./pages/PlanChat'));
const Experiences = lazy(() => import('./pages/Experiences'));
const CreateExperience = lazy(() => import('./pages/CreateExperience'));
const MyExperiences = lazy(() => import('./pages/MyExperiences'));
const ExperienceDetail = lazy(() => import('./pages/ExperienceDetail'));

export default function App() {
  const { initialize, ready, user } = useAuth();
  const navigate = useNavigate();
  const initialPlanLinkHandled = useRef(false);
  const reduceMotion = useReducedMotion();
  // Auto-fire page_viewed + app_backgrounded/foregrounded for funnel analytics.
  // No-ops gracefully if the user is offline (apiFetch swallows errors).
  usePageViewTracker();
  useAppLifecycleTracker();
  const [online, setOnline] = useState(navigator.onLine);

  useEffect(() => {
    void initialize();
  }, [initialize]);

  // Auto-register the FCM token once the user is logged in and permission
  // was granted on a previous launch. No-op if permission was denied or
  // the FCM config files aren't in place yet. Wrapped in an async IIFE so
  // we can `await getDeviceContext()` without changing the effect's
  // callback shape (returns void cleanup).
  useEffect(() => {
    if (!ready || !user || useAuth.getState().loggingOut) return;
    const epoch = memberGateEpoch();
    let cancelled = false;
    const current = () => !cancelled && !useAuth.getState().loggingOut && useAuth.getState().user?.id === user.id && memberGateEpoch() === epoch;
    void (async () => {
      try {
        const device = await getDeviceContext();
        if (!current()) return;
        await ensurePushTokenRegistered({
          onToken: async (token) => {
            if (!current()) throw new Error('Account changed.');
            // Preserve provider conflicts for safe rotation; the next launch retries transient failures.
            await registerPushToken({ token, expectedUserId: user.id, ...device });
          },
          onRoute: (route) => {
            if (!current()) return;
            try {
              navigate(route);
            } catch {
              // Fallback to web history if React Router is mid-navigation.
            }
          },
        });
      } catch {
        // Push registration is best-effort.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, user, navigate]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const handler = (event: Event) => {
      const value = (event as CustomEvent<{ url?: string }>).detail?.url;
      if (!value) return;
      try {
        const parsed = new URL(value);
        let route = parsed.pathname;
        if (parsed.protocol === 'simp:') route = `/${parsed.host}${parsed.pathname}`;
        if (invitedPlanPath(route) && parsed.protocol !== 'simp:') {
          const invite = canonicalPlanPathFromUrl(value);
          if (invite) { initialPlanLinkHandled.current = true; navigate(invite); }
          return;
        }
        const allowed = ['/matches/', '/messages/', '/live/', '/experiences/', '/verify-email', '/reset-password'];
        if (allowed.some((prefix) => route.startsWith(prefix))) {
          navigate(`${route}${parsed.search}`);
        }
      } catch {
        // Ignore malformed external links.
      }
    };
    window.addEventListener('simp:deeplink', handler);
    // The OS may have launched the process before appUrlOpen had a listener.
    // Retrieve only the canonical plan invite, once, without accepting arbitrary links.
    if (isNative() && !initialPlanLinkHandled.current) {
      void import('@capacitor/app').then(({ App }) => App.getLaunchUrl()).then((launch) => {
        if (cancelled || initialPlanLinkHandled.current) return;
        initialPlanLinkHandled.current = true;
        const invite = canonicalPlanPathFromUrl(launch?.url);
        if (invite) navigate(invite);
      }).catch(() => { /* Web routing remains available. */ });
    }
    return () => { cancelled = true; window.removeEventListener('simp:deeplink', handler); };
  }, [navigate]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const route = event.data?.route;
      if (event.data?.type === 'simp:navigate' && typeof route === 'string' && route.startsWith('/') && !route.startsWith('//') && !route.includes('\\')) navigate(route);
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage);
  }, [navigate]);

  if (!ready) return <LoadingScreen />;

  return (
    <AppErrorBoundary>
      {/* Global prefers-reduced-motion compliance: every framer-motion
          animation in the entire app respects the system setting. The
          `useReducedMotion` import stays for places that need to branch
          on the value explicitly (e.g. "skip the staggered entrance"). */}
      <MotionConfig reducedMotion="user">
      <Suspense fallback={<LoadingScreen />}>
        <InstallPrompt />
        {!online && (
          <div className="fixed inset-x-0 top-0 z-[70] bg-amber-400 px-3 py-2 text-center text-xs font-semibold text-black" role="status">
            You’re offline. Browsing cached screens only.
          </div>
        )}
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key="app"
            initial={reduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: reduceMotion ? 0 : 0.18 }}
            className="contents"
          >
            <AppShell>
            <Routes>
              <Route path="/" element={user ? <Navigate to={user.onboardingCompletedAt ? '/experiences' : '/profile-setup'} replace /> : <Landing />} />
              <Route path="/landing" element={<Landing />} />
              <Route path="/welcome" element={<PageTransition routeKey="/welcome"><Welcome /></PageTransition>} />
              <Route path="/onboarding" element={<PageTransition routeKey="/onboarding"><Onboarding /></PageTransition>} />
              <Route path="/signup" element={<PageTransition routeKey="/signup"><Signup /></PageTransition>} />
              <Route path="/login" element={<PageTransition routeKey="/login"><Login /></PageTransition>} />
              <Route path="/forgot-password" element={<PageTransition routeKey="/forgot-password"><ForgotPassword /></PageTransition>} />
              <Route path="/reset-password" element={<PageTransition routeKey="/reset-password"><ResetPassword /></PageTransition>} />
              <Route path="/verify-email" element={<PageTransition routeKey="/verify-email"><VerifyEmail /></PageTransition>} />
              <Route path="/verify-email-pending" element={<ProtectedRoute recoveryAllowed><VerifyEmailPending /></ProtectedRoute>} />
              <Route path="/profile-setup" element={<ProtectedRoute recoveryAllowed><ProfileSetup /></ProtectedRoute>} />

              <Route path="/home" element={<ProtectedRoute requireOnboarding><Home /></ProtectedRoute>} />
              <Route path="/profile" element={<ProtectedRoute requireOnboarding><ProfileView /></ProtectedRoute>} />
              <Route path="/profile/edit" element={<ProtectedRoute recoveryAllowed><ProfileEdit /></ProtectedRoute>} />
              <Route path="/settings" element={<ProtectedRoute recoveryAllowed allowUnverified><Settings /></ProtectedRoute>} />
              <Route path="/verify" element={<ProtectedRoute requireOnboarding><Verification /></ProtectedRoute>} />
              <Route path="/discover" element={<ProtectedRoute requireOnboarding><PlansAlias /></ProtectedRoute>} />
              <Route path="/explore" element={<ProtectedRoute requireOnboarding><PlansAlias /></ProtectedRoute>} />
              <Route path="/live" element={<ProtectedRoute requireOnboarding><Live /></ProtectedRoute>} />
              <Route path="/live/:id" element={<ProtectedRoute requireOnboarding><LiveStream /></ProtectedRoute>} />
              <Route path="/matches" element={<ProtectedRoute requireOnboarding><Matches /></ProtectedRoute>} />
              <Route path="/matches/:id" element={<ProtectedRoute requireOnboarding><MatchDetail /></ProtectedRoute>} />
              <Route path="/messages" element={<ProtectedRoute requireOnboarding><Messages /></ProtectedRoute>} />
              <Route path="/messages/:id" element={<ProtectedRoute requireOnboarding><Conversation /></ProtectedRoute>} />
              <Route path="/notifications" element={<ProtectedRoute requireOnboarding><Notifications /></ProtectedRoute>} />
              <Route path="/experiences" element={<PageTransition routeKey="/experiences"><ProtectedRoute requireOnboarding><Experiences /></ProtectedRoute></PageTransition>} />
              <Route path="/experiences/new" element={<PageTransition routeKey="/experiences/new"><ProtectedRoute requireOnboarding><CreateExperience /></ProtectedRoute></PageTransition>} />
              <Route path="/experiences/mine" element={<PageTransition routeKey="/experiences/mine"><ProtectedRoute recoveryAllowed allowUnverified><MyExperiences /></ProtectedRoute></PageTransition>} />
              <Route path="/experiences/:id/chat" element={<PageTransition routeKey="/experiences/:id/chat"><ProtectedRoute requireOnboarding><PlanChat /></ProtectedRoute></PageTransition>} />
              <Route path="/experiences/:id" element={<PageTransition routeKey="/experiences/:id"><ProtectedRoute requireOnboarding><ExperienceDetail /></ProtectedRoute></PageTransition>} />
              <Route path="/licenses" element={<ProtectedRoute requireOnboarding><Licenses /></ProtectedRoute>} />
              <Route path="/admin/*" element={<ProtectedRoute recoveryAllowed allowedRoles={['ADMIN', 'SUPER_ADMIN']}><Admin /></ProtectedRoute>} />
              <Route path="/member-safety" element={<ProtectedRoute recoveryAllowed allowUnverified><MemberSafety /></ProtectedRoute>} />
              <Route path="/settings/blocked" element={<ProtectedRoute recoveryAllowed allowUnverified><BlockedUsers /></ProtectedRoute>} />
              <Route path="*" element={<ProtectedRoute><NotFound /></ProtectedRoute>} />
            </Routes>
            </AppShell>
            <PwaUpdatePrompt />
          </motion.div>
        </AnimatePresence>
      </Suspense>
      </MotionConfig>
    </AppErrorBoundary>
  );
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    window.dispatchEvent(
      new CustomEvent('simp:frontend-error', {
        detail: { message: error.message, componentStack: info.componentStack },
      }),
    );
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex min-h-screen items-center justify-center bg-ink-950 px-6 text-center text-white">
        <div className="max-w-sm">
          <h1 className="display-heading text-3xl font-light">SIMP needs a fresh start</h1>
          <p className="mt-3 text-sm text-white/60">Something unexpected happened. Your account and conversations are safe.</p>
          <button type="button" onClick={() => window.location.reload()} className="btn-gold mt-6 px-7 py-3 text-xs font-semibold uppercase tracking-[0.18em]">Reload app</button>
        </div>
      </div>
    );
  }
}
