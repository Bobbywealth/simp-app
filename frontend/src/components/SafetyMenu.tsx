import { useState } from 'react';
import { motion } from 'framer-motion';

interface SafetyMenuProps {
  onClose: () => void;
}

const EMERGENCY_NUMBERS = [
  { name: 'Emergency Services', number: '911' },
  { name: 'National DV Hotline', number: '1-800-799-7233' },
  { name: 'RAINN Sexual Assault', number: '1-800-656-4673' },
];

const SAFETY_TIPS = [
  { title: 'Meet in public', text: 'Always meet for the first time in a busy, public place. Never invite someone to your home or go to theirs on a first date.' },
  { title: 'Tell someone', text: 'Share your date plans — who, where, when — with a trusted friend. Tell them directly using your phone’s messaging or location-sharing app, and confirm they received it.' },
  { title: 'Stay sober and alert', text: 'Watch your drink being prepared and never leave it unattended. Keep your phone charged and with you.' },
  { title: 'Trust your instincts', text: 'If something feels off, leave. You never owe anyone your time. Block and report concerning behavior in the app.' },
  { title: 'Keep personal info private', text: "Don't share your home address, workplace details, or financial information until you've built real trust over time." },
  { title: 'Use your own transport', text: 'Arrange your own ride to and from the date so you can leave whenever you want.' },
];

export function SafetyMenu({ onClose }: SafetyMenuProps) {
  const [showTips, setShowTips] = useState(false);

  function callEmergency(number: string) {
    window.location.href = `tel:${number}`;
  }

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm"
      onClick={onClose}
    >
      <motion.div
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%' }}
        transition={{ type: 'spring', damping: 28, stiffness: 280 }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-t-3xl border-t border-gold-400/30 bg-ink-950 p-6 pb-safe"
      >
        <div className="mx-auto mb-4 h-1 w-12 rounded-full bg-white/20" />
        
        <div className="flex items-center justify-between">
          <h2 className="display-heading text-xl font-light">Safety Center</h2>
          <button
            onClick={onClose}
            className="rounded-full p-2 text-white/60 hover:text-white"
          >
            <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="mt-6 space-y-3">
          <div className="rounded-2xl border border-red-500/50 bg-red-500/10 p-4" role="note">
            <p className="font-semibold text-red-700">Share your plans with someone you trust</p>
            <p className="mt-1 text-sm text-white/80">SIMP does not send your location or notify trusted contacts. Use your phone’s Maps or messaging app directly to share where you are, and confirm the recipient received it.</p>
            <p className="mt-2 text-sm text-white/80">If you are in immediate danger, call your local emergency number. Do not wait for an in-app response.</p>
          </div>

          {/* Emergency Numbers */}
          <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-white/60">US Emergency and Support Numbers</p>
            <div className="space-y-2">
              {EMERGENCY_NUMBERS.map((num) => (
                <button
                  key={num.number}
                  onClick={() => callEmergency(num.number)}
                  className="flex w-full items-center justify-between py-2 text-left transition hover:text-red-700"
                >
                  <span className="text-sm text-white/80">{num.name}</span>
                  <span className="text-sm font-medium text-red-700">{num.number}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Safety Tips */}
          <button
            onClick={() => setShowTips((v) => !v)}
            className="flex w-full items-center gap-4 rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-left transition hover:bg-white/[0.06]"
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-gold-400/20">
              <svg viewBox="0 0 24 24" className="h-6 w-6 text-gold-400" fill="none" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
              </svg>
            </div>
            <div className="flex-1">
              <p className="font-semibold text-white">Safety Tips</p>
              <p className="text-sm text-white/60">Guidelines for meeting safely</p>
            </div>
            <svg viewBox="0 0 24 24" className={`h-5 w-5 text-white/60 transition-transform ${showTips ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>

          {/* Safety Tips panel */}
          {showTips && (
            <div className="mt-2 space-y-3 rounded-2xl border border-gold-400/20 bg-gold-400/[0.04] p-4">
              {SAFETY_TIPS.map((tip) => (
                <div key={tip.title}>
                  <p className="font-semibold text-gold-300 text-sm">{tip.title}</p>
                  <p className="mt-0.5 text-sm text-white/70">{tip.text}</p>
                </div>
              ))}
            </div>
          )}
        </div>

        <p className="mt-6 text-center text-xs text-white/60">
          Use the report and block tools for concerning activity. SIMP is not an emergency response service.
        </p>
      </motion.div>
    </motion.div>
  );
}
