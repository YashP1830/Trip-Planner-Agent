import React from 'react';
import { useThemeStore } from '../store/useThemeStore';
import { useAuthStore } from '../store/useAuthStore';
import { useProfileStore } from '../store/useProfileStore';
import Logo from './Logo';

/**
 * Persistent top bar (wireframe 2a): brand, destinations, theme toggle, avatar.
 * The avatar doubles as sign-out — there's no separate button in the design.
 */
export default function TopNav({ view, onNavigate, onSignOut }) {
  const { theme, toggle } = useThemeStore();
  const { user } = useAuthStore();
  const { profile } = useProfileStore();

  const name = profile?.display_name || user?.name || user?.email || '?';
  const initial = name.trim().charAt(0).toUpperCase();

  return (
    <nav className="tp-nav">
      {/* Inner wrapper matches .tp-shell's max-width so the brand and the page
          heading below it sit on the same left edge. Without it the nav spans
          the full viewport while content is centred, and on a wide screen the
          two look like separate pages. */}
      <div className="tp-nav-inner">
      <Logo size={24} />

      <div className="tp-nav-right">
        <button
          className={`tp-nav-link ${view === 'trips' || view === 'planner' ? 'is-active' : ''}`}
          onClick={() => onNavigate('trips')}
        >
          Trips
        </button>
        <button
          className={`tp-nav-link ${view === 'profile' ? 'is-active' : ''}`}
          onClick={() => onNavigate('profile')}
        >
          Profile
        </button>

        <button
          className="tp-icon-btn"
          onClick={toggle}
          title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
        >
          {theme === 'dark' ? '☾' : '☀'}
        </button>

        <button
          className="tp-avatar"
          onClick={onSignOut}
          title={`${user?.email || ''} — sign out`}
          aria-label="Sign out"
        >
          {initial}
        </button>
      </div>
      </div>
    </nav>
  );
}
