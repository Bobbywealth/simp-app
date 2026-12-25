import { useCallback, useEffect, useRef, useState } from 'react';
import { canonicalPlanPathFromUrl } from '../lib/plan-invitation';

const readNativeLaunch = async () => {
  const { App } = await import('@capacitor/app');
  return (await App.getLaunchUrl())?.url;
};

/** Resolve a native cold-start invite before normal initial routing, never over a newer route. */
export function useInitialPlanLaunch(
  nativeRootLaunch: boolean,
  locationKey: string,
  navigate: (path: string) => void,
  readLaunch: () => Promise<string | undefined> = readNativeLaunch,
) {
  const firstLocation = useRef(locationKey);
  const latestLocation = useRef(locationKey);
  latestLocation.current = locationKey;
  const settled = useRef(!nativeRootLaunch);
  const [pending, setPending] = useState(nativeRootLaunch);
  const finish = useCallback(() => {
    if (settled.current) return;
    settled.current = true;
    setPending(false);
  }, []);

  useEffect(() => {
    if (settled.current) return;
    if (!nativeRootLaunch || locationKey !== firstLocation.current) { finish(); return; }
    let cancelled = false;
    // A stuck native bridge must not strand the app on its startup screen.
    const timeout = window.setTimeout(finish, 1500);
    void readLaunch().then((url) => {
      if (cancelled || settled.current || latestLocation.current !== firstLocation.current) return;
      const invite = canonicalPlanPathFromUrl(url);
      finish();
      if (invite) navigate(invite);
    }).catch(() => { if (!cancelled) finish(); });
    return () => { cancelled = true; window.clearTimeout(timeout); };
  }, [nativeRootLaunch, locationKey, navigate, readLaunch, finish]);

  return { pending, finish };
}
