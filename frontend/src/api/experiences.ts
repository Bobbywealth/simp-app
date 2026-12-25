import { apiFetch } from './client';

export type ExperienceCategory =
  | 'DINNER'
  | 'DRINKS'
  | 'EVENT'
  | 'CONCERT'
  | 'TRAVEL'
  | 'SHOPPING'
  | 'ADVENTURE'
  | 'VIP'
  | 'OTHER';

// Client defense-in-depth: never render arbitrary legacy cover URLs, even if an old cached API responds.
const safeCover = <T extends { imageUrl: string | null }>(row: T): T => ({
  ...row, imageUrl: row.imageUrl === 'https://mysimp.com/landing/rooftop-dinner.png' ? row.imageUrl : null,
});

export type ExperienceStatus = 'DRAFT' | 'OPEN' | 'FULL' | 'CANCELLED' | 'COMPLETED';

export type ExperienceRequestStatus = 'PENDING' | 'APPROVED' | 'DECLINED' | 'CANCELLED';

export interface ExperienceHost {
  id: string;
  displayName: string | null;
  photoUrl: string | null;
  age?: number | null;
}

export interface Experience {
  id: string;
  title: string;
  description: string | null;
  category: ExperienceCategory;
  city: string;
  startsAt: string;
  priceCents: number | null;
  currency: string;
  capacity: number | null;
  imageUrl: string | null;
  status: ExperienceStatus;
  host: ExperienceHost;
  approvedCount: number;
  venue: string | null;
  logistics: string | null;
  /** True for sample plans, which only test accounts can see. */
  isDemo?: boolean;
  myRequestStatus?: 'PENDING' | 'APPROVED';
  pendingRequestCount?: number;
  seeAgainOpen?: boolean;
  isActive?: boolean;
}

export interface MyExperienceRequest {
  id: string;
  status: ExperienceRequestStatus;
  note: string | null;
}

export interface PlanPerson {
  id: string;
  displayName: string | null;
  age: number | null;
  photoUrl: string | null;
  isHost: boolean;
  /** Set once host and guest are connected (profile unlocked, chat open). */
  matchId: string | null;
  conversationId: string | null;
  /** True only for a real mutual match (after both said "see again"). */
  matched: boolean;
}

export interface ExperiencePlan {
  people: PlanPerson[];
  seeAgain: { open: boolean; opensAt: string | null; closesAt: string | null; mine: string[] };
}

export interface ExperienceDetail extends Experience {
  isHost: boolean;
  myRequest: MyExperienceRequest | null;
  /** Only present for the host and approved guests. */
  plan: ExperiencePlan | null;
}

export interface ExperienceRequestItem {
  id: string;
  note: string | null;
  status: ExperienceRequestStatus;
  createdAt: string;
  requester: {
    id: string;
    displayName: string | null;
    photoUrl: string | null;
    age: number | null;
  };
}

export interface CreateExperienceInput {
  requestId?: string;
  title: string;
  description?: string;
  category: ExperienceCategory;
  city: string;
  startsAt: string;
  priceCents?: number;
  currency?: string;
  capacity: number;
  imageUrl?: string;
  venue?: string;
  logistics?: string;
}

export interface PublishCapabilities { minGuestCapacity: number; maxGuestCapacity: number; requestId: boolean }
export function getPublishCapabilities() {
  return apiFetch<PublishCapabilities>('/experiences/publish-capabilities');
}

export interface UpdateExperienceInput {
  title?: string;
  description?: string;
  startsAt?: string;
  capacity?: number;
  imageUrl?: string;
}

export interface ListExperiencesParams {
  city?: string;
  category?: ExperienceCategory;
  cursor?: string | null;
  limit?: number;
}

export function createExperience(input: CreateExperienceInput) {
  return apiFetch<{ id: string }>('/experiences', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function listExperiences(params: ListExperiencesParams = {}) {
  const search = new URLSearchParams();
  if (params.city) search.set('city', params.city);
  if (params.category) search.set('category', params.category);
  if (params.cursor) search.set('cursor', params.cursor);
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  const qs = search.toString();
  return apiFetch<{ experiences: Experience[]; nextCursor: string | null; hasMore: boolean }>(
    `/experiences${qs ? `?${qs}` : ''}`,
  ).then((r) => ({ ...r, experiences: r.experiences.map(safeCover) }));
}

export type SafetyExperience = Pick<Experience, 'id' | 'title' | 'category' | 'city' | 'startsAt' | 'status'> & { isActive: boolean };
export function getMyExperiences(role: 'hosted' | 'joined') {
  return apiFetch<{ experiences: Experience[]; safetyOnly?: false; requestStatusesIncluded?: boolean } | { experiences: SafetyExperience[]; safetyOnly: true }>(`/experiences/mine?role=${role}`).then((r) => r.safetyOnly ? r : { ...r, experiences: r.experiences.map(safeCover) });
}

export function getExperience(id: string) {
  return apiFetch<ExperienceDetail>(`/experiences/${id}`).then(safeCover);
}

export function updateExperience(id: string, patch: UpdateExperienceInput) {
  return apiFetch<Experience>(`/experiences/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function cancelExperience(id: string) {
  return apiFetch<Experience>(`/experiences/${id}/cancel`, {
    method: 'POST',
  });
}

export function requestToJoin(id: string, note?: string) {
  return apiFetch<{ request: { id: string; status: ExperienceRequestStatus; note: string | null; createdAt: string } }>(`/experiences/${id}/requests`, {
    method: 'POST',
    body: JSON.stringify(note ? { note } : {}),
  });
}

export function cancelMyRequest(id: string) {
  return apiFetch<{ id: string; status: ExperienceRequestStatus }>(`/experiences/${id}/requests/mine`, {
    method: 'DELETE',
  });
}

export function getExperienceRequests(id: string) {
  return apiFetch<{ requests: ExperienceRequestItem[] }>(`/experiences/${id}/requests`);
}

export function approveRequest(experienceId: string, requestId: string) {
  return apiFetch<{
    request: ExperienceRequestItem;
    approvedCount: number;
    experienceStatus: ExperienceStatus;
  }>(`/experiences/${experienceId}/requests/${requestId}/approve`, {
    method: 'POST',
  });
}

export function declineRequest(experienceId: string, requestId: string) {
  return apiFetch<{ request: ExperienceRequestItem }>(
    `/experiences/${experienceId}/requests/${requestId}/decline`,
    { method: 'POST' },
  );
}

export function removeGuest(experienceId: string, requestId: string) {
  return apiFetch<{ request: ExperienceRequestItem }>(
    `/experiences/${experienceId}/requests/${requestId}`,
    { method: 'DELETE' },
  );
}

export function setSeeAgain(experienceId: string, userId: string, again: boolean) {
  return apiFetch<{ again: boolean; matched: boolean; matchId?: string }>(
    `/experiences/${experienceId}/see-again`,
    { method: 'POST', body: JSON.stringify({ userId, again }) },
  );
}

export interface PlanChatMessage {
  id: string;
  senderId: string;
  senderName: string | null;
  senderPhotoUrl: string | null;
  body: string;
  createdAt: string;
  mine: boolean;
}

export function getPlanChat(experienceId: string, before?: string) {
  const qs = before ? `?before=${encodeURIComponent(before)}` : '';
  return apiFetch<{ messages: PlanChatMessage[]; nextCursor: string | null; hasMore: boolean }>(
    `/experiences/${experienceId}/chat${qs}`,
  );
}

export function sendPlanChat(experienceId: string, body: string) {
  return apiFetch<{ message: PlanChatMessage }>(`/experiences/${experienceId}/chat`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  });
}

export const PLAN_REPORT_CATEGORIES = [
  ['HARASSMENT', 'Harassment'], ['HATE_SPEECH', 'Hate speech'], ['SCAM', 'Scam'],
  ['INAPPROPRIATE_SEXUAL_CONTENT', 'Inappropriate content'], ['UNDERAGE_USER', 'Underage user'],
  ['THREAT_VIOLENCE', 'Threat or violence'], ['SPAM', 'Spam'], ['OTHER', 'Other'],
] as const;
export type PlanReportCategory = typeof PLAN_REPORT_CATEGORIES[number][0];
export function reportPlanMessage(experienceId: string, messageId: string, category: PlanReportCategory, details?: string) {
  return apiFetch<{ reportId: string }>(`/experiences/${encodeURIComponent(experienceId)}/chat/${encodeURIComponent(messageId)}/report`, {
    method: 'POST', body: JSON.stringify({ category, details }),
  });
}
