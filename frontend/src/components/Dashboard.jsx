import React, { useEffect } from 'react';
import { useAuthStore } from '../store/useAuthStore';
import { useTripStore } from '../store/useTripStore';
import { useProfileStore } from '../store/useProfileStore';
import ProfilePanel from './ProfilePanel';

const STATUS_LABEL = {
  running: 'In progress',
  awaiting_input: 'Needs your input',
  completed: 'Complete',
  aborted: 'Not feasible',
};

function relativeTime(iso) {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const mins = Math.round((Date.now() - then) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  const days = Math.round(hrs / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

export default function Dashboard({ onNewTrip, onOpenTrip }) {
  const { user, logout } = useAuthStore();
  const { threads, threadsLoading, loadThreads, deleteThread, clearSessionData } =
    useTripStore();
  const { profile, clearProfile } = useProfileStore();

  useEffect(() => {
    loadThreads();
  }, [loadThreads]);

  const handleLogout = async () => {
    await logout();
    // Wipe both stores: neither the previous user's trips nor their travel
    // profile should be visible to whoever signs in next on this machine.
    clearSessionData();
    clearProfile();
  };

  const completed = threads.filter((t) => t.status === 'completed').length;
  const needsInput = threads.filter((t) => t.status === 'awaiting_input').length;
  // Prefer the name from the travel profile: it's the one the user can edit,
  // and the one the agent addresses them by inside the graph.
  const firstName = (profile?.display_name || user?.name || user?.email || 'traveller')
    .split(/[\s@]/)[0];

  return (
    <div className="tp-root">
      <div className="tp-shell">
        <header className="tp-header">
          <div className="tp-title-group">
            <p className="tp-eyebrow">Your dashboard</p>
            <h1>Welcome back, {firstName}</h1>
            <p className="tp-subheading">
              {threads.length === 0
                ? 'You have no saved trips yet — plan your first one below.'
                : `${threads.length} trip${threads.length === 1 ? '' : 's'} planned so far.`}
            </p>
          </div>
          <div className="tp-header-actions">
            <span className="tp-user-chip" title={user?.email}>
              {user?.email}
            </span>
            <button className="tp-btn tp-btn-secondary" onClick={handleLogout}>
              Sign out
            </button>
          </div>
        </header>

        <ProfilePanel />

        <div className="tp-stat-row">
          <div className="tp-stat-card">
            <span className="tp-stat-value">{threads.length}</span>
            <span className="tp-stat-label">Total trips</span>
          </div>
          <div className="tp-stat-card">
            <span className="tp-stat-value">{completed}</span>
            <span className="tp-stat-label">Completed</span>
          </div>
          <div className="tp-stat-card">
            <span className="tp-stat-value">{needsInput}</span>
            <span className="tp-stat-label">Awaiting you</span>
          </div>
          <button className="tp-stat-card tp-new-trip-card" onClick={onNewTrip}>
            <span className="tp-new-trip-plus">+</span>
            <span className="tp-stat-label">Plan a new trip</span>
          </button>
        </div>

        <section className="tp-trips-section">
          <h4 className="tp-section-title">Your trips</h4>

          {threadsLoading && <p className="tp-threads-empty">Loading your trips…</p>}

          {!threadsLoading && threads.length === 0 && (
            <div className="tp-empty-state">
              <div className="tp-empty-icon">🧭</div>
              <h3>No trips yet</h3>
              <p>
                Every trip you plan is saved to your account — including ones you
                leave half-finished. Start one and come back to it whenever.
              </p>
              <button className="tp-btn tp-btn-primary" onClick={onNewTrip}>
                Plan your first trip
              </button>
            </div>
          )}

          {threads.length > 0 && (
            <div className="tp-trip-grid">
              {threads.map((t) => (
                <div key={t.thread_id} className="tp-trip-card">
                  <button
                    className="tp-trip-card-main"
                    onClick={() => onOpenTrip(t.thread_id)}
                  >
                    <div className="tp-trip-card-head">
                      <h3>{t.title || 'Untitled trip'}</h3>
                      <span className={`tp-thread-status status-${t.status}`}>
                        {STATUS_LABEL[t.status] || t.status}
                      </span>
                    </div>
                    <p className="tp-trip-card-meta">
                      {t.days} day{t.days === 1 ? '' : 's'} · {t.num_people}{' '}
                      traveller{t.num_people === 1 ? '' : 's'}
                    </p>
                    <p className="tp-trip-card-time">
                      Updated {relativeTime(t.updated_at)}
                    </p>
                  </button>
                  <button
                    className="tp-trip-card-delete"
                    title="Delete this trip"
                    onClick={() => deleteThread(t.thread_id)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
