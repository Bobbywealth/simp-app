import type { ExperienceCategory, ExperienceStatus } from '../api/experiences';

export const EXPERIENCE_CATEGORY_OPTIONS: ReadonlyArray<{
  value: ExperienceCategory;
  label: string;
}> = [
  { value: 'DINNER', label: 'Dinner' },
  { value: 'DRINKS', label: 'Drinks' },
  { value: 'EVENT', label: 'Event' },
  { value: 'CONCERT', label: 'Concert' },
  { value: 'TRAVEL', label: 'Travel' },
  { value: 'SHOPPING', label: 'Shopping' },
  { value: 'ADVENTURE', label: 'Adventure' },
  { value: 'VIP', label: 'VIP' },
  { value: 'OTHER', label: 'Other' },
];

export const EXPERIENCE_CATEGORY_LABELS: Record<ExperienceCategory, string> = {
  DINNER: 'Dinner',
  DRINKS: 'Drinks',
  EVENT: 'Event',
  CONCERT: 'Concert',
  TRAVEL: 'Travel',
  SHOPPING: 'Shopping',
  ADVENTURE: 'Adventure',
  VIP: 'VIP',
  OTHER: 'Other',
};

/** "Sat, Oct 24 · 7:30 PM EDT" — includes the viewer's timezone abbreviation. */
export function formatExperienceDate(iso: string | null): string {
  if (!iso) return 'Date not set';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Date unavailable';
  const date = d.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const time = d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
  return `${date} · ${time}`;
}

export function formatExperiencePrice(
  priceCents: number | null | undefined,
  currency = 'USD',
): string | null {
  if (priceCents == null) return null;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: priceCents % 100 === 0 ? 0 : 2,
    }).format(priceCents / 100);
  } catch {
    return `$${(priceCents / 100).toFixed(2)}`;
  }
}

const STATUS_STYLES: Record<ExperienceStatus, string> = {
  DRAFT: 'border-white/10 text-white/60 bg-white/[0.03]',
  OPEN: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  FULL: 'border-sky-300 bg-sky-50 text-sky-800',
  CANCELLED: 'border-red-300 bg-red-50 text-red-800',
  COMPLETED: 'border-slate-300 bg-slate-100 text-slate-700',
};

export function experienceStatusStyle(status: ExperienceStatus): string {
  return STATUS_STYLES[status];
}

export function experienceStatusLabel(status: ExperienceStatus): string {
  return status.charAt(0) + status.slice(1).toLowerCase();
}

/** Gradient fallback backgrounds per category for cards without images. */
const CATEGORY_GRADIENTS: Record<ExperienceCategory, string> = {
  DINNER: 'from-amber-200/80 via-ink-900 to-ink-950',
  DRINKS: 'from-fuchsia-200/80 via-ink-900 to-ink-950',
  EVENT: 'from-indigo-200/80 via-ink-900 to-ink-950',
  CONCERT: 'from-purple-200/80 via-ink-900 to-ink-950',
  TRAVEL: 'from-sky-200/80 via-ink-900 to-ink-950',
  SHOPPING: 'from-rose-200/80 via-ink-900 to-ink-950',
  ADVENTURE: 'from-emerald-200/80 via-ink-900 to-ink-950',
  VIP: 'from-yellow-200/80 via-ink-900 to-ink-950',
  OTHER: 'from-ink-700 via-ink-900 to-ink-950',
};

export function categoryGradient(category: ExperienceCategory): string {
  return CATEGORY_GRADIENTS[category];
}
