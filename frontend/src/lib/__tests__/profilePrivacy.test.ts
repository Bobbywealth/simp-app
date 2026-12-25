import { describe, expect, it, vi } from 'vitest';
import { clearLegacyProfileDraft } from '../profilePrivacy';

describe('old profile draft cleanup', () => {
  it('removes the shared draft without removing unrelated preferences', () => {
    localStorage.setItem('simp.profile.draft', JSON.stringify({birthDate:'1990-01-01',displayName:'Synthetic Person'}));
    localStorage.setItem('simp.appearance', 'dark');
    clearLegacyProfileDraft();
    expect(localStorage.getItem('simp.profile.draft')).toBeNull();
    expect(localStorage.getItem('simp.appearance')).toBe('dark');
  });
  it('does not prevent app startup when local storage is blocked', () => {
    const spy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('Storage denied'); });
    expect(clearLegacyProfileDraft).not.toThrow();
    spy.mockRestore();
  });
});
