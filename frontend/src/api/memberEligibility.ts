import { apiFetch } from './client';
import { clearMemberGate, memberGateEpoch, parseMemberGate, recordMemberGate, useMemberGate } from '../store/memberGate';

export async function checkMemberEligibility(): Promise<boolean> {
  const epoch = memberGateEpoch();
  const revision = useMemberGate.getState().revision;
  const result = await apiFetch<{ eligible?: boolean; reason?: unknown; missing?: unknown }>('/users/me/member-eligibility');
  if (epoch !== memberGateEpoch()) throw new Error('Your account changed. Check again.');
  if (result.eligible === true) {
    clearMemberGate(epoch, revision);
    return useMemberGate.getState().gate === null;
  }
  const gate = result.eligible === false ? parseMemberGate(result.reason, undefined, result.missing) : null;
  if (!gate) throw new Error('Could not verify account eligibility. Try again.');
  recordMemberGate(gate, epoch);
  return false;
}
