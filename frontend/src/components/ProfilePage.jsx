import React, { useEffect, useState } from 'react';
import { useProfileStore } from '../store/useProfileStore';

const ARCHETYPE_EMOJI = {
  budget: '🎒', comfort: '🧳', luxury: '✨', flexible: '🧭', new: '🌱',
};

export default function ProfilePage() {
  const { profile, loading, saving, loadProfile, savePersonal, resetLearned } =
    useProfileStore();
  const [form, setForm] = useState({ display_name: '', country: '', age: '' });
  const [confirmReset, setConfirmReset] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  useEffect(() => {
    if (profile) {
      setForm({
        display_name: profile.display_name || '',
        country: profile.country || '',
        age: profile.age ?? '',
      });
    }
  }, [profile]);

  const stats = profile?.stats || {};
  const trips = stats.trips_planned || 0;

  const handleSave = async (e) => {
    e.preventDefault();
    const ok = await savePersonal({
      display_name: form.display_name || null,
      country: form.country || null,
      // '' would coerce to 0 server-side; send null to mean "not set".
      age: form.age === '' ? null : Number(form.age),
    });
    if (ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    }
  };

  if (loading && !profile) {
    return (
      <div className="tp-shell">
        <p className="tp-sub">Loading your profile…</p>
      </div>
    );
  }

  return (
    <div className="tp-shell fade-in">
      <div className="tp-page-head">
        <div>
          <h1 className="tp-h1">Your travel profile</h1>
          <p className="tp-sub">
            What the agent has learned about how you travel, and what it uses to
            tailor suggestions.
          </p>
        </div>
      </div>

      <div className="tp-profile-hero">
        <span className="tp-profile-emoji">
          {ARCHETYPE_EMOJI[profile?.archetype] || '🌱'}
        </span>
        <div>
          <h2 className="tp-h2">{profile?.archetype_label || 'New traveller'}</h2>
          <p className="tp-sub">
            {trips === 0
              ? "I'll learn your style as you plan trips."
              : `Learned from ${trips} completed trip${trips === 1 ? '' : 's'}.`}
          </p>
        </div>
      </div>

      {profile?.narrative && <p className="tp-profile-quote">“{profile.narrative}”</p>}

      {trips > 0 && (
        <>
          <p className="tp-section-label">What I've noticed</p>
          <div className="tp-stat-row" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
            {stats.dominant_tier && (
              <div className="tp-stat">
                <div className="tp-stat-value">{stats.dominant_tier}</div>
                <div className="tp-stat-label">Usual tier</div>
              </div>
            )}
            {stats.avg_trip_days > 0 && (
              <div className="tp-stat">
                <div className="tp-stat-value">{stats.avg_trip_days}</div>
                <div className="tp-stat-label">Avg days</div>
              </div>
            )}
            {stats.avg_group_size > 0 && (
              <div className="tp-stat">
                <div className="tp-stat-value">{stats.avg_group_size}</div>
                <div className="tp-stat-label">Avg party</div>
              </div>
            )}
            {stats.home_origin && (
              <div className="tp-stat">
                <div className="tp-stat-value" style={{ fontSize: 20 }}>
                  {stats.home_origin}
                </div>
                <div className="tp-stat-label">Usual start</div>
              </div>
            )}
          </div>

          {stats.destinations?.length > 0 && (
            <p className="tp-sub" style={{ marginBottom: 28 }}>
              <strong style={{ color: 'var(--text)' }}>Been planning:</strong>{' '}
              {stats.destinations.join(' · ')}
              {stats.preferred_modes?.length > 0 && (
                <>
                  {' — usually by '}
                  {stats.preferred_modes.join(', ')}
                </>
              )}
            </p>
          )}
        </>
      )}

      <p className="tp-section-label">Your details</p>
      <form className="tp-auth-form" onSubmit={handleSave} style={{ maxWidth: 620 }}>
        <div className="tp-row">
          <div className="tp-field">
            <label htmlFor="pname">Name</label>
            <input
              id="pname"
              className="tp-input"
              value={form.display_name}
              onChange={(e) => setForm({ ...form, display_name: e.target.value })}
              placeholder="What should I call you?"
            />
          </div>
          <div className="tp-field">
            <label htmlFor="pcountry">Country</label>
            <input
              id="pcountry"
              className="tp-input"
              value={form.country}
              onChange={(e) => setForm({ ...form, country: e.target.value })}
              placeholder="For visas & flight origins"
            />
          </div>
          <div className="tp-field">
            <label htmlFor="page">Age</label>
            <input
              id="page"
              className="tp-input"
              type="number"
              min="13"
              max="120"
              value={form.age}
              onChange={(e) => setForm({ ...form, age: e.target.value })}
              placeholder="Optional"
            />
          </div>
        </div>
        <button
          type="submit"
          className="tp-btn tp-btn-primary"
          disabled={saving}
          style={{ width: 'auto', alignSelf: 'flex-start' }}
        >
          {saving ? 'Saving…' : saved ? 'Saved ✓' : 'Save details'}
        </button>
      </form>

      {trips > 0 && (
        <div className="tp-danger-zone">
          {confirmReset ? (
            <>
              <span>
                Forget everything learned about your travel style? Your name,
                country and age are kept.
              </span>
              <button
                className="tp-link-btn tp-danger-btn"
                onClick={async () => {
                  await resetLearned();
                  setConfirmReset(false);
                }}
              >
                Yes, reset
              </button>
              <button className="tp-link-btn" onClick={() => setConfirmReset(false)}>
                Keep it
              </button>
            </>
          ) : (
            <>
              <span>Suggestions feel wrong?</span>
              <button className="tp-link-btn" onClick={() => setConfirmReset(true)}>
                Reset learned preferences
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
