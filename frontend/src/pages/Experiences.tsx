import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  listExperiences,
  type Experience,
  type ExperienceCategory,
} from '../api/experiences';
import {
  EXPERIENCE_CATEGORY_LABELS,
  EXPERIENCE_CATEGORY_OPTIONS,
  formatExperienceDate,
  formatExperiencePrice,
} from '../lib/experiences';
import { ExperienceCover } from '../components/ExperienceCover';
import { MyPlanPreview } from '../components/MyPlanPreview';
import { PlanStarters } from '../components/PlanStarters';
import { starterLink } from '../lib/plan-starters';
import { SimpLogo } from '../components/SimpLogo';
import { useAuth } from '../store/auth';

const PAGE_SIZE = 12;

export default function Experiences() {
  const user = useAuth(state => state.user);
  return <ExperienceFeed key={user?.id ?? 'signed-out'} profileCity={user?.profile?.city ?? ''} />;
}

function ExperienceFeed({profileCity}: {profileCity: string}) {
  const navigate = useNavigate();
  const [experiences, setExperiences] = useState<Experience[]>([]);
  const [params] = useSearchParams();
  const initialCategory = params.get('category');
  const initialCity = (params.get('city') ?? profileCity).trim().slice(0,80);
  const [category, setCategory] = useState<ExperienceCategory | null>(() => EXPERIENCE_CATEGORY_OPTIONS.some((x) => x.value === initialCategory) ? initialCategory as ExperienceCategory : null);
  const [cityInput, setCityInput] = useState(initialCity);
  const [city, setCity] = useState(initialCity);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const load = useCallback(
    async (opts: {
      category: ExperienceCategory | null;
      city: string;
      cursor?: string | null;
      append?: boolean;
    }) => {
      const requestId = ++requestIdRef.current;
      const isAppend = !!opts.append;
      if (isAppend) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await listExperiences({
          category: opts.category ?? undefined,
          city: opts.city || undefined,
          cursor: opts.cursor ?? undefined,
          limit: PAGE_SIZE,
        });
        // Ignore stale responses from superseded requests.
        if (requestId !== requestIdRef.current) return;
        setExperiences((prev) => (isAppend ? [...prev, ...res.experiences] : res.experiences));
        setCursor(res.nextCursor);
        setHasMore(res.hasMore);
      } catch {
        if (requestId !== requestIdRef.current) return;
        setError('Could not load experiences. Try again.');
      } finally {
        // Always clear our own loading flag, even if superseded —
        // otherwise the spinner gets stuck when a fresh load overtakes an append.
        if (isAppend) setLoadingMore(false);
        else if (requestId === requestIdRef.current) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void load({ category, city });
  }, [category, city, load]);

  function selectCategory(next: ExperienceCategory | null) {
    setCategory(next);
  }

  function submitCity(e: React.FormEvent) {
    e.preventDefault();
    setCity(cityInput.trim().slice(0,80));
  }

  function loadMore() {
    void load({ category, city, cursor, append: true });
  }

  const showEmpty = !loading && !error && experiences.length === 0;

  return (
    <div className="relative min-h-screen bg-ink-950 text-white">
      <div className="pointer-events-none absolute inset-0 bg-ink-radial" />

      <header className="relative z-10 flex items-center justify-between px-6 pt-safe pt-6">
        <div className="flex items-center gap-2"><SimpLogo size={32} variant="emblem" /><span className="text-xs font-semibold tracking-widest text-gold-300">SIMP</span></div>
        <Link to="/notifications" className="flex min-h-11 items-center text-xs font-medium text-white/70">Notifications</Link>
      </header>

      <main className="relative z-10 mx-auto max-w-5xl px-6 pt-6 pb-28">
        <div className="mb-6">
          <p className="mb-2 text-xs font-semibold uppercase tracking-widest text-gold-300">Meet through experiences</p>
          <h1 className="display-heading text-4xl font-light">Make a plan.<br />Meet your people.</h1>
          <p className="mt-3 text-sm leading-relaxed text-white/70">Choose something you want to do, ask to join, or host your own. If you both want to meet again afterward, connect privately.</p>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <Link to="/experiences/new" className="btn-gold flex min-h-12 items-center justify-center text-center">+ Host a plan</Link>
            <Link to="/experiences/mine" className="btn-gold-outline flex min-h-12 items-center justify-center text-center">My Plans</Link>
          </div>
        </div>
        <MyPlanPreview />
        <div className="mb-4 flex items-center justify-between gap-3"><h2 className="display-heading text-2xl">Discover plans</h2><span className="text-xs text-white/60">Upcoming</span></div>
        <form onSubmit={submitCity} className="mb-4">
          <div className="relative">
            <input
              value={cityInput}
              maxLength={80}
              onChange={(e) => { setCityInput(e.target.value); if (!e.target.value.trim()) setCity(''); }}
              placeholder="Search by city…"
              aria-label="Search experiences by city"
              className="input-luxe w-full pr-12"
            />
            <button
              type="submit"
              aria-label="Search"
              className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-gold-400 text-ink-950 transition hover:bg-gold-300"
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M11 19a8 8 0 100-16 8 8 0 000 16z" />
              </svg>
            </button>
          </div>
        </form>
        <div className="mb-4 flex items-center justify-between gap-2">
          <p className="min-w-0 break-words text-xs text-white/70" role="status">{city ? 'Showing plans in ' + city : 'Showing plans in all cities'}</p>
          {city && <button type="button" className="min-h-11 shrink-0 text-xs font-semibold text-gold-300" onClick={() => { setCity(''); setCityInput(''); }}>Show all cities</button>}
        </div>

        <div className="mb-6 flex flex-wrap gap-2">
          <button
            aria-pressed={category === null}
            onClick={() => selectCategory(null)}
            className={`min-h-10 rounded-full border px-4 py-2 text-sm transition ${
              category === null
                ? 'border-gold-400 bg-gold-400/15 text-gold-100'
                : 'border-white/10 text-white/60 hover:border-white/20'
            }`}
          >
            All
          </button>
          {EXPERIENCE_CATEGORY_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              aria-pressed={category === opt.value}
              onClick={() => selectCategory(category === opt.value ? null : opt.value)}
              className={`min-h-10 rounded-full border px-4 py-2 text-sm transition ${
                category === opt.value
                  ? 'border-gold-400 bg-gold-400/15 text-gold-100'
                  : 'border-white/10 text-white/60 hover:border-white/20'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {loading && (
          <div className="experience-grid grid grid-cols-1 gap-4 sm:grid-cols-2">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="animate-pulse overflow-hidden rounded-2xl border border-white/10 bg-ink-900/60">
                <div className="aspect-[16/10] bg-ink-800" />
                <div className="space-y-2 p-4">
                  <div className="h-4 w-3/4 rounded bg-ink-800" />
                  <div className="h-3 w-1/2 rounded bg-ink-800" />
                </div>
              </div>
            ))}
          </div>
        )}

        {error && !loading && (
          <div className="mt-12 flex flex-col items-center gap-4 text-center">
            <p className="text-sm text-white/60">{error}</p>
            <button
              onClick={() => void load({ category, city })}
              className="btn-gold-outline px-6 py-2.5 text-xs uppercase tracking-[0.18em]"
            >
              Retry
            </button>
          </div>
        )}

        {showEmpty && (
          <div className="mt-12 flex flex-col items-center gap-4 text-center">
            <SimpLogo size={48} variant="emblem" />
            <h3 className="display-heading text-xl font-light">{city || category ? "No matching plans" : "No upcoming plans listed yet"}</h3>
            <p className="max-w-xs text-sm text-white/60">
              {city || category
                ? 'Try another city or category, or host your own.'
                : 'Start with coffee, dinner or an activity you already enjoy. Guests request to join, and you choose who comes.'}
            </p>
            <button
              onClick={() => navigate('/experiences/new')}
              className="btn-gold mt-2 px-7 py-3 text-xs font-semibold uppercase tracking-[0.18em]"
            >
              Host your own
            </button>
            <PlanStarters onChoose={(starter) => navigate(starterLink(starter.id, city))} />
          </div>
        )}

        {!loading && !error && experiences.length > 0 && (
          <>
            <div className="experience-grid grid grid-cols-1 gap-4 sm:grid-cols-2">
              {experiences.map((exp, i) => (
                <ExperienceCard key={exp.id} experience={exp} index={i} onOpen={() => navigate(`/experiences/${exp.id}`)} />
              ))}
            </div>
            {hasMore && (
              <div className="mt-8 flex justify-center">
                <button
                  onClick={loadMore}
                  disabled={loadingMore}
                  className="btn-gold-outline px-8 py-3 text-xs uppercase tracking-[0.18em] disabled:opacity-50"
                >
                  {loadingMore ? 'Loading…' : 'Load more'}
                </button>
              </div>
            )}
          </>
        )}
        <nav aria-label="More ways to connect" className="mt-8 flex flex-wrap gap-3 border-t border-white/10 pt-4">
          <Link className="flex min-h-11 items-center px-2 text-sm text-gold-300" to="/matches">Matches</Link>
          <Link className="flex min-h-11 items-center px-2 text-sm text-gold-300" to="/live">Live</Link>
          <Link className="flex min-h-11 items-center px-2 text-sm text-gold-300" to="/home">Account overview</Link>
          <Link className="flex min-h-11 items-center px-2 text-sm text-gold-300" to="/settings">Settings &amp; safety</Link>
        </nav>
      </main>
    </div>
  );
}

function ExperienceCard({
  experience,
  index,
  onOpen,
}: {
  experience: Experience;
  index: number;
  onOpen: () => void;
}) {
  const price = formatExperiencePrice(experience.priceCents, experience.currency);
  const spotsLeft = experience.capacity ? Math.max(0, experience.capacity - experience.approvedCount) : 0;

  return (
    <motion.button
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, delay: Math.min(index * 0.05, 0.3) }}
      onClick={onOpen}
      className="w-full overflow-hidden rounded-2xl border border-white/10 bg-ink-900/60 text-left transition hover:border-gold-400/40"
    >
      <div className="simp-dark relative aspect-[16/10] overflow-hidden">
        <ExperienceCover imageUrl={experience.imageUrl} category={experience.category} title={experience.title} className="absolute inset-0" />
        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
        <span className="absolute left-3 top-3 rounded-full border border-gold-300/40 bg-black/60 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-gold-200 backdrop-blur">
          {EXPERIENCE_CATEGORY_LABELS[experience.category]}
        </span>
        {price && (
          <span className="absolute right-3 top-3 rounded-full bg-gold-400 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.12em] text-ink-950">
            {price}
          </span>
        )}
      </div>
      <div className="p-4">
        <h3 className="line-clamp-1 text-base font-semibold text-white">{experience.title}{experience.isDemo && <span className="ml-2 text-xs text-gold-300">(Sample)</span>}</h3>
        <p className="mt-1 text-xs text-white/60">
          {experience.city} · {formatExperienceDate(experience.startsAt)}
        </p>
        <div className="mt-3 flex items-center justify-between">
          <div className="flex min-w-0 items-center gap-2">
            {experience.host.photoUrl ? (
              <img
                src={experience.host.photoUrl}
                alt={experience.host.displayName ?? 'Host'}
                className="h-6 w-6 rounded-full object-cover"
                onError={(e) => {
                  (e.target as HTMLImageElement).style.display = 'none';
                }}
              />
            ) : null}
            <span className={`flex h-6 w-6 items-center justify-center rounded-full bg-ink-700 text-[10px] text-white/60 ${experience.host.photoUrl ? '-ml-8' : ''}`}>
                {((experience.host.displayName ?? '').charAt(0) || '?').toUpperCase()}
              </span>
            <span className="truncate text-xs text-white/70">{experience.host.displayName}</span>
          </div>
          <span className={`shrink-0 text-[11px] font-semibold uppercase tracking-[0.12em] ${spotsLeft === 0 ? 'text-white/60' : 'text-gold-200'}`}>
            {experience.capacity ? `${experience.approvedCount}/${experience.capacity} spots` : `${experience.approvedCount} joined`}
          </span>
        </div>
      </div>
    </motion.button>
  );
}
