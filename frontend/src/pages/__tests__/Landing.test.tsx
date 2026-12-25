import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Landing from '../Landing';

describe('public landing', () => {
  it('provides public support, safety and legal links without signing in', () => {
    render(<MemoryRouter><Landing /></MemoryRouter>);
    const footer = screen.getByRole('navigation', { name: 'Support and information' });
    expect(within(footer).getByRole('link', { name: 'Support' })).toHaveAttribute('href', '/support/');
    expect(within(footer).getByRole('link', { name: 'Safety Center' })).toHaveAttribute('href', '/safety/');
    expect(within(footer).getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy/');
    expect(within(footer).getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', '/terms/');
    expect(within(footer).getByRole('link', { name: 'Create an account' })).toHaveAttribute('href', '/signup');
  });
});
