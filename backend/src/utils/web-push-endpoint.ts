import { lookup } from 'node:dns';
import { Agent } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

// Only explicit, provider-controlled endpoints documented by Chrome/Mozilla
// and Apple/WebKit. An unrecognized browser push provider requires review,
// not a caller-controlled hostname or permissive suffix wildcard.
const allowed = new Map<string, (path: string) => boolean>([
  ['fcm.googleapis.com', (path) => path.startsWith('/fcm/send/') && path.length > '/fcm/send/'.length],
  ['android.googleapis.com', (path) => path.startsWith('/gcm/send/') && path.length > '/gcm/send/'.length],
  ['updates.push.services.mozilla.com', (path) => /^\/(?:wpush\/v[12]|push)\/.+/.test(path)],
  ['web.push.apple.com', (path) => path.length > 1],
]);

export function validatedWebPushEndpoint(raw: string): string | null {
  if (!raw || raw.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.search) return null;
    if (!allowed.get(url.hostname)?.(url.pathname)) return null;
    return url.href;
  } catch { return null; }
}

const nonPublicV4 = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) nonPublicV4.addSubnet(address, bits, 'ipv4');
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const nonPublicV6 = new BlockList();
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  nonPublicV6.addSubnet(address, bits, 'ipv6');
}
export function isPublicPushAddress(address: string): boolean {
  const family = isIP(address);
  return family === 4 ? !nonPublicV4.check(address, 'ipv4')
    : family === 6 && publicV6.check(address, 'ipv6') && !nonPublicV6.check(address, 'ipv6');
}

function blockedLookupError() {
  const error = new Error('Web push target not permitted.') as NodeJS.ErrnoException;
  error.code = 'EACCES';
  return error;
}

/** This callback supplies the checked addresses directly to HTTPS: no second
 * resolution, no DNS-rebinding interval, and TLS continues validating the
 * original trusted hostname. Reject mixed public/private DNS answers. */
export function createWebPushLookup(resolve: typeof lookup = lookup): LookupFunction {
  return (hostname, options, callback) => {
    if (!allowed.has(hostname)) { callback(blockedLookupError(), '', 0); return; }
    resolve(hostname, { all: true, verbatim: true }, (error, answers) => {
      if (error) { callback(error, '', 0); return; }
      if (!answers.length || answers.some((answer) => !isPublicPushAddress(answer.address))) {
        callback(blockedLookupError(), '', 0); return;
      }
      const family = options.family === 'IPv4' ? 4 : options.family === 'IPv6' ? 6 : options.family;
      const matching = family ? answers.filter((answer) => answer.family === family) : answers;
      if (!matching.length) { callback(blockedLookupError(), '', 0); return; }
      if (options.all) callback(null, matching);
      else callback(null, matching[0]!.address, matching[0]!.family);
    });
  };
}

export const webPushAgent = new Agent({ lookup: createWebPushLookup(), keepAlive: false });
