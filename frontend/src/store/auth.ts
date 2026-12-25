import { create } from 'zustand';
import { bindPlanInvitation, clearPlanInvitation } from '../lib/plan-invitation';
import type { UserResponse } from '../types';
import { ApiError, getAccessToken, loadTokens, refreshAccessToken, setTokens } from '../api/client';
import { logout as apiLogout, me } from '../api/auth';
import { memberGateEpoch } from './memberGate';
import { clearWebPushSession } from '../api/notifications';
import { clearNativePushSession } from '../capacitor';
import { setSentryUser } from '../lib/sentry';

interface AuthState {
  user: UserResponse | null;
  loading: boolean;
  ready: boolean;
  initialized: boolean;
  loggingOut: boolean;
  setUser: (user: UserResponse | null) => void;
  initialize: () => Promise<void>;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

export const useAuth = create<AuthState>((set, get) => ({
  user: null,
  loading: false,
  ready: false,
  initialized: false,
  loggingOut: false,

  setUser: (user) => {
    const previous = get().user;
    if (previous && previous.id !== user?.id) clearPlanInvitation();
    else bindPlanInvitation(user?.id ?? null);
    if (previous && previous.id !== user?.id) { void clearNativePushSession(); void clearWebPushSession(); }
    setSentryUser(user?.id ?? null);
    set({ user, ready: true });
  },

  initialize: async () => {
    if (get().initialized) return;
    set({ initialized: true, loading: true });
    try {
      await loadTokens();
      if (!getAccessToken() && !(await refreshAccessToken())) {
        void clearNativePushSession();
        void clearWebPushSession();
        bindPlanInvitation(null);
        set({ user: null, ready: true });
        return;
      }
      const user = await me();
      bindPlanInvitation(user.id);
      setSentryUser(user.id);
      set({ user, ready: true });
    } catch {
      bindPlanInvitation(null);
      await setTokens(null, null);
      setSentryUser(null);
      set({ user: null, ready: true });
    } finally {
      set({ loading: false });
    }
  },

  refresh: async () => {
    const epoch = memberGateEpoch();
    try {
      const user = await me();
      if (epoch !== memberGateEpoch()) return;
      if (get().user && get().user?.id !== user.id) clearPlanInvitation();
      else bindPlanInvitation(user.id);
      setSentryUser(user.id);
      set({ user });
    } catch (error) {
      if (epoch !== memberGateEpoch()) return;
      if (error instanceof ApiError && error.status === 401) {
        clearPlanInvitation();
        void clearNativePushSession();
        void clearWebPushSession();
        setSentryUser(null);
        set({ user: null });
      }
    }
  },

  logout: async () => {
    if (get().loggingOut) return;
    set({ loggingOut: true });
    clearPlanInvitation();
    // Invalidate registration callbacks synchronously before revoking the session.
    void clearNativePushSession();
    void clearWebPushSession();
    try {
      await apiLogout().catch(() => setTokens(null, null));
    } finally {
      setSentryUser(null);
      set({ user: null, ready: true, loggingOut: false });
    }
  },
}));
