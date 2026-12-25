import { create } from 'zustand';
import type { UserResponse } from '../types';
import { getAccessToken, loadTokens, refreshAccessToken, setTokens } from '../api/client';
import { logout as apiLogout, me } from '../api/auth';
import { clearNativePushSession } from '../capacitor';
import { setSentryUser } from '../lib/sentry';

interface AuthState {
  user: UserResponse | null;
  loading: boolean;
  ready: boolean;
  initialized: boolean;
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

  setUser: (user) => {
    setSentryUser(user?.id ?? null);
    set({ user, ready: true });
  },

  initialize: async () => {
    if (get().initialized) return;
    set({ initialized: true, loading: true });
    try {
      await loadTokens();
      if (!getAccessToken() && !(await refreshAccessToken())) {
        set({ user: null, ready: true });
        return;
      }
      const user = await me();
      setSentryUser(user.id);
      set({ user, ready: true });
    } catch {
      await setTokens(null, null);
      setSentryUser(null);
      set({ user: null, ready: true });
    } finally {
      set({ loading: false });
    }
  },

  refresh: async () => {
    try {
      const user = await me();
      setSentryUser(user.id);
      set({ user });
    } catch {
      setSentryUser(null);
      set({ user: null });
    }
  },

  logout: async () => {
    // Invalidate registration callbacks synchronously before revoking the session.
    void clearNativePushSession();
    await apiLogout().catch(() => setTokens(null, null));
    setSentryUser(null);
    set({ user: null, ready: true });
  },
}));
