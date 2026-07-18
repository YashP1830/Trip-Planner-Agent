import React, { useEffect, useState } from 'react';
import { useProfileStore } from '../store/useProfileStore';

const ARCHETYPE_ICON = {
  budget: '🎒',
  comfort: '🧳',
  luxury: '✨',
  flexible: '🧭',
  new: '🌱',
};

export default function ProfilePanel() {
  const { profile, loading, saving, loadProfile, savePersonal, resetLearned } =
    useProfileStore();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ display_name: '', country: '', age: '' });
  const [confirmReset, setConfirmReset] = useState(false);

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

  if (loading && !profile) return null;

  const stats = profile?.stats || {};
  const trips = stats.trips_planned || 0;

  const handleSave = async (e) => {
    e.preventDefault();
    const ok = await savePersonal({
      display_name: form.display_name || null,
      country: form.country || null,
      // '' would be coerced to 0 by the backend's int parsing; send null.
      age: form.age === '' ? null : Number(form.age),
    });
    if (ok) setEditing(false);
  };

  return (
    <section className="tp-profile-panel">
      <div className="tp-profile-head">
        <div className="tp-profile-identity">
          <span className="tp-profile-icon">
            {ARCHETYPE_ICON[profile?.archetype] || '🌱'}
          </span>
          <div>
            <h4>{profile?.archetype_label || 'New traveller'}</h4>
            <p className="tp-profile-sub">
              {trips === 0
                ? "I'll learn your travel style as you plan trips."
                : `Learned from ${trips} completed trip${trips === 1 ? '' : 's'}.`}
            </p>
          </div>
        </div>
        <button className="tp-profile-edit" onClick={() => setEditing((v) => !v)}>
          {editing ? 'Cancel' : 'Edit details'}
        </button>
      </div>

      {editing && (
        <form className="tp-profile-form" onSubmit={handleSave}>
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
          <button type="submit" className="tp-btn tp-btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save details'}
          </button>
        </form>
      )}

      {!editing && (profile?.display_name || profile?.country || profile?.age) && (
        <p className="tp-profile-personal">
          {[
            profile.display_name,
            profile.country,
            profile.age ? `${profile.age} years old` : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}

      {profile?.narrative && (
        <p className="tp-profile-narrative">“{profile.narrative}”</p>
      )}

      {trips > 0 && (
        <>
          <div className="tp-profile-stats">
            {stats.dominant_tier && (
              <div className="tp-profile-stat">
                <span className="tp-profile-stat-value">{stats.dominant_tier}</span>
                <span className="tp-profile-stat-label">Usual tier</span>
              </div>
            )}
            {stats.avg_trip_days > 0 && (
              <div className="tp-profile-stat">
                <span className="tp-profile-stat-value">{stats.avg_trip_days}</span>
                <span className="tp-profile-stat-label">Avg days</span>
              </div>
            )}
            {stats.avg_group_size > 0 && (
              <div className="tp-profile-stat">
                <span className="tp-profile-stat-value">{stats.avg_group_size}</span>
                <span className="tp-profile-stat-label">Avg party</span>
              </div>
            )}
            {stats.preferred_modes?.length > 0 && (
              <div className="tp-profile-stat">
                <span className="tp-profile-stat-value">
                  {stats.preferred_modes[0]}
                </span>
                <span className="tp-profile-stat-label">Preferred transport</span>
              </div>
            )}
          </div>

          {stats.destinations?.length > 0 && (
            <p className="tp-profile-places">
              <strong>Been planning:</strong> {stats.destinations.join(' · ')}
            </p>
          )}

          <div className="tp-profile-reset">
            {confirmReset ? (
              <>
                <span>Forget everything learned about your travel style?</span>
                <button
                  className="tp-profile-reset-confirm"
                  onClick={async () => {
                    await resetLearned();
                    setConfirmReset(false);
                  }}
                >
                  Yes, reset
                </button>
                <button onClick={() => setConfirmReset(false)}>Keep it</button>
              </>
            ) : (
              <button onClick={() => setConfirmReset(true)}>
                Reset learned preferences
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
