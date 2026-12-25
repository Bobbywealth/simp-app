import type { ExperienceCategory } from '../api/experiences';

export const PLAN_STARTERS = [
  { id: 'coffee', title: 'Coffee and conversation', subtitle: 'A relaxed first meet', category: 'OTHER', icon: '☕' },
  { id: 'dinner', title: 'Dinner together', subtitle: 'Good food, good company', category: 'DINNER', icon: '🍽️' },
  { id: 'art', title: 'Museum or art gallery', subtitle: 'Explore something new', category: 'EVENT', icon: '🖼️' },
  { id: 'walk', title: 'A walk in the park', subtitle: 'Fresh air and easy conversation', category: 'ADVENTURE', icon: '🌿' },
  { id: 'music', title: 'Live music night', subtitle: 'Share a favorite sound', category: 'CONCERT', icon: '🎶' },
] as const satisfies ReadonlyArray<{ id: string; title: string; subtitle: string; category: ExperienceCategory; icon: string }>;

export type PlanStarter = (typeof PLAN_STARTERS)[number];

export function planStarter(id: string | null): PlanStarter | undefined {
  return PLAN_STARTERS.find((starter) => starter.id === id);
}

export function starterLink(id: PlanStarter['id'], city?: string) {
  const params = new URLSearchParams({ starter: id });
  if (city?.trim()) params.set('city', city.trim().slice(0, 60));
  return '/experiences/new?' + params.toString();
}
