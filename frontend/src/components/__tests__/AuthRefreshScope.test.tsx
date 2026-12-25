import { describe, expect, it, vi, afterEach } from 'vitest';
import { waitFor } from '@testing-library/react';
import { useAuth } from '../../store/auth';
import { setTokens } from '../../api/client';
vi.mock('../../capacitor', () => ({
  isNative: () => false, getDeviceContext: vi.fn().mockResolvedValue({}), hydrateRefreshTokenNative: vi.fn(), persistRefreshTokenNative: vi.fn(),
}));
vi.mock('../../lib/sentry', () => ({ setSentryUser: vi.fn() }));
const key = (sub: string) => `a.${btoa(JSON.stringify({sub,sid:sub}))}.b`;
const user = (id: string) => ({id,email:'test@example.invalid',emailVerified:true,role:'USER'}) as NonNullable<ReturnType<typeof useAuth.getState>['user']>;
afterEach(async () => { await setTokens(null); vi.unstubAllGlobals(); });
describe('auth refresh session boundary', () => {
  it('ignores a stale me response after account replacement', async () => {
    await setTokens(key('old'));
    useAuth.setState({user:user('old')});
    let resolve!: (res: Response) => void;
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Promise<Response>((r) => { resolve = r; })));
    const pending = useAuth.getState().refresh();
    await waitFor(() => expect(resolve).toBeTypeOf('function'));
    await setTokens(key('new'));
    useAuth.setState({user:user('new')});
    resolve(new Response(JSON.stringify(user('old')), {status:200}));
    await pending;
    expect(useAuth.getState().user?.id).toBe('new');
  });
});
