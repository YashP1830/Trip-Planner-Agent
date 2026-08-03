import React from 'react';

/**
 * Mobile-only bottom tab bar (Responsive Frontend Spec §3.1).
 *
 * Hidden ≥641px via CSS — the desktop/tablet build keeps the inline top nav.
 * Three destinations mirror the top nav plus a dedicated "Plan" action that
 * starts a fresh trip (same as the dashboard's "Plan a new trip").
 */
const TABS = [
  { key: 'trips', label: 'Trips', icon: '🧭' },
  { key: 'plan', label: 'Plan', icon: '＋' },
  { key: 'profile', label: 'Profile', icon: '👤' },
];

export default function TabBar({ view, onNavigate, onNewTrip }) {
  // "Plan" is active whenever the planner is on screen; Trips owns the dashboard.
  const activeKey =
    view === 'planner' ? 'plan' : view === 'profile' ? 'profile' : 'trips';

  const handle = (key) => {
    if (key === 'plan') return onNewTrip();
    return onNavigate(key);
  };

  return (
    <nav className="tp-tabbar" aria-label="Primary">
      {TABS.map((t) => (
        <button
          key={t.key}
          className={`tp-tab-item ${activeKey === t.key ? 'is-active' : ''}`}
          onClick={() => handle(t.key)}
          aria-current={activeKey === t.key ? 'page' : undefined}
        >
          <span className="tp-tab-icon" aria-hidden="true">{t.icon}</span>
          <span className="tp-tab-label">{t.label}</span>
        </button>
      ))}
    </nav>
  );
}
