import type { Experience } from '../api/experiences';

export type PlanRole = 'hosted' | 'joined';

/** Never infer a request, approval or attendance from the public plan status. */
export function planActionLabel(plan: Experience, role: PlanRole): string | null {
  if (plan.isActive === false || plan.status === 'CANCELLED' || plan.status === 'DRAFT') return null;
  if (role === 'hosted' && typeof plan.pendingRequestCount === 'number' && plan.pendingRequestCount > 0) {
    return `${plan.pendingRequestCount} pending ${plan.pendingRequestCount === 1 ? 'request' : 'requests'}`;
  }
  if (role === 'joined' && plan.myRequestStatus === 'PENDING') return 'Awaiting host approval';
  if (plan.seeAgainOpen === true && (role === 'hosted' || plan.myRequestStatus === 'APPROVED')) return 'Private See Again available';
  if (role === 'joined' && plan.myRequestStatus === 'APPROVED') return 'Spot approved';
  return null;
}

export function actionablePlanPreviews(hosted: Experience[], joined: Experience[], now = Date.now()) {
  return [...hosted.map((plan) => ({plan, role:'hosted' as const})), ...joined.map((plan) => ({plan, role:'joined' as const}))]
    .filter(({plan, role}) => {
      if (plan.isActive === false || plan.status === 'CANCELLED' || plan.status === 'DRAFT') return false;
      const future = typeof plan.startsAt === 'string' && Date.parse(plan.startsAt) > now;
      return (plan.seeAgainOpen === true && (role === 'hosted' || plan.myRequestStatus === 'APPROVED')) ||
        (future && (role === 'hosted' || plan.myRequestStatus === 'PENDING' || plan.myRequestStatus === 'APPROVED'));
    })
    .sort((a,b) => {
      const rank = ({plan, role}: typeof a) => (role === 'hosted' && (plan.pendingRequestCount ?? 0) > 0) ? 0 : plan.seeAgainOpen ? 1 : plan.myRequestStatus === 'PENDING' ? 2 : 3;
      return rank(a)-rank(b) || Date.parse(a.plan.startsAt)-Date.parse(b.plan.startsAt);
    });
}
