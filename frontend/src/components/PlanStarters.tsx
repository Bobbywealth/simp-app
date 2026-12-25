import { PLAN_STARTERS, type PlanStarter } from '../lib/plan-starters';

export function PlanStarters({ onChoose, selected }: { onChoose: (starter: PlanStarter) => void; selected?: string }) {
  return (
    <section className="w-full rounded-2xl border border-white/10 bg-white/[.025] p-4 text-left" aria-label="Plan starters">
      <h2 className="display-heading text-xl text-gold-100">Start with an idea</h2>
      <p className="mb-3 mt-1 text-xs text-white/60">Ideas only, not listed events. Pick one to fill an editable title and category.</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {PLAN_STARTERS.map(starter => (
          <button key={starter.id} type="button" aria-pressed={selected === starter.id}
            onClick={() => onChoose(starter)}
            className={'flex min-h-[60px] items-center gap-3 rounded-xl border px-3 py-3 text-left transition hover:border-gold-400/60 focus-visible:outline focus-visible:outline-gold-300 ' + (selected === starter.id ? 'border-gold-400 bg-gold-400/10' : 'border-white/10 bg-ink-900/50')}>
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gold-400/10 text-xl" aria-hidden="true">{starter.icon}</span>
            <span className="min-w-0"><span className="block text-sm font-semibold text-white">{starter.title}</span><span className="block text-[11px] text-white/60">{starter.subtitle}</span></span>
          </button>
        ))}
      </div>
    </section>
  );
}
