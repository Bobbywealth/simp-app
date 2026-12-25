export function clearLegacyProfileDraft(): void {
  try {
    localStorage.removeItem('simp.profile.draft');
  } catch {
    // Storage can be blocked; never prevent app startup or sign-in.
  }
}
