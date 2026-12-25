import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ProtectedRoute } from '../ProtectedRoute';
import { useAuth } from '../../store/auth';
import { bindMemberGate, memberGateEpoch, parseMemberGate, recordMemberGate, useMemberGate } from '../../store/memberGate';
import { apiFetch, getAccessToken, refreshAccessToken, setTokens } from '../../api/client';

vi.mock('../../capacitor', () => ({
  isNative: () => false, getDeviceContext: vi.fn().mockResolvedValue({}), hydrateRefreshTokenNative: vi.fn(), persistRefreshTokenNative: vi.fn(),
}));
vi.mock('../../lib/sentry', () => ({ setSentryUser: vi.fn() }));
const user = { id: 'u1', email: 'demo@example.invalid', emailVerified: true, onboardingCompletedAt: '2026-01-01', role: 'USER' } as ReturnType<typeof useAuth.getState>['user'];
const token = (sub: string, sid: string) => `a.${btoa(JSON.stringify({ sub, sid }))}.b`;
const response = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('member gate at the protected route entrypoint', () => {
  beforeEach(async () => {
    await setTokens(token('u1', 's1'));
    useAuth.setState({ user, ready: true, refresh: vi.fn().mockResolvedValue(undefined) });
  });
  afterEach(async () => { cleanup(); await setTokens(null); vi.unstubAllGlobals(); });

  it('maps only exact authenticated gate codes and keeps the account signed in', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(403, { error: 'email_verification_required' })));
    render(<MemoryRouter><ProtectedRoute requireOnboarding><p>Private member feature</p></ProtectedRoute></MemoryRouter>);
    await act(async () => { await expect(apiFetch('/matches')).rejects.toMatchObject({status: 403}); });
    expect(screen.getByRole('heading', {name: 'Verify your email'})).toBeInTheDocument();
    expect(screen.queryByText('Private member feature')).toBeNull();
    expect(screen.getByRole('link', {name: 'Open verification'})).toHaveAttribute('href', '/verify-email-pending');
    expect(screen.getByRole('link', {name: 'Report or block someone'})).toHaveAttribute('href', '/member-safety');
    expect(useAuth.getState().user?.id).toBe('u1');
  });

  it('rechecks eligibility without replaying an original mutation', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(response(409, { error: 'profile_incomplete' })).mockResolvedValueOnce(response(200, { eligible: true }));
    vi.stubGlobal('fetch', fetchMock);
    render(<MemoryRouter><ProtectedRoute requireOnboarding><p>Private member feature</p></ProtectedRoute></MemoryRouter>);
    await act(async () => { await expect(apiFetch('/swipes', {method: 'POST'})).rejects.toMatchObject({status: 409}); });
    expect(screen.getByRole('heading', {name: 'Complete your profile'})).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', {name: 'Check requirements again'}));
    await waitFor(() => expect(screen.getByText('Private member feature')).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toMatch(/\/users\/me\/member-eligibility$/);
  });

  it('does not clear on server still gated or ordinary permission denial', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(403, { error: 'forbidden' })).mockResolvedValueOnce(response(451, { error: 'legal_compliance_required', missing: ['tos', 'unsafe'] })).mockResolvedValueOnce(response(200, {eligible: false, reason:'legal_compliance_required',missing:['tos']})));
    render(<MemoryRouter><ProtectedRoute requireOnboarding><p>Private member feature</p></ProtectedRoute></MemoryRouter>);
    await act(async () => { await expect(apiFetch('/matches')).rejects.toBeTruthy(); });
    expect(screen.getByText('Private member feature')).toBeInTheDocument();
    await act(async () => { await expect(apiFetch('/live/streams')).rejects.toBeTruthy(); });
    expect(useMemberGate.getState().gate?.missing).toEqual(['tos']);
    fireEvent.click(screen.getByRole('button', {name:'Check requirements again'}));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.queryByText('Private member feature')).toBeNull();
  });

  it('shows pending photo review without asking for another upload', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(409, {error:'photo_review_pending',details:{missing:['photo_review_pending']}})));
    render(<MemoryRouter><ProtectedRoute requireOnboarding><p>Private member feature</p></ProtectedRoute></MemoryRouter>);
    await act(async () => { await expect(apiFetch('/matches')).rejects.toBeTruthy(); });
    expect(screen.getByRole('heading', {name:'Your photo is awaiting approval'})).toBeInTheDocument();
    expect(screen.queryByRole('link', {name:'Review profile'})).toBeNull();
    expect(screen.getByRole('button', {name:'Check requirements again'})).toBeInTheDocument();
  });

  it('allows safety route even when email unverified and gated', () => {
    useAuth.setState({ user: {...user!, emailVerified: false} });
    recordMemberGate(parseMemberGate('email_verification_required', 403)!);
    render(<MemoryRouter><ProtectedRoute recoveryAllowed allowUnverified><p>Account safety controls</p></ProtectedRoute></MemoryRouter>);
    expect(screen.getByText('Account safety controls')).toBeInTheDocument();
  });

  it('allows verified moderation staff despite dating eligibility restrictions', () => {
    useAuth.setState({user:{...user!,role:'ADMIN'}});
    recordMemberGate(parseMemberGate('profile_required',409)!);
    render(<MemoryRouter><ProtectedRoute recoveryAllowed allowedRoles={['ADMIN','SUPER_ADMIN']}><p>Moderation console</p></ProtectedRoute></MemoryRouter>);
    expect(screen.getByText('Moderation console')).toBeInTheDocument();
  });

  it('does not overwrite replacement access token when old refresh fails', async () => {
    let complete!: (r: Response) => void;
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Promise<Response>((resolve) => { complete = resolve; })));
    const pending = refreshAccessToken();
    await waitFor(() => expect(complete).toBeTypeOf('function'));
    const replacement = token('u2', 's2');
    await setTokens(replacement);
    complete(response(401, {error:'invalid_refresh'}));
    expect(await pending).toBe(false);
    expect(getAccessToken()).toBe(replacement);
  });

  it('does not carry stale gate across sessions or same-user logout', async () => {
    const old = memberGateEpoch();
    await setTokens(token('u2','s2'));
    recordMemberGate(parseMemberGate('profile_incomplete', 409)!, old);
    expect(useMemberGate.getState().gate).toBeNull();
    recordMemberGate(parseMemberGate('profile_incomplete', 409)!);
    bindMemberGate(null);
    expect(useMemberGate.getState().gate).toBeNull();
  });
});
