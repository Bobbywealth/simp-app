import { Fragment, useLayoutEffect, useRef, type ReactNode } from 'react';
import { invitedPlanPath, rememberPlanInvitation, clearPlanInvitation } from '../lib/plan-invitation';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../store/auth';
import type { UserResponse } from '../types';
import { useMemberGate } from '../store/memberGate';
import { MemberGateScreen } from './MemberGateScreen';
import { SkeletonScreen } from './Skeleton';

type ProtectedRouteProps = {
  children: ReactNode;
  requireOnboarding?: boolean;
  recoveryAllowed?: boolean;
  allowUnverified?: boolean;
  allowedRoles?: UserResponse['role'][];
  requireRole?: UserResponse['role'];
};

export function ProtectedRoute({
  children,
  requireOnboarding = false,
  recoveryAllowed = false,
  allowUnverified = false,
  allowedRoles,
  requireRole,
}: ProtectedRouteProps) {
  const { user, ready, loggingOut } = useAuth();
  const location = useLocation();
  const gate = useMemberGate((state) => state.gate);

  const invitePath = invitedPlanPath(location.pathname);
  const accountId = user?.id ?? null;
  const last = useRef<{ path: string | null; accountId: string | null }>({ path: null, accountId: null });
  const waiting = !user || (!recoveryAllowed && Boolean(gate)) || (!allowUnverified && !user.emailVerified) || (requireOnboarding && !user.onboardingCompletedAt);
  useLayoutEffect(() => {
    if (!ready) return;
    const prior = last.current;
    last.current = { path: invitePath, accountId };
    if (!invitePath) return;
    // Logout/session replacement can render this same protected screen just before
    // navigation. Never turn the prior account's route into a new anonymous invite.
    if (loggingOut || (prior.path === invitePath && prior.accountId && prior.accountId !== accountId)) {
      clearPlanInvitation();
      return;
    }
    if (waiting) rememberPlanInvitation(invitePath, accountId);
    // Only a real authorized plan response consumes the intent. A stale local
    // gate can look clear until the first authenticated request is rejected.
  }, [ready, invitePath, waiting, accountId, loggingOut]);

  if (!ready) return <SkeletonScreen label="Loading" />;
  if (!user) return <Navigate to="/login" replace state={{ from: invitePath ? "/experiences" : location.pathname + location.search + location.hash }} />;
  if (!recoveryAllowed && gate) return <MemberGateScreen key={gate.reason} gate={gate} />;
  if (!allowUnverified && !user.emailVerified && location.pathname !== '/verify-email-pending') {
    return <Navigate to="/verify-email-pending" replace />;
  }
  if (requireOnboarding && !user.onboardingCompletedAt) {
    return <Navigate to="/profile-setup" replace />;
  }
  if (allowedRoles?.length && !allowedRoles.includes(user.role)) {
    return <Navigate to="/home" replace />;
  }
  if (requireRole && user.role !== requireRole) {
    return <Navigate to="/home" replace />;
  }
  return <Fragment key={user.id}>{children}</Fragment>;
}
