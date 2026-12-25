import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import VerifyEmailPending from '../VerifyEmailPending';
import ForgotPassword from '../ForgotPassword';
import { rememberPlanInvitation, clearPlanInvitation } from '../../lib/plan-invitation';

const mocks = vi.hoisted(() => ({
  resendVerification: vi.fn(), forgotPassword: vi.fn(), me: vi.fn(), logout: vi.fn(), setUser: vi.fn(), checkMemberEligibility: vi.fn(), memberGateEpoch: vi.fn(() => 1),
}));
vi.mock('../../api/auth', () => mocks);
vi.mock('../../api/memberEligibility', () => ({ checkMemberEligibility: mocks.checkMemberEligibility }));
vi.mock('../../store/memberGate', () => ({ memberGateEpoch: mocks.memberGateEpoch }));
vi.mock('../../store/auth', () => ({
  useAuth: () => ({ user: { email: 'test@example.invalid' }, logout: mocks.logout, setUser: mocks.setUser }),
}));
vi.mock('../../lib/haptics', () => ({ haptics: { light: vi.fn() } }));

beforeEach(() => { vi.clearAllMocks(); clearPlanInvitation(); });
function renderPending(verificationEmailSent?: boolean) {
  render(<MemoryRouter initialEntries={[{ pathname: '/verify-email-pending', state: { verificationEmailSent } }]}><VerifyEmailPending /></MemoryRouter>);
}
describe('email recovery', () => {
  it('shows an existing account and unconfirmed email delivery with resend', () => {
    renderPending(false);
    expect(screen.getByRole('status')).toHaveTextContent('Your account was created, but email delivery could not be confirmed');
    expect(screen.getByRole('button', { name: 'Resend email' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Return to sign in' })).toBeEnabled();
  });
  it('does not claim delivery after resume or from an older API missing the send flag', async () => {
    mocks.resendVerification.mockResolvedValue({ ok: true, alreadyVerified: false });
    renderPending();
    expect(screen.getByRole('status')).not.toHaveTextContent('accepted for delivery');
    fireEvent.click(screen.getByRole('button', { name: 'Resend email' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('delivery could not be confirmed'));
  });
  it('reports a verified provider acceptance and preserves the retry path', async () => {
    mocks.resendVerification.mockResolvedValue({ ok: true, alreadyVerified: false, verificationEmailSent: true });
    renderPending(false);
    fireEvent.click(screen.getByRole('button', { name: 'Resend email' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('accepted for delivery'));
  });
  it('displays the server cooldown without falsely claiming delivery and remains recoverable', async () => {
    mocks.resendVerification.mockRejectedValueOnce(Object.assign(new Error('Please wait at least a minute between email requests.'), {
      code: 'email_retry_later', status: 429,
    })).mockResolvedValueOnce({ ok: true, alreadyVerified: false, verificationEmailSent: true });
    renderPending(false);
    fireEvent.click(screen.getByRole('button', { name: 'Resend email' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Please wait at least a minute between email requests.');
    expect(screen.getByRole('status')).not.toHaveTextContent('accepted for delivery');
    expect(screen.getByRole('button', { name: 'Resend email' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Resend email' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('accepted for delivery'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it('rechecks current server eligibility after email verification without treating email as sufficient', async () => {
    mocks.me.mockResolvedValue({ emailVerified: true, profile: null, onboardingCompletedAt: null });
    mocks.checkMemberEligibility.mockResolvedValue(false);
    render(<MemoryRouter initialEntries={['/verify-email-pending']}><Routes>
      <Route path="/verify-email-pending" element={<VerifyEmailPending />} />
      <Route path="/profile-setup" element={<h1>Continue profile setup</h1>} />
    </Routes></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'I verified my email' }));
    expect(await screen.findByRole('heading', { name: 'Continue profile setup' })).toBeInTheDocument();
    expect(mocks.checkMemberEligibility).toHaveBeenCalledOnce();
  });
  it('continues the exact bound invitation after email verification when onboarding is complete', async () => {
    rememberPlanInvitation('/experiences/invited-plan','verified-account');
    mocks.me.mockResolvedValue({id:'verified-account',emailVerified:true,profile:{},onboardingCompletedAt:'now'});
    mocks.checkMemberEligibility.mockResolvedValue(true);
    render(<MemoryRouter initialEntries={['/verify-email-pending']}><Routes>
      <Route path="/verify-email-pending" element={<VerifyEmailPending />} />
      <Route path="/experiences/invited-plan" element={<h1>Invited plan</h1>} />
    </Routes></MemoryRouter>);
    fireEvent.click(screen.getByRole('button',{name:'I verified my email'}));
    expect(await screen.findByRole('heading',{name:'Invited plan'})).toBeInTheDocument();
  });
  it('does not apply a verification result after the account changes', async () => {
    let resolveMe!: (v: unknown) => void;
    mocks.me.mockImplementation(() => new Promise((resolve) => { resolveMe = resolve; }));
    mocks.memberGateEpoch.mockReturnValue(1);
    renderPending();
    fireEvent.click(screen.getByRole('button', { name: 'I verified my email' }));
    mocks.memberGateEpoch.mockReturnValue(2);
    resolveMe({ emailVerified: true });
    await waitFor(() => expect(screen.getByRole('button', { name: 'I verified my email' })).toBeEnabled());
    expect(mocks.setUser).not.toHaveBeenCalled();
    expect(mocks.checkMemberEligibility).not.toHaveBeenCalled();
    mocks.memberGateEpoch.mockReturnValue(1);
  });
  it('shows a truthful reset outage and allows retry without changing address', async () => {
    mocks.forgotPassword.mockResolvedValue({ ok: true, message: 'Email delivery is temporarily unavailable. Please try again later.' });
    render(<MemoryRouter><ForgotPassword /></MemoryRouter>);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'test@example.invalid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Request reset link' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Email delivery is temporarily unavailable');
    expect(screen.getByRole('textbox')).toHaveValue('test@example.invalid');
    expect(screen.getByRole('button', { name: 'Request another link' })).toBeEnabled();
  });
});
