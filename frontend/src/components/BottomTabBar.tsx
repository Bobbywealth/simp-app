import { NavLink, useLocation } from 'react-router-dom';

const TABS = [
  { to: '/experiences', label: 'Plans', path: 'M9 5h6v4H9V5Zm-4 6h14v9H5v-9Zm2 2v5h10v-5H7Z' },
  { to: '/experiences/mine', label: 'My Plans', path: 'M4 5h16v16H4ZM8 2v6M16 2v6M4 11h16' },
  { to: '/messages', label: 'Chats', path: 'M4 5.5h16v11H8l-4 3v-14Z' },
  { to: '/matches', label: 'Matches', path: 'M12 21 4 13a5 5 0 0 1 8-6 5 5 0 0 1 8 6Z' },
  { to: '/profile', label: 'Profile', path: 'M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8ZM5 21c.8-4 3.1-6 7-6s6.2 2 7 6H5Z' },
] as const;

const PRIMARY_PATHS = new Set(['/home', '/discover', '/explore', '/matches', '/messages', '/live', '/profile', '/experiences', '/experiences/mine']);

export function BottomTabBar({ messageCount = 0 }: { messageCount?: number }) {
  const location = useLocation();
  const visible = PRIMARY_PATHS.has(location.pathname);

  if (!visible) return null;

  return (
    <nav aria-label="Primary" className="simp-mobile-tabbar fixed inset-x-0 bottom-0 z-40 bg-ink-950/72 backdrop-blur-2xl">
      <div className="mx-auto h-px max-w-md bg-gradient-to-r from-transparent via-white/15 to-transparent" aria-hidden />
      <div className="mx-auto grid max-w-md grid-cols-5" style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 6px)' }}>
        {TABS.map((tab) => {
          const badge = tab.to === '/messages' ? messageCount : 0;
          return (
            <NavLink
              key={tab.to}
              to={tab.to}
              aria-label={`${tab.label}${badge ? `, ${badge} unread` : ''}`}
              end={tab.to === '/profile' || tab.to === '/experiences'}
              className={({ isActive }) =>
                `relative flex min-h-[62px] flex-col items-center justify-center gap-1 text-[9px] font-semibold uppercase tracking-[0.14em] transition duration-300 active:scale-95 ${isActive ? 'text-gold-200' : 'text-white/60 hover:text-white/80'}`
              }
            >
              {({ isActive }) => (
                <>
                  <span className="relative">
                    <svg viewBox="0 0 24 24" className="h-[22px] w-[22px]" fill={isActive ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round"><path d={tab.path} /></svg>
                    {badge > 0 && <span className="absolute -right-2.5 -top-2 flex min-h-4 min-w-4 items-center justify-center rounded-full bg-gold-300 px-1 text-[8px] font-bold text-ink-950">{badge > 99 ? '99+' : badge}</span>}
                  </span>
                  <span>{tab.label}</span>
                  {isActive && <span className="absolute bottom-1 h-px w-4 bg-gold-200" aria-hidden />}
                </>
              )}
            </NavLink>
          );
        })}
      </div>
    </nav>
  );
}
