import { expect, it, vi } from 'vitest';
import type { lookup } from 'node:dns';
import { createWebPushLookup, isPublicPushAddress, validatedWebPushEndpoint } from '../src/utils/web-push-endpoint.js';

it.each([
  'https://fcm.googleapis.com/fcm/send/synthetic',
  'https://android.googleapis.com/gcm/send/synthetic',
  'https://updates.push.services.mozilla.com/wpush/v2/synthetic',
  'https://updates.push.services.mozilla.com/push/synthetic',
  'https://web.push.apple.com/synthetic',
])('permits exact trusted provider path %s', (url) => expect(validatedWebPushEndpoint(url)).toBe(url));

it.each([
  'http://fcm.googleapis.com/fcm/send/synthetic',
  'https://fcm.googleapis.com:8443/fcm/send/synthetic',
  'https://user:pass@fcm.googleapis.com/fcm/send/synthetic',
  'https://fcm.googleapis.com.example.invalid/fcm/send/synthetic',
  'https://fakefcm.googleapis.com/fcm/send/synthetic',
  'https://web.push.apple.com.example.invalid/synthetic',
  'https://localhost/synthetic',
  'https://127.0.0.1/synthetic',
  'https://[::1]/synthetic',
  'https://fcm.googleapis.com/redirect',
  'https://fcm.googleapis.com/fcm/send/a?url=https://localhost',
  'https://fcm.googleapis.com/fcm/send/a#fragment',
  'https://fcm.googleapis.com\\@example.invalid/fcm/send/a',
])('rejects arbitrary or ambiguous outbound URL %s', (url) => expect(validatedWebPushEndpoint(url)).toBeNull());

it.each(['127.0.0.1', '10.1.2.3', '100.64.0.1', '169.254.169.254', '192.168.0.1', '172.16.0.1', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', '2001:db8::1', '198.18.0.1'])(
  'rejects nonpublic DNS address %s', (address) => expect(isPublicPushAddress(address)).toBe(false),
);
it('rejects mixed DNS results, then passes only checked public IPs to HTTPS lookup callback', () => {
  const resolver = vi.fn() as any;
  const callback = vi.fn();
  const lookupFn = createWebPushLookup(resolver as typeof lookup);
  resolver.mockImplementationOnce((_h: unknown, _o: unknown, cb: any) => cb(null, [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]));
  lookupFn('fcm.googleapis.com', { all: true }, callback);
  expect(callback.mock.calls[0]?.[0]).toMatchObject({ code: 'EACCES' });
  resolver.mockImplementationOnce((_h: unknown, _o: unknown, cb: any) => cb(null, [{ address: '8.8.8.8', family: 4 }, { address: '2001:4860:4860::8888', family: 6 }]));
  lookupFn('fcm.googleapis.com', { family: 4 }, callback);
  expect(callback.mock.calls[1]).toEqual([null, '8.8.8.8', 4]);
  lookupFn('example.invalid', {}, callback);
  expect(resolver).toHaveBeenCalledTimes(2);
});
