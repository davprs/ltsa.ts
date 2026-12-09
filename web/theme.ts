export type ThemePreference = 'light' | 'dark' | 'system';

export function readTheme(): ThemePreference {
  try {
    const value = localStorage.getItem('ltsa.theme');
    return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
  } catch {
    return 'system';
  }
}

export function applyTheme(preference: ThemePreference): void {
  const dark = preference === 'dark' || preference === 'system' && matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  try { localStorage.setItem('ltsa.theme', preference); } catch { /* Source storage reports its own visible status. */ }
}
