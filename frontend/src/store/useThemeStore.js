import { create } from 'zustand';

const KEY = 'tp:theme';

/**
 * Resolve the theme to use on first paint.
 *
 * An explicit choice always wins. Otherwise follow the OS setting rather than
 * hardcoding light — someone running a dark desktop gets flashbanged by a white
 * app, and that's a first-impression problem.
 */
function initialTheme() {
  const saved = localStorage.getItem(KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function apply(theme) {
  document.documentElement.setAttribute('data-theme', theme);
}

export const useThemeStore = create((set, get) => ({
  theme: 'light',

  init: () => {
    const theme = initialTheme();
    apply(theme);
    set({ theme });
  },

  toggle: () => {
    const next = get().theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem(KEY, next);
    apply(next);
    set({ theme: next });
  },
}));
