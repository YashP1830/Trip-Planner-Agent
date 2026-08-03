import React, { useEffect, useRef, useState } from 'react';
import { useThemeStore } from '../store/useThemeStore';
import { useAuthStore } from '../store/useAuthStore';
import { useProfileStore } from '../store/useProfileStore';
import Logo from './Logo';

/**
 * Persistent top bar (wireframe 2a): brand, destinations, theme toggle, avatar.
 * The avatar opens a dropdown with the account email, a Profile shortcut and a
 * Sign out button — clicking the avatar no longer signs out immediately.
 */
export default function TopNav({ view, onNavigate, onSignOut }) {
  const { theme, toggle } = useThemeStore();
  const { user } = useAuthStore();
  const { profile } = useProfileStore();
  const [open, setOpen] = useState(false);
  const menuRef = useRef(null);

  const name = profile?.display_name || user?.name || user?.email || '?';
  const initial = name.trim().charAt(0).toUpperCase();

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <nav className="tp-nav">
      <div className="tp-nav-inner">
        <Logo size={24} />

        <div className="tp-nav-right">
          {/* Text destinations move to the bottom tab bar on mobile (≤640). */}
          <div className="tp-nav-links">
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
          </div>

          <button
            className="tp-icon-btn"
            onClick={toggle}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          >
            {theme === 'dark' ? '☾' : '☀'}
          </button>

          <div className="tp-avatar-wrap" ref={menuRef}>
            <button
              className="tp-avatar"
              onClick={() => setOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label="Account menu"
            >
              {initial}
            </button>

            {open && (
              <div className="tp-menu" role="menu">
                <div className="tp-menu-head">
                  <div className="tp-menu-name">{name}</div>
                  {user?.email && <div className="tp-menu-email">{user.email}</div>}
                </div>
                <button
                  className="tp-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    onNavigate('profile');
                  }}
                >
                  Profile
                </button>
                <button
                  className="tp-menu-item is-danger"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    onSignOut();
                  }}
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </nav>
  );
}
