import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { createExperience, getPublishCapabilities, type CreateExperienceInput, type ExperienceCategory, type PublishCapabilities } from '../api/experiences';
import { useAuth } from '../store/auth';
import { memberGateEpoch } from '../store/memberGate';
import { EXPERIENCE_CATEGORY_LABELS, EXPERIENCE_CATEGORY_OPTIONS, formatExperienceDate } from '../lib/experiences';
import { planStarter, type PlanStarter } from '../lib/plan-starters';
import { PlanStarters } from '../components/PlanStarters';
import { Button } from '../components/Button';
import { Input, Textarea } from '../components/Input';

const LEGACY_MIN_CAPACITY = 2;
const MAX_CAPACITY = 20;

function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function CreateExperience() {
  const user = useAuth(state => state.user);
  return <CreateExperienceForm key={user?.id ?? 'signed-out'} accountId={user?.id} profileCity={user?.profile?.city ?? ''} />;
}

function CreateExperienceForm({ accountId, profileCity }: {accountId?: string; profileCity:string}) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const initialStarter = planStarter(params.get('starter'));
  const [selectedStarter, setSelectedStarter] = useState<PlanStarter | undefined>(initialStarter);
  const [title, setTitle] = useState<string>(initialStarter?.title ?? '');
  const [category, setCategory] = useState<ExperienceCategory | null>(initialStarter?.category ?? null);
  const [city, setCity] = useState((params.get('city') ?? profileCity).trim().slice(0,60));
  const [startsAt, setStartsAt] = useState('');
  const [capacity, setCapacity] = useState(LEGACY_MIN_CAPACITY);
  const [capabilities, setCapabilities] = useState<PublishCapabilities | null>(null);
  const capacityTouched = useRef(false);
  const minCapacity = capabilities?.minGuestCapacity === 1 ? 1 : LEGACY_MIN_CAPACITY;
  const maxCapacity = capabilities ? Math.min(MAX_CAPACITY, capabilities.maxGuestCapacity) : MAX_CAPACITY;
  const [price, setPrice] = useState('');
  const [venue, setVenue] = useState('');
  const [logistics, setLogistics] = useState('');
  const [description, setDescription] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const submittingRef = useRef(false);
  const pendingPublish = useRef<{payload: CreateExperienceInput; replaySafe: boolean} | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const epoch = memberGateEpoch();
    void getPublishCapabilities().then(value => {
      if (!mounted.current || epoch !== memberGateEpoch() || useAuth.getState().user?.id !== accountId) return;
      if ((value.minGuestCapacity === 1 || value.minGuestCapacity === 2) && Number.isInteger(value.maxGuestCapacity) && value.maxGuestCapacity >= 2 && typeof value.requestId === 'boolean') {
        setCapabilities(value);
        if (!capacityTouched.current && value.minGuestCapacity === 1 && !pendingPublish.current) setCapacity(1);
      }
    }).catch(() => { /* older backend: safe 2+ guests, no retry claim */ });
    return () => { mounted.current = false; };
  }, [accountId]);

  const minDateTime = toLocalInputValue(new Date(Math.ceil((Date.now() + 30 * 60_000) / 60_000) * 60_000));
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  function chooseStarter(starter: PlanStarter) {
    // Keep hand-edited values; ideas must never overwrite a personalized plan.
    if (!title.trim() || title === selectedStarter?.title) setTitle(starter.title);
    if (!category || category === selectedStarter?.category) setCategory(starter.category);
    setSelectedStarter(starter);
  }

  function validate(): boolean {
    const next: Record<string, string> = {};
    if (title.trim().length < 3) next.title = 'Give it a title of at least 3 characters.';
    if (!category) next.category = 'Pick a category.';
    if (city.trim().length < 2) next.city = 'Where is this happening?';
    if (!startsAt) {
      next.startsAt = 'Pick a date and time.';
    } else {
      const when = new Date(startsAt).getTime();
      if (!Number.isFinite(when) || toLocalInputValue(new Date(when)) !== startsAt) {
        next.startsAt = 'That date does not look right.';
      } else if (when <= Date.now() + 30 * 60 * 1000) {
        next.startsAt = 'Pick a time at least 30 minutes in the future.';
      }
    }
    if (price.trim() && (!/^\d+(?:\.\d{1,2})?$/.test(price.trim()) || !Number.isFinite(Number(price)) || Math.round(Number(price)*100) > 2147483647)) {
      next.price = 'Enter an estimate with up to two decimal places, or leave it blank.';
    }
    if (description.length > 1000) next.description = 'Keep it under 1000 characters.';
    if (!Number.isInteger(capacity) || capacity < minCapacity || capacity > maxCapacity) next.capacity = 'Choose a supported guest count.';
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  function handleReview(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    if (validate()) {
      // New review means a new publication intent; the frozen request is reused only for exact retries.
      const replaySafe = capabilities?.requestId === true && typeof crypto.randomUUID === 'function';
      const payload: CreateExperienceInput = {
        ...(replaySafe ? { requestId: crypto.randomUUID() } : {}),
        title: title.trim(), description: description.trim() || undefined, category: category as ExperienceCategory,
        city: city.trim(), startsAt: new Date(startsAt).toISOString(),
        priceCents: price.trim() ? Math.round(Number(price) * 100) : undefined, capacity,
        venue: venue.trim() || undefined, logistics: logistics.trim() || undefined,
      };
      pendingPublish.current = {payload, replaySafe};
      setReviewing(true);
    }
  }

  async function handlePublish() {
    const pending = pendingPublish.current;
    if (submittingRef.current || !reviewing || !pending || (uncertain && !pending.replaySafe)) return;
    // Replays retain the exact payload even if the chosen time has since passed: the server
    // decides whether the original request committed. New attempts still require a future time.
    if (!uncertain && !validate()) { setReviewing(false); pendingPublish.current = null; return; }
    setSubmitError(null);
    submittingRef.current = true;
    setSubmitting(true);
    const epoch = memberGateEpoch();
    const stillCurrent = () => mounted.current && epoch === memberGateEpoch() && useAuth.getState().user?.id === accountId;
    try {
      const res = await createExperience(pending.payload);
      if (!stillCurrent()) return;
      if (typeof res.id !== 'string' || !res.id) throw new Error('Missing confirmation');
      navigate(`/experiences/${res.id}`, { replace: true });
    } catch (error) {
      if (!stillCurrent()) return;
      const status = (error as {status?:number}).status;
      if (!status || status >= 500) {
        setUncertain(true);
        setSubmitError(pending.replaySafe
          ? 'We could not confirm publication. Retry this exact plan safely, or check My Plans.'
          : 'We could not confirm whether this plan was published. Check My Plans before starting another one.');
      } else if (uncertain) {
        setSubmitError('The original publication is still unconfirmed. Check My Plans before starting another one.');
      } else {
        setSubmitError('This plan could not be published. Check your details and try again.');
      }
    } finally {
      submittingRef.current = false;
      if (stillCurrent()) setSubmitting(false);
    }
  }

  return (
    <div className="relative min-h-screen bg-ink-950 text-white">
      <div className="pointer-events-none absolute inset-0 bg-ink-radial" />

      <header className="relative z-10 flex items-center justify-between px-6 pt-safe pt-6">
        <button
          onClick={() => {
            if (window.history.length > 2) navigate(-1);
            else navigate('/experiences');
          }}
          className="text-xs font-medium uppercase tracking-[0.2em] text-white/60 hover:text-white"
        >
          ‹ Back
        </button>
        <h1 className="text-xs font-medium uppercase tracking-[0.3em] text-gold-300">
          Host
        </h1>
        <div className="w-12" />
      </header>

      <main className="simp-constrained-form relative z-10 mx-auto w-full max-w-md px-6 pt-6 pb-28">
        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
          <h2 className="display-heading text-2xl font-light">{reviewing ? 'Review your plan' : 'Make a plan worth meeting for'}</h2>
          <p className="mt-1 text-sm text-white/60">
            You set the plan. Guests request a spot. You approve who comes.
          </p>
        </motion.div>

        {reviewing ? (
          <section className="mt-6 space-y-4" aria-label="Review plan">
            <div className="rounded-2xl border border-gold-400/30 bg-white/[.025] p-5">
              <p className="text-xs uppercase tracking-widest text-gold-300">Public plan</p>
              <h3 className="display-heading mt-2 text-3xl">{title.trim()}</h3>
              <p className="mt-2 text-sm text-white/80">{category ? EXPERIENCE_CATEGORY_LABELS[category] : ''} · {city.trim()}</p>
              <p className="mt-1 text-sm text-white/80">{formatExperienceDate(new Date(startsAt).toISOString())}</p>
              <p className="mt-2 text-sm text-white/80">{capacity === 1 ? 'You + one guest' : 'You + ' + capacity + ' guests'} · {price.trim() ? '$' + Number(price).toFixed(2) + ' estimated per person' : 'Cost not specified'}</p>
              {description.trim() && <p className="mt-3 whitespace-pre-wrap text-sm text-white/70">{description.trim()}</p>}
            </div>
            <div className="rounded-2xl border border-white/10 p-4">
              <h3 className="text-sm font-semibold text-gold-200">Only approved guests</h3>
              <p className="mt-2 text-sm text-white/70">{venue.trim() || 'Meeting spot not added'}</p>
              {logistics.trim() && <p className="mt-2 whitespace-pre-wrap text-sm text-white/70">{logistics.trim()}</p>}
              <p className="mt-2 text-xs text-white/60">Keep private details out of the public description.</p>
            </div>
            {submitError && <p role="alert" className="rounded-xl border border-red-300/30 bg-red-300/10 p-4 text-sm text-white">{submitError}</p>}
            {uncertain ? <>
              {pendingPublish.current?.replaySafe && <Button type="button" loading={submitting} disabled={submitting} onClick={() => void handlePublish()} className="py-4">Retry this exact plan</Button>}
              <Link className="btn-gold-outline block py-4 text-center" to="/experiences/mine?tab=hosted">Check My Plans</Link>
            </> : <>
              <Button type="button" loading={submitting} disabled={submitting} onClick={() => void handlePublish()} className="py-4 text-xs font-bold uppercase tracking-[0.2em]">Publish plan</Button>
              <button type="button" disabled={submitting} className="btn-gold-outline w-full py-3" onClick={() => { setReviewing(false); setSubmitError(null); pendingPublish.current = null; }}>Edit details</button>
            </>}
          </section>
        ) : <form onSubmit={handleReview} className="mt-6 space-y-5" noValidate>
          <PlanStarters onChoose={chooseStarter} selected={selectedStarter?.id} />
          <Input
            label="Title"
            name="title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Rooftop dinner in Manhattan"
            maxLength={80}
            error={errors.title}
          />

          <div>
            <span className="label-luxe">Category</span>
            <div className="mt-2 flex flex-wrap gap-2">
              {EXPERIENCE_CATEGORY_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setCategory(opt.value)}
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
            {errors.category && (
              <p className="mt-2 text-xs text-red-700" role="alert">{errors.category}</p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Input
              label="City"
              name="city"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="New York"
              helperText="Use the city where you will meet."
              maxLength={60}
              error={errors.city}
            />
            <Input
              label="Date & time"
              name="startsAt"
              type="datetime-local"
              value={startsAt}
              min={minDateTime}
              onChange={(e) => setStartsAt(e.target.value)}
              error={errors.startsAt}
              helperText={'Time on your device: ' + timeZone + '. Adjust if the plan is elsewhere.'}
            />
          </div>

          <div>
            <span className="label-luxe">Guest spots (not including you)</span>
            <div className="mt-2 flex items-center gap-4">
              <button
                type="button"
                aria-label="Decrease capacity"
                onClick={() => { capacityTouched.current = true; setCapacity((c) => Math.max(minCapacity, c - 1)); }}
                disabled={capacity <= minCapacity}
                className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 text-xl text-white/70 transition hover:border-gold-300/50 hover:text-gold-200 disabled:opacity-30"
              >
                −
              </button>
              <span className="min-w-16 text-center text-2xl font-light text-white" aria-live="polite">
                {capacity}
              </span>
              <button
                type="button"
                aria-label="Increase capacity"
                onClick={() => { capacityTouched.current = true; setCapacity((c) => Math.min(maxCapacity, c + 1)); }}
                disabled={capacity >= maxCapacity}
                className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 text-xl text-white/70 transition hover:border-gold-300/50 hover:text-gold-200 disabled:opacity-30"
              >
                +
              </button>
              <span className="text-xs text-white/60">{capacity === 1 ? 'You + one guest' : 'You + ' + capacity + ' guests'}</span>
            </div>
            {errors.capacity && <p role="alert" className="mt-2 text-xs text-red-300">{errors.capacity}</p>}
          </div>

          <Input
            label="Price per person (optional)"
            name="price"
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="Leave blank if unknown"
            helperText="Estimated cost — everyone pays their own way. No payments through Simp."
            error={errors.price}
          />

          <Input
            label="Meeting spot (optional)"
            name="venue"
            value={venue}
            onChange={(e) => setVenue(e.target.value)}
            placeholder="e.g. Blue Bottle Coffee, 1 Ferry Building"
            maxLength={200}
            helperText="Choose a public meeting spot. Only approved guests can see this."
          />

          <Textarea
            label="Logistics (optional)"
            name="logistics"
            value={logistics}
            onChange={(e) => setLogistics(e.target.value)}
            placeholder="Parking, what to bring, how to find the group…"
            helperText="Only approved guests can see these details."
            maxLength={2000}
            rows={3}
          />

          <Textarea
            label="Public description (optional)"
            name="description"
            value={description}
            onChange={(e) => setDescription(e.target.value.slice(0, 1000))}
            placeholder="Set the scene. What's the vibe, the plan, the dress code?"
            helperText="Visible to eligible members. Keep exact meeting details and contact information private."
            rows={4}
            error={errors.description}
          />

          <p className="text-xs text-white/60">SIMP adds a themed cover based on your category. Custom image uploads are not available yet.</p>

          <Button type="submit" className="py-4 text-xs font-bold uppercase tracking-[0.2em]">
            Review plan
          </Button>
        </form>}
      </main>
    </div>
  );
}
