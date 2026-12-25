import { Fragment, type ReactNode } from 'react';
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
  const { user, ready } = useAuth();
  const location = useLocation();
  const gate = useMemberGate((state) => state.gate);

  if (!ready) return <SkeletonScreen label="Loading" />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search + location.hash }} />;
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
