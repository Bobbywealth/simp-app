import { render, screen, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SafetyMenu } from '../SafetyMenu';

afterEach(() => vi.unstubAllGlobals());

describe('Safety Center manual safety guidance', () => {
  it('does not request GPS or display an unsent location success', () => {
    const locate = vi.fn();
    const share = vi.fn();
    vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition: locate }, share });
    render(<SafetyMenu onClose={vi.fn()} />);
    expect(screen.getByText(/SIMP does not send your location or notify trusted contacts/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Share Location/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Location shared successfully|trusted contacts have been notified/)).not.toBeInTheDocument();
    expect(locate).not.toHaveBeenCalled();
    expect(share).not.toHaveBeenCalled();
  });
  it('retains emergency numbers and direct manual check-in guidance', () => {
    render(<SafetyMenu onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Emergency Services 911/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Safety Tips/ }));
    expect(screen.getByText(/confirm they received it/)).toBeInTheDocument();
    expect(screen.queryByText(/Mom|Best Friend/)).not.toBeInTheDocument();
  });
});
