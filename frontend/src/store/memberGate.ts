import { create } from 'zustand';

export type LegalStep = 'age' | 'tos' | 'privacy';
export type GateReason = 'email_verification_required' | 'adult_profile_required' | 'profile_required' | 'profile_incomplete' | 'photo_review_pending' | 'legal_compliance_required';
export type MemberGate = { reason: GateReason; missing: LegalStep[]; photoReviewPending: boolean };

const statusByReason: Record<GateReason, number> = {
  email_verification_required: 403,
  adult_profile_required: 403,
  profile_required: 409,
  profile_incomplete: 409,
  photo_review_pending: 409,
  legal_compliance_required: 451,
};

export function parseMemberGate(reason: unknown, status?: number, missing?: unknown): MemberGate | null {
  if (typeof reason !== 'string' || !Object.hasOwn(statusByReason, reason)) return null;
  if (status !== undefined && statusByReason[reason as GateReason] !== status) return null;
  const legal = Array.isArray(missing) ? [...new Set(missing.filter((v): v is LegalStep => v === 'age' || v === 'tos' || v === 'privacy'))] : [];
  return { reason: reason as GateReason, missing: legal, photoReviewPending: reason === 'photo_review_pending' || (Array.isArray(missing) && missing.includes('photo_review_pending')) };
}

// Claims are used solely to partition client-side state, never to authorize API access.
function scope(token: string | null): string | null {
  if (!token) return null;
  try {
    const part = token.split('.')[1];
    if (!part) return token;
    const p = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
    if (typeof p.sub === 'string' && typeof p.sid === 'string') return JSON.stringify([p.sub, p.sid]);
  } catch { /* legacy or malformed token: use exact token identity */ }
  return token;
}

export const useMemberGate = create<{ gate: MemberGate | null; scope: string | null; epoch: number; revision: number }>(() => ({ gate: null, scope: null, epoch: 0, revision: 0 }));

export function bindMemberGate(token: string | null) {
  const next = scope(token);
  const state = useMemberGate.getState();
  if (state.scope !== next) useMemberGate.setState({ scope: next, gate: null, epoch: state.epoch + 1, revision: state.revision + 1 });
}

export const memberGateEpoch = () => useMemberGate.getState().epoch;
export function recordMemberGate(gate: MemberGate, epoch = memberGateEpoch()) {
  const state = useMemberGate.getState();
  if (!state.scope || state.epoch !== epoch) return;
  // Duplicate responses must not remount the recovery form or reset consent.
  if (state.gate?.reason === gate.reason && state.gate.missing.join() === gate.missing.join() && state.gate.photoReviewPending === gate.photoReviewPending) return;
  useMemberGate.setState({ gate, revision: state.revision + 1 });
}
export function clearMemberGate(epoch: number, revision = useMemberGate.getState().revision) {
  const state = useMemberGate.getState();
  if (state.epoch === epoch && state.revision === revision) useMemberGate.setState({ gate: null, revision: state.revision + 1 });
}
