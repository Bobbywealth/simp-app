import { Capacitor } from '@capacitor/core';

export const isNative = () => Capacitor.isNativePlatform();
export const platform = (): 'ios' | 'android' | 'web' =>
  Capacitor.getPlatform() as 'ios' | 'android' | 'web';

let initialized = false;
let secureStorageReady = false;

async function prepareSecureStorage() {
  if (!isNative() || secureStorageReady) return;
  const { SecureStorage, KeychainAccess } = await import('@aparajita/capacitor-secure-storage');
  await SecureStorage.setKeyPrefix('simp_');
  if (platform() === 'ios') {
    await SecureStorage.setDefaultKeychainAccess(KeychainAccess.whenUnlockedThisDeviceOnly);
  }
  secureStorageReady = true;
}

export async function initNative(): Promise<void> {
  if (!isNative() || initialized) return;
  initialized = true;

  try {
    const { StatusBar, Style } = await import('@capacitor/status-bar');
    await StatusBar.setStyle({ style: Style.Light });
    await StatusBar.setBackgroundColor({ color: '#f6f7f9' });
  } catch {
    // Optional native chrome must never block app launch.
  }

  try {
    const { SplashScreen } = await import('@capacitor/splash-screen');
    await SplashScreen.hide();
  } catch {
    // Splash may already be hidden by the native shell.
  }

  try {
    const { Keyboard, KeyboardResize, KeyboardStyle } = await import('@capacitor/keyboard');
    await Keyboard.setResizeMode({ mode: KeyboardResize.Body });
    await Keyboard.setStyle({ style: KeyboardStyle.Light });
  } catch {
    // Keyboard customization is best effort.
  }

  try {
    await prepareSecureStorage();
  } catch {
    // Auth initialization will surface a secure-storage error if it is needed.
  }

  try {
    const { App } = await import('@capacitor/app');
    await App.addListener('appUrlOpen', ({ url }) => {
      window.dispatchEvent(new CustomEvent('simp:deeplink', { detail: { url } }));
    });
  } catch {
    // Deep links remain available through normal web routing.
  }
}

export async function persistRefreshTokenNative(refresh: string | null): Promise<void> {
  if (!isNative()) return;
  await prepareSecureStorage();
  const { SecureStorage } = await import('@aparajita/capacitor-secure-storage');
  if (refresh) await SecureStorage.setItem('refresh', refresh);
  else await SecureStorage.removeItem('refresh');
}

export async function hydrateRefreshTokenNative(): Promise<string | null> {
  if (!isNative()) return null;
  await prepareSecureStorage();
  const { SecureStorage } = await import('@aparajita/capacitor-secure-storage');
  return SecureStorage.getItem('refresh');
}

export async function clearTokensNative(): Promise<void> {
  await persistRefreshTokenNative(null);
}

// Backward-compatible wrappers for code written before secure refresh-only storage.
export async function persistTokensNative(_access: string, refresh: string) {
  await persistRefreshTokenNative(refresh);
}
export async function hydrateTokensFromNative() {
  return { access: null, refresh: await hydrateRefreshTokenNative() };
}

export async function getDeviceContext(): Promise<{
  deviceId?: string;
  deviceName?: string;
  platform: 'IOS' | 'ANDROID' | 'WEB';
}> {
  if (!isNative()) return { platform: 'WEB' };
  try {
    const { Device } = await import('@capacitor/device');
    const [id, info] = await Promise.all([Device.getId(), Device.getInfo()]);
    return {
      deviceId: id.identifier,
      deviceName: [info.manufacturer, info.model].filter(Boolean).join(' ').slice(0, 120),
      platform: platform() === 'ios' ? 'IOS' : 'ANDROID',
    };
  } catch {
    return { platform: platform() === 'ios' ? 'IOS' : 'ANDROID' };
  }
}

type NativePushCallbacks = {
  onToken: (token: string) => void | Promise<void>;
  onRoute: (route: string) => void;
};

let pushEpoch = 0;
let pushOperation: Promise<unknown> = Promise.resolve();
function serializePush<T>(operation: () => Promise<T>): Promise<T> {
  const next = pushOperation.then(operation, operation);
  pushOperation = next.catch(() => undefined);
  return next;
}

/** Invalidate callbacks synchronously, then clear provider registration after
 * any in-flight getToken call finishes. Logout never waits on the provider. */
export function clearNativePushSession(): Promise<void> {
  pushEpoch++;
  if (!isNative()) return Promise.resolve();
  return serializePush(async () => {
    try {
      const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
      await FirebaseMessaging.removeAllListeners().catch(() => undefined);
      await FirebaseMessaging.removeAllDeliveredNotifications().catch(() => undefined);
      await FirebaseMessaging.deleteToken().catch(() => undefined);
    } catch { /* backend session revocation still proceeds */ }
  });
}

type PushRegistrationResult = 'granted' | 'denied' | 'not-granted' | 'unsupported';
async function configureNativePush(callbacks: NativePushCallbacks, prompt: boolean): Promise<PushRegistrationResult> {
  if (!isNative()) return 'unsupported';
  const epoch = ++pushEpoch;
  const active = () => epoch === pushEpoch;
  return serializePush(async () => {
    if (!active()) return 'unsupported';
    try {
      const { FirebaseMessaging } = await import('@capacitor-firebase/messaging');
      let permission = await FirebaseMessaging.checkPermissions();
      if (!active()) return 'unsupported';
      if (prompt && permission.receive === 'prompt') permission = await FirebaseMessaging.requestPermissions();
      if (!active()) return 'unsupported';
      if (permission.receive !== 'granted') return prompt ? 'denied' : 'not-granted';
      const pending = new Map<string, Promise<void>>();
      const registerToken = (token: string) => {
        if (!active() || !token) return Promise.resolve();
        const existing = pending.get(token);
        if (existing) return existing;
        const promise = Promise.resolve().then(() => {
          if (!active()) throw new Error('Registration superseded.');
          return callbacks.onToken(token);
        }).catch((error) => {
          pending.delete(token);
          throw error;
        });
        pending.set(token, promise);
        return promise;
      };
      await FirebaseMessaging.removeAllListeners();
      if (!active()) return 'unsupported';
      await FirebaseMessaging.addListener('tokenReceived', ({ token }) => {
        if (active()) void registerToken(token).catch(() => undefined);
      });
      if (!active()) return 'unsupported';
      await FirebaseMessaging.addListener('notificationActionPerformed', ({ notification }) => {
        if (!active()) return;
        const route = ((notification.data ?? {}) as Record<string, unknown>).route;
        if (typeof route === 'string' && route.startsWith('/') && !route.startsWith('//') && !route.includes('\\')) callbacks.onRoute(route);
      });
      if (!active()) return 'unsupported';
      const { token } = await FirebaseMessaging.getToken();
      if (!active() || !token) return 'unsupported';
      try {
        await registerToken(token);
      } catch (error) {
        // Never reassign an existing token. A new account can rotate the
        // provider token once if its previous owner registration survives.
        if (!active() || (error as { code?: string }).code !== 'push_token_account_conflict') throw error;
        await FirebaseMessaging.deleteToken();
        if (!active()) return 'unsupported';
        const rotated = await FirebaseMessaging.getToken();
        if (!active() || !rotated.token || rotated.token === token) return 'unsupported';
        await registerToken(rotated.token);
      }
      return active() ? 'granted' : 'unsupported';
    } catch {
      return 'unsupported';
    }
  });
}

export async function requestNativePushPermission(callbacks: NativePushCallbacks): Promise<'granted' | 'denied' | 'unsupported'> {
  const result = await configureNativePush(callbacks, true);
  return result === 'not-granted' ? 'denied' : result;
}

export async function ensurePushTokenRegistered(callbacks: NativePushCallbacks): Promise<'already-registered' | 'registered' | 'not-granted' | 'unsupported'> {
  const result = await configureNativePush(callbacks, false);
  return result === 'granted' ? 'already-registered' : result === 'denied' ? 'not-granted' : result;
}

export async function requestApproximateLocation(): Promise<{ latitude: number; longitude: number }> {
  const { Geolocation } = await import('@capacitor/geolocation');
  let permission = await Geolocation.checkPermissions();
  if (permission.location === 'prompt' || permission.coarseLocation === 'prompt') {
    permission = await Geolocation.requestPermissions({ permissions: ['coarseLocation'] });
  }
  if (permission.location !== 'granted' && permission.coarseLocation !== 'granted') {
    throw new Error('Location permission is off. You can keep using your city instead.');
  }
  const position = await Geolocation.getCurrentPosition({
    enableHighAccuracy: false,
    timeout: 12_000,
    maximumAge: 15 * 60_000,
  });
  return {
    latitude: position.coords.latitude,
    longitude: position.coords.longitude,
  };
}
