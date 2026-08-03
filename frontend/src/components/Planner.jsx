import React, { useState, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import { useTripStore } from '../store/useTripStore';
import { useProfileStore } from '../store/useProfileStore';
import ProgressRail from './ProgressRail';
import HitlCard from './HitlCard';
import {
  budgetBreakdown, fmtMoney, parseDays, stripBudgetSection,
  dayChips, buildItineraryMarkdown, downloadFile,
} from '../lib/results';
import { loadRates } from '../lib/fx';

// Handles watch?v=, youtu.be/, /embed/ and /shorts/ links.
const extractYouTubeId = (url) => {
  if (typeof url !== 'string') return null;
  const m = url.match(
    /(?:youtu\.be\/|\/embed\/|\/shorts\/|\/v\/|watch\?v=|&v=)([A-Za-z0-9_-]{11})/,
  );
  return m ? m[1] : null;
};

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
// Current year plus two — nobody plans four years out, and a longer list
// only makes the dropdown worse.
const YEARS = Array.from({ length: 3 }, (_, i) => String(new Date().getFullYear() + i));

export default function Planner({ onBack }) {
  const {
    graphState, loading, isStreaming, error, activeStepId,
    pendingInterrupt, threadId, initiateTrip, submitIntervention, resetStore,
  } = useTripStore();
  const { profile } = useProfileStore();

  const [form, setForm] = useState({
    origin: '', place: '', num_people: 1, days: 3,
    month: '', year: String(new Date().getFullYear()),
  });
  // Day cards collapse to the first three; the rest sit behind "Show N more".
  const [daysExpanded, setDaysExpanded] = useState(false);
  // Validation message for the Travellers/Days fields (empty or zero input).
  const [formError, setFormError] = useState('');
  // Live FX rates power the budget summary's currency conversion. Fetch once on
  // mount; bumping this state re-runs budgetBreakdown with the fresh rates.
  const [, setFxTick] = useState(0);
  useEffect(() => {
    loadRates().then((changed) => changed && setFxTick((t) => t + 1));
  }, []);

  // Ranked by actual use, so the top chip is normally home. Suggested rather
  // than prefilled — the origin genuinely changes between trips.
  const originSuggestions = profile?.stats?.frequent_origins || [];

  const handleStart = (e) => {
    e.preventDefault();
    // The fields can be cleared to empty (see below), so validate here rather
    // than silently snapping a blank back to 1.
    const people = parseInt(form.num_people, 10);
    const numDays = parseInt(form.days, 10);
    if (!people || people < 1) {
      setFormError('Please enter at least 1 traveller.');
      return;
    }
    if (!numDays || numDays < 1) {
      setFormError('Please enter at least 1 day.');
      return;
    }
    setFormError('');
    const { month, year, num_people, days, ...rest } = form;
    initiateTrip({
      ...rest,
      num_people: people,
      days: numDays,
      time_of_year: month ? `${month} ${year}` : '',
    });
  };

  const sections = graphState?.sections?.reduce((acc, s) => {
    acc[s.tool_name] = s.output;
    return acc;
  }, {}) || {};

  const isAborted = graphState?.trip_possible === 'no';
  const isComplete = graphState?.current_step === 'completed';
  const busy = loading || isStreaming;
  const showForm = !graphState && !busy && !pendingInterrupt && !threadId;
  const showRail = busy || (graphState && !isAborted) || !!pendingInterrupt;

  // Say which stage is running instead of dumping raw model output. The token
  // stream was debug scaffolding — mid-generation JSON and half-formed prose
  // read as the app malfunctioning.
  const runningLabel = {
    router: 'Working out where you want to go…',
    hitl_terrain_prompt: 'Finding regions that match…',
    hitl_region_prompt: 'Finding places to consider…',
    feasibility_check: 'Checking the trip is feasible…',
    researching: 'Researching weather, safety and local conditions…',
    hitl_transport_prompt: 'Working out how to get you there…',
    hitl_accommodation_prompt: 'Looking for places to stay…',
    hitl_food_prompt: 'Finding how you might eat…',
    hitl_activities_prompt: 'Putting together things to do…',
    synthesizing: 'Writing your itinerary…',
  }[activeStepId] || 'Working on your trip…';

  const railId = isComplete
    ? 'completed'
    : pendingInterrupt?.step || activeStepId || graphState?.current_step ||
      (busy ? 'router' : null);

  const selections = graphState?.selections || {};
  const transport = selections.transport || {};
  const budget = budgetBreakdown(selections, graphState?.days);
  // Drop the model's redundant budget table before rendering the plan.
  const plan = isComplete ? stripBudgetSection(sections.itinerary?.plan) : '';
  const days = plan ? parseDays(plan) : [];
  // Show-more collapse: first three days, rest on demand.
  const DAY_PREVIEW = 3;
  const visibleDays = daysExpanded ? days : days.slice(0, DAY_PREVIEW);
  const hiddenCount = Math.max(days.length - DAY_PREVIEW, 0);

  // Prefer the structured, linkable news items; fall back to plain strings for
  // trips saved before the tool started returning links.
  const newsItems =
    sections.news?.news_items?.length > 0
      ? sections.news.news_items
      : (sections.news?.latest_news || []).map((t) => ({ title: t, snippet: '', link: '' }));

  // Weather card: prefer the structured fields the tool now returns; fall back
  // to sniffing a temperature out of the forecast text for trips saved earlier.
  const weatherTemp =
    sections.weather?.temp ||
    (() => {
      const m = String(sections.weather?.avg_temp || sections.weather?.forecast || '')
        .match(/-?\d+\s*°?\s*[CF]/i);
      return m ? m[0].replace(/\s+/g, '') : '';
    })();
  const weatherSummary = sections.weather?.summary || '';
  const weatherDays = sections.weather?.days || [];

  const riskLevel = (sections.safety?.risk_level || '').toLowerCase();
  const riskClass = riskLevel.includes('high')
    ? 'is-high'
    : riskLevel.includes('safe') || riskLevel.includes('low')
      ? 'is-low'
      : 'is-mid';

  // Vlogs as a thumbnail list in the rail. Prefer titled items (newer tool
  // output); fall back to bare links with a generic label.
  const vlogList = (() => {
    const items = sections.vlogs?.vlog_items?.length
      ? sections.vlogs.vlog_items
      : (sections.vlogs?.vlog_links || []).map((link, i) => ({ link, title: `Travel vlog ${i + 1}` }));
    return items
      .map((v) => {
        const id = extractYouTubeId(v.link);
        return {
          link: v.link,
          title: v.title,
          thumb: id ? `https://img.youtube.com/vi/${id}/mqdefault.jpg` : '',
        };
      })
      .filter((v) => v.link);
  })();

  const handleExport = () =>
    downloadFile(
      `${(graphState.place || 'trip').replace(/[^\w]+/g, '-')}-itinerary.md`,
      buildItineraryMarkdown(graphState, plan),
    );

  return (
    <div className="tp-shell fade-in">
      {showForm ? (
        <>
          <button className="tp-link-btn" onClick={onBack} style={{ marginBottom: 14 }}>
            ← Back to dashboard
          </button>
          <h1 className="tp-h1">Plan a new trip</h1>
          <p className="tp-sub" style={{ marginBottom: 28 }}>
            Tell the agent where you're headed — it researches the rest.
          </p>

          <form onSubmit={handleStart} className="tp-auth-form" style={{ maxWidth: 520 }}>
            <div className="tp-field">
              <label htmlFor="origin">Starting from</label>
              <input
                id="origin"
                className="tp-input"
                list="tp-origins"
                placeholder="e.g. Jaipur"
                value={form.origin}
                onChange={(e) => setForm({ ...form, origin: e.target.value })}
                required
              />
              {originSuggestions.length > 0 && (
                <>
                  <datalist id="tp-origins">
                    {originSuggestions.map((o) => <option key={o} value={o} />)}
                  </datalist>
                  <div className="tp-chips">
                    <span>Recent:</span>
                    {originSuggestions.slice(0, 3).map((o) => (
                      <button
                        key={o}
                        type="button"
                        className="tp-chip-btn"
                        onClick={() => setForm({ ...form, origin: o })}
                      >
                        {o}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="tp-field">
              <label htmlFor="place">Destination</label>
              <input
                id="place"
                className="tp-input"
                placeholder="e.g. Kyoto, Europe, snowy mountains"
                value={form.place}
                onChange={(e) => setForm({ ...form, place: e.target.value })}
                required
              />
            </div>

            <div className="tp-row">
              <div className="tp-field">
                <label htmlFor="people">Travellers</label>
                <input
                  id="people" className="tp-input" type="number" min="1"
                  inputMode="numeric"
                  value={form.num_people}
                  onChange={(e) => {
                    // Keep the raw value so the field can be erased to empty and
                    // retyped on any device; it's validated on submit.
                    setForm({ ...form, num_people: e.target.value });
                    if (formError) setFormError('');
                  }}
                />
              </div>
              <div className="tp-field">
                <label htmlFor="days">Days</label>
                <input
                  id="days" className="tp-input" type="number" min="1"
                  inputMode="numeric"
                  value={form.days}
                  onChange={(e) => {
                    setForm({ ...form, days: e.target.value });
                    if (formError) setFormError('');
                  }}
                />
              </div>
            </div>

            <div className="tp-row">
              <div className="tp-field">
                <label htmlFor="month">Month</label>
                <select
                  id="month" className="tp-input" value={form.month}
                  onChange={(e) => setForm({ ...form, month: e.target.value })}
                >
                  <option value="">Flexible</option>
                  {MONTHS.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
              <div className="tp-field">
                <label htmlFor="year">Year</label>
                <select
                  id="year" className="tp-input" value={form.year} disabled={!form.month}
                  onChange={(e) => setForm({ ...form, year: e.target.value })}
                >
                  {YEARS.map((y) => <option key={y} value={y}>{y}</option>)}
                </select>
              </div>
            </div>

            {formError && <div className="tp-alert">{formError}</div>}
            {error && <div className="tp-alert">{error}</div>}

            <button type="submit" className="tp-btn tp-btn-primary tp-plan-cta" disabled={busy}>
              Start planning →
            </button>
          </form>
        </>
      ) : (
        <>
          <div className="tp-run-head">
            <div>
              <button className="tp-link-btn" onClick={onBack}>← Back to dashboard</button>
              <h1 className="tp-h1" style={{ marginTop: 6 }}>
                {graphState?.place || 'Planning'}
                {graphState?.origin ? ` · from ${graphState.origin}` : ''}
              </h1>
            </div>
            <span className={`tp-chip ${busy ? 'is-running' : ''}`}>
              {busy ? '● running' : isComplete ? 'complete' : 'waiting on you'}
            </span>
          </div>

          {showRail && <ProgressRail activeId={railId} isAborted={isAborted} />}

          {error && <div className="tp-alert" style={{ marginBottom: 20 }}>{error}</div>}

          {busy && (
            <div className="tp-loading">
              <div className="tp-spinner" />
              <p className="tp-sub">{runningLabel}</p>
            </div>
          )}

          {!busy && pendingInterrupt && (
            <HitlCard
              interrupt={pendingInterrupt}
              onSubmit={(v) => v && submitIntervention(v)}
              disabled={busy}
            />
          )}

          {!busy && isAborted && (
            <div className="tp-empty">
              <div className="tp-empty-icon">✕</div>
              <h3>This trip isn't feasible right now</h3>
              <p>{graphState.reason}</p>
              <button className="tp-btn tp-btn-primary" onClick={resetStore}>
                Try a different destination
              </button>
            </div>
          )}

          {/* Choices so far, while the plan is still forming */}
          {!busy && !isComplete && Object.keys(selections).length > 0 && (
            <div style={{ marginTop: 28 }}>
              <p className="tp-section-label">Your choices so far</p>
              <div className="tp-table-wrap">
                <table className="tp-table">
                  <tbody>
                    {Object.entries(selections).map(([name, opt]) => (
                      <tr key={name}>
                        <td style={{ width: 140, textTransform: 'capitalize' }}>{name}</td>
                        <td>{opt.label}</td>
                        <td className="tp-table-cost">{opt.cost}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {!busy && isComplete && (
            <div className="fade-in tp-results">
              <div className="tp-results-head">
                <div>
                  <h2 className="tp-h2">{graphState.place}</h2>
                  <p className="tp-sub">
                    {[graphState.region, graphState.terrain, graphState.time_of_year]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <button className="tp-btn tp-btn-ghost" onClick={resetStore}>
                  Plan another trip
                </button>
              </div>

              {sections.media?.image_url && (
                <img
                  className="tp-hero"
                  src={sections.media.image_url}
                  alt={`View of ${graphState.place}`}
                />
              )}

              {/* Two-column layout (spec 5a): itinerary left, info rail right */}
              <div className="tp-results-grid">
                {/* ---------- LEFT: budget + day-by-day ---------- */}
                <div className="tp-results-main">
                  {budget.total > 0 && (
                    <div className="tp-budget tp-budget-compact">
                      <div className="tp-budget-head">
                        <span className="tp-section-label" style={{ margin: 0 }}>
                          Budget summary
                        </span>
                        <span className="tp-budget-total">
                          {fmtMoney(budget.total, budget.symbol)}
                          <span className="tp-budget-total-note"> total est.</span>
                        </span>
                      </div>
                      <div className="tp-budget-bar">
                        {budget.parts.map(
                          (p) =>
                            p.pct > 0 && (
                              <span key={p.key} style={{ width: `${p.pct}%`, background: p.color }} />
                            ),
                        )}
                      </div>
                      <div className="tp-budget-inline">
                        {budget.parts.map((p) => (
                          <span key={p.key}>
                            <span className="tp-dot" style={{ color: p.color }}>●</span>{' '}
                            {p.label.split(' ·')[0]} {fmtMoney(p.value, budget.symbol)}
                          </span>
                        ))}
                      </div>
                      {budget.converted && (
                        <p className="tp-budget-fx">
                          Mixed currencies converted to {budget.symbol} at current exchange rates.
                        </p>
                      )}
                    </div>
                  )}

                  {plan && (
                    <>
                      <div className="tp-daybar">
                        <span className="tp-section-label" style={{ margin: 0 }}>Day by day</span>
                        <button className="tp-export" onClick={handleExport}>
                          Export itinerary →
                        </button>
                      </div>

                      {days.length > 0 ? (
                        <>
                          <div className="tp-days">
                            {visibleDays.map((d, i) => {
                              const chips = dayChips(`${d.title} ${d.body}`);
                              return (
                                <div key={d.num} className="tp-day">
                                  <div className={`tp-day-num ${i === 0 ? 'is-lead' : ''}`}>
                                    <span>DAY</span>
                                    <strong>{d.num}</strong>
                                  </div>
                                  <div className="tp-day-body">
                                    <div className="tp-day-title">{d.title}</div>
                                    <div className="tp-day-text">
                                      <ReactMarkdown>{d.body}</ReactMarkdown>
                                    </div>
                                    {chips.length > 0 && (
                                      <div className="tp-day-chips">
                                        {chips.map((c) => (
                                          <span key={c.label} className="tp-day-chip">
                                            {c.icon} {c.label}
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                          {hiddenCount > 0 && (
                            <button
                              className="tp-show-more"
                              onClick={() => setDaysExpanded((v) => !v)}
                            >
                              {daysExpanded
                                ? 'Show fewer days ↑'
                                : `Show ${hiddenCount} more day${hiddenCount === 1 ? '' : 's'} ↓`}
                            </button>
                          )}
                        </>
                      ) : (
                        <div className="tp-itinerary">
                          <ReactMarkdown>{plan}</ReactMarkdown>
                        </div>
                      )}
                    </>
                  )}
                </div>

                {/* ---------- RIGHT RAIL: weather / safety / news / vlogs ---------- */}
                <aside className="tp-rail-cards">
                  <div className="tp-info-card">
                    <div className="tp-info-head">
                      <span className="tp-metric-icon is-weather">☀</span>
                      <span className="tp-metric-label">Weather</span>
                    </div>
                    {weatherTemp ? (
                      <>
                        <div className="tp-weather-top">
                          <span className="tp-info-big">{weatherTemp}</span>
                          {weatherSummary && (
                            <span className="tp-weather-summary">{weatherSummary}</span>
                          )}
                        </div>
                        {weatherDays.length > 0 && (
                          <div className="tp-weather-strip">
                            {weatherDays.map((d, i) => (
                              <span key={i}>
                                <span className="tp-weather-day">{d.label}</span> {d.high}
                              </span>
                            ))}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="tp-info-body">
                        {sections.weather?.forecast || 'No forecast available.'}
                      </div>
                    )}
                  </div>

                  <div className="tp-info-card">
                    <div className="tp-info-head">
                      <span className="tp-metric-icon is-safety">🛡</span>
                      <span className="tp-metric-label">Safety</span>
                    </div>
                    <div className="tp-info-row">
                      <span className={`tp-risk ${riskClass}`}>
                        {sections.safety?.risk_level || 'Unknown'}
                      </span>
                    </div>
                    {sections.safety?.permits_required && (
                      <div className="tp-info-body">{sections.safety.permits_required}</div>
                    )}
                    {sections.safety?.latest_intel && (
                      <div className="tp-info-body">{sections.safety.latest_intel}</div>
                    )}
                  </div>

                  {newsItems.length > 0 && (
                    <div className="tp-info-card">
                      <div className="tp-info-head">
                        <span className="tp-metric-icon is-news">📰</span>
                        <span className="tp-metric-label">Local news</span>
                      </div>
                      <div className="tp-news-list">
                        {newsItems.map((n, i) => (
                          <div key={i} className="tp-news-item">
                            {n.link ? (
                              <a href={n.link} target="_blank" rel="noopener noreferrer">
                                {n.title}
                              </a>
                            ) : (
                              <span className="tp-news-title">{n.title}</span>
                            )}
                            {n.snippet && <div className="tp-news-snippet">{n.snippet}</div>}
                            {n.source && <div className="tp-news-source">{n.source}</div>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {vlogList.length > 0 && (
                    <div className="tp-info-card">
                      <div className="tp-info-head">
                        <span className="tp-metric-icon is-vlog">🎥</span>
                        <span className="tp-metric-label">Travel vlogs</span>
                      </div>
                      <div className="tp-vlog-list">
                        {vlogList.map((v, i) => (
                          <a
                            key={i}
                            className="tp-vlog-item"
                            href={v.link}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <span
                              className="tp-vlog-thumb"
                              style={v.thumb ? { backgroundImage: `url(${v.thumb})` } : undefined}
                            >
                              ▶
                            </span>
                            <span className="tp-vlog-title">{v.title}</span>
                          </a>
                        ))}
                      </div>
                    </div>
                  )}
                </aside>
              </div>

              {/* Selections summary kept below the fold as a reference table */}
              {Object.keys(selections).length > 0 && (
                <>
                  <p className="tp-section-label" style={{ marginTop: 28 }}>What you selected</p>
                  <div className="tp-table-wrap">
                    <table className="tp-table">
                      <thead>
                        <tr>
                          <th style={{ width: 120 }}>Section</th>
                          <th>Choice</th>
                          <th style={{ width: 80 }}>Tier</th>
                          <th style={{ width: 110 }}>Cost</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(selections).map(([name, opt]) => (
                          <tr key={name}>
                            <td style={{ textTransform: 'capitalize' }}>{name}</td>
                            <td>
                              {opt.label}
                              {opt.mode ? ` · ${opt.mode}` : ''}
                              {opt.detail && <div className="tp-table-note">{opt.detail}</div>}
                              {opt.legs?.length > 1 && (
                                <ol className="tp-legs">
                                  {opt.legs.map((leg, i) => (
                                    <li key={i}>
                                      <span className="tp-leg-route">
                                        {leg.from_place} → {leg.to_place}
                                      </span>
                                      <span className="tp-leg-cost">{leg.cost}</span>
                                      <span className="tp-leg-mode">{leg.mode}</span>
                                    </li>
                                  ))}
                                </ol>
                              )}
                            </td>
                            <td>
                              {opt.tier && (
                                <span className={`tp-option-tier tier-${opt.tier.toLowerCase()}`}>
                                  {opt.tier}
                                </span>
                              )}
                            </td>
                            <td className="tp-table-cost">{opt.cost}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {!busy && graphState?.messages?.length > 0 && (
            <details className="tp-memory" style={{ marginTop: 32 }}>
              <summary>Conversation · {graphState.messages.length} turns</summary>
              <ul className="tp-memory-list">
                {graphState.messages.map((m, i) => (
                  <li key={i} className={`tp-memory-item role-${m.role}`}>
                    <span className="tp-memory-role">{m.role}</span>
                    <span>{m.content}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </div>
  );
}
