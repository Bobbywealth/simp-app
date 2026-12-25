const KEY = 'simp_pending_plan_invitation_v1';
const TTL_MS = 60 * 60 * 1000;
type Pending = { path: string; expiresAt: number; accountId: string | null };

export function invitedPlanPath(path: unknown): string | null {
  if (typeof path !== 'string') return null;
  const id = /^\/experiences\/([A-Za-z0-9_-]{1,128})$/.exec(path)?.[1];
  return id && id !== 'new' && id !== 'mine' && id !== 'publish-capabilities' ? '/experiences/' + encodeURIComponent(id) : null;
}

export function clearPlanInvitation() {
  try { sessionStorage.removeItem(KEY); } catch { /* Storage unavailable; no durable intent. */ }
}

function read(now = Date.now()): Pending | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Pending | null;
    if (!value) return null;
    if (!invitedPlanPath(value.path) || !Number.isFinite(value.expiresAt) || value.expiresAt <= now ||
        value.expiresAt > now + TTL_MS || (value.accountId !== null && typeof value.accountId !== 'string')) {
      clearPlanInvitation(); return null;
    }
    return value;
  } catch { clearPlanInvitation(); return null; }
}

function write(value: Pending) {
  try { sessionStorage.setItem(KEY, JSON.stringify(value)); } catch { /* Safe fallback is normal Plans navigation. */ }
}

export function rememberPlanInvitation(path: unknown, accountId: string | null) {
  const safe = invitedPlanPath(path);
  if (!safe) return;
  const old = read();
  if (old?.accountId && old.accountId !== accountId) { clearPlanInvitation(); return; }
  if (old?.path === safe) return;
  write({ path: safe, accountId, expiresAt: Date.now() + TTL_MS });
}

/** Only the first authenticated account may claim a signed-out intent. */
export function bindPlanInvitation(accountId: string | null) {
  const pending = read();
  if (!pending) return;
  if (pending.accountId && pending.accountId !== accountId) { clearPlanInvitation(); return; }
  if (accountId && !pending.accountId) write({ ...pending, accountId });
}

export function pendingPlanDestination(accountId: string | undefined): string | null {
  const pending = read();
  if (!pending || !accountId) return null;
  if (pending.accountId !== accountId) return null;
  return pending.path;
}

export function consumePlanInvitation(path: string, accountId: string) {
  if (pendingPlanDestination(accountId) === path) clearPlanInvitation();
}

export function planInvitationUrl(id: string): string | null {
  const path = invitedPlanPath('/experiences/' + id);
  return path ? 'https://mysimp.com' + path : null;
}

export const PLAN_INVITATION_TEXT = 'You are invited to view a plan on SIMP. Sign in and request a spot if interested. The host decides who can join.';

/** Only the canonical HTTPS invite is accepted from a native cold launch. */
export function canonicalPlanPathFromUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.origin !== 'https://mysimp.com' || url.username || url.password || url.search || url.hash) return null;
    const path = invitedPlanPath(url.pathname);
    return path && value === 'https://mysimp.com' + path ? path : null;
  } catch { return null; }
}
