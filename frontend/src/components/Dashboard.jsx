import React, { useEffect } from 'react';
import { useAuthStore } from '../store/useAuthStore';
import { useTripStore } from '../store/useTripStore';
import { useProfileStore } from '../store/useProfileStore';

const STATUS_LABEL = {
  running: 'In progress',
  awaiting_input: 'Needs input',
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
  const { user } = useAuthStore();
  const { threads, threadsLoading, loadThreads, deleteThread } = useTripStore();
  const { profile } = useProfileStore();

  useEffect(() => {
    loadThreads();
  }, [loadThreads]);

  const completed = threads.filter((t) => t.status === 'completed').length;
  const needsInput = threads.filter((t) => t.status === 'awaiting_input').length;
  const firstName = (profile?.display_name || user?.name || user?.email || 'traveller')
    .split(/[\s@]/)[0];

  return (
    <div className="tp-shell fade-in">
      <div className="tp-page-head">
        <div>
          <h1 className="tp-h1">Welcome back, {firstName}</h1>
          <p className="tp-sub">
            {threads.length === 0
              ? 'No trips yet — plan your first one below.'
              : `${threads.length} trip${threads.length === 1 ? '' : 's'} planned so far`}
          </p>
        </div>
        <span className="tp-pill">{user?.email}</span>
      </div>

      <div className="tp-stat-row">
        <div className="tp-stat">
          <div className="tp-stat-value">{threads.length}</div>
          <div className="tp-stat-label">Total trips</div>
        </div>
        <div className="tp-stat">
          <div className="tp-stat-value">{completed}</div>
          <div className="tp-stat-label">Completed</div>
        </div>
        <div className="tp-stat">
          <div className={`tp-stat-value ${needsInput ? 'is-accent' : ''}`}>
            {needsInput}
          </div>
          <div className="tp-stat-label">Awaiting you</div>
        </div>
        <button className="tp-stat-new" onClick={onNewTrip}>
          <span className="tp-stat-plus">+</span>
          <span>
            Plan a<br />new trip
          </span>
        </button>
      </div>

      {/* Mobile/tablet: the dashed grid card is hidden and this full-width accent
          CTA takes its place (Responsive Frontend Spec §3.1). */}
      <button className="tp-plan-fab" onClick={onNewTrip}>
        <span className="tp-plan-fab-plus">+</span>
        Plan a new trip
      </button>

      <p className="tp-section-label">Your trips</p>

      {threadsLoading && threads.length === 0 && (
        <p className="tp-sub">Loading your trips…</p>
      )}

      {!threadsLoading && threads.length === 0 && (
        <div className="tp-empty">
          <div className="tp-empty-icon">🧭</div>
          <h3>No trips yet</h3>
          <p>
            Every trip you plan is saved to your account — including ones you leave
            half-finished. Start one and come back to it whenever.
          </p>
          <button className="tp-btn tp-btn-primary" onClick={onNewTrip}>
            Plan your first trip
          </button>
        </div>
      )}

      {threads.length > 0 && (
        <div className="tp-trip-grid">
          {threads.map((t) => (
            <div key={t.thread_id} className="tp-trip">
              <button className="tp-trip-main" onClick={() => onOpenTrip(t.thread_id)}>
                <div className="tp-trip-top">
                  <span className="tp-trip-name">{t.title || 'Untitled trip'}</span>
                  <span className={`tp-badge is-${t.status}`}>
                    {STATUS_LABEL[t.status] || t.status}
                  </span>
                </div>
                <div className="tp-trip-meta">
                  {t.days} day{t.days === 1 ? '' : 's'} · {t.num_people} traveller
                  {t.num_people === 1 ? '' : 's'}
                </div>
                <div className="tp-trip-time">Updated {relativeTime(t.updated_at)}</div>
              </button>
              <button
                className="tp-trip-del"
                title="Delete this trip"
                onClick={() => deleteThread(t.thread_id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
