import React, { useState, useEffect } from "react";
import "../App.css";
import { useTripStore } from "../store/useTripStore";
import AgentTrace from "./AgentTrace";
import HitlCard from "./HitlCard";
import ReactMarkdown from "react-markdown";

// Handles watch?v=, youtu.be/, /embed/ and /shorts/ links.
const extractYouTubeId = (url) => {
  if (typeof url !== "string") return null;
  const re =
    /(?:youtu\.be\/|\/embed\/|\/shorts\/|\/v\/|watch\?v=|&v=)([A-Za-z0-9_-]{11})/;
  const match = url.match(re);
  return match ? match[1] : null;
};

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
// Current year plus the next two — nobody plans a trip four years out, and a
// longer list makes the dropdown worse.
const YEARS = Array.from({ length: 3 }, (_, i) => String(new Date().getFullYear() + i));

export default function Planner({ onBack }) {
  const {
    graphState,
    loading,
    isStreaming,
    error,
    activeStepId,
    streamingText,
    pendingInterrupt,
    threadId,
    initiateTrip,
    submitIntervention,
    resetStore,
  } = useTripStore();

  const [form, setForm] = useState({
    place: "",
    num_people: 1,
    days: 3,
    month: "",
    year: String(new Date().getFullYear()),
  });

  // Navigation is owned by App now: the dashboard decides whether we arrive
  // here with a rehydrated thread or a blank slate, so the planner no longer
  // restores anything on mount.

  const handleStart = (e) => {
    e.preventDefault();
    // Collapse the month/year pair into the single string the graph and every
    // downstream prompt expect ("December 2026"). Empty month => unspecified.
    const { month, year, ...rest } = form;
    initiateTrip({
      ...rest,
      time_of_year: month ? `${month} ${year}`.trim() : "",
    });
  };

  const handleHitlSubmit = (value) => {
    if (!value) return;
    submitIntervention(value);
  };

  const sectionsMap =
    graphState?.sections?.reduce((acc, item) => {
      acc[item.tool_name] = item.output;
      return acc;
    }, {}) || {};

  const isAborted = graphState?.trip_possible === "no";
  const isComplete = graphState?.current_step === "completed";
  const busy = loading || isStreaming;

  // Show the setup form only when there is genuinely nothing in flight.
  const showSetupForm = !graphState && !busy && !pendingInterrupt && !threadId;
  const showTrace = busy || (graphState && !isComplete && !isAborted) || !!pendingInterrupt;

  const currentTraceId = isComplete
    ? "completed"
    : pendingInterrupt?.step || activeStepId || graphState?.current_step || (busy ? "router" : null);


  return (
    <div className="tp-root">
      <div className="tp-shell">
        <header className="tp-header">
          <div className="tp-title-group">
            <button className="tp-back-link" onClick={onBack}>
              ← Dashboard
            </button>
            <h1>Trip Blueprint Engine</h1>
            <p className="tp-subheading">
              LangGraph automated pipelines accompanied by runtime human checkpoints
            </p>
          </div>
          <div className="tp-badge-wrapper">
            <span
              className={`tp-status-chip ${busy ? "is-loading" : graphState ? "is-idle" : "is-ready"}`}
            >
              {busy ? "○ running" : graphState ? "○ instance idle" : "○ system ready"}
            </span>
          </div>
        </header>

        {error && (
          <div className="tp-error">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
              <line x1="12" y1="9" x2="12" y2="13"></line>
              <line x1="12" y1="17" x2="12.01" y2="17"></line>
            </svg>
            <span>
              <strong>Runtime Alert:</strong> {error}
            </span>
          </div>
        )}

        <div className={`tp-grid ${showTrace ? "has-trace" : "full-width"}`}>
          <main className="tp-main">
            {/* Setup form */}
            {showSetupForm && (
              <div className="tp-panel fade-in">
                <div className="tp-panel-header">
                  <h3>Configure Your Expedition</h3>
                  <p>Declare details to invoke real-time tool research paths.</p>
                </div>
                <form onSubmit={handleStart} className="tp-form-layout">
                  <div className="tp-field">
                    <label>Target Destination</label>
                    <input
                      className="tp-input"
                      type="text"
                      placeholder="e.g., Paris, Tokyo, Himalayas…"
                      value={form.place}
                      onChange={(e) => setForm({ ...form, place: e.target.value })}
                      required
                    />
                  </div>
                  <div className="tp-row">
                    <div className="tp-field">
                      <label>Explorers Count</label>
                      <input
                        className="tp-input"
                        type="number"
                        min="1"
                        value={form.num_people}
                        onChange={(e) =>
                          setForm({ ...form, num_people: parseInt(e.target.value) || 1 })
                        }
                      />
                    </div>
                    <div className="tp-field">
                      <label>Duration (Days)</label>
                      <input
                        className="tp-input"
                        type="number"
                        min="1"
                        value={form.days}
                        onChange={(e) =>
                          setForm({ ...form, days: parseInt(e.target.value) || 1 })
                        }
                      />
                    </div>
                  </div>
                  <div className="tp-row">
                    <div className="tp-field">
                      <label>Time of Year</label>
                      <select
                        className="tp-input"
                        value={form.month}
                        onChange={(e) => setForm({ ...form, month: e.target.value })}
                      >
                        <option value="">Flexible / not sure</option>
                        {MONTHS.map((m) => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                    </div>
                    <div className="tp-field">
                      <label>Year</label>
                      <select
                        className="tp-input"
                        value={form.year}
                        onChange={(e) => setForm({ ...form, year: e.target.value })}
                        disabled={!form.month}
                      >
                        {YEARS.map((y) => (
                          <option key={y} value={y}>{y}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <button type="submit" className="tp-btn tp-btn-primary" disabled={busy}>
                    Compile Strategic Plan
                  </button>
                </form>
              </div>
            )}

            {/* Live streaming panel — previously streamingText was collected but
                never rendered anywhere. */}
            {busy && (
              <div className="tp-loading-panel">
                <div className="tp-spinner"></div>
                <p>Allocating graph resources and executing the agent pipeline…</p>
                {streamingText && (
                  <pre className="tp-stream-text">{streamingText.slice(-1200)}</pre>
                )}
              </div>
            )}

            {/* HITL — all prompt shapes handled by one component */}
            {!busy && pendingInterrupt && (
              <HitlCard
                interrupt={pendingInterrupt}
                onSubmit={handleHitlSubmit}
                disabled={busy}
              />
            )}

            {/* Choices made so far, visible while the plan is still forming */}
            {!busy && Object.keys(graphState?.selections || {}).length > 0 && !isComplete && (
              <div className="tp-selections-panel">
                <h4 className="tp-section-title">Your choices so far</h4>
                <ul className="tp-selections-list">
                  {Object.entries(graphState.selections).map(([name, opt]) => (
                    <li key={name}>
                      <span className="tp-sel-name">{name}</span>
                      <span className="tp-sel-label">{opt.label}</span>
                      <span className="tp-sel-cost">{opt.cost}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Conversation memory for this thread */}
            {!busy && graphState?.messages?.length > 0 && (
              <details className="tp-memory-panel">
                <summary>Thread memory · {graphState.messages.length} turns</summary>
                <ul className="tp-memory-list">
                  {graphState.messages.map((m, i) => (
                    <li key={i} className={`tp-memory-item role-${m.role}`}>
                      <span className="tp-memory-role">{m.role}</span>
                      <span className="tp-memory-text">{m.content}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}

            {graphState && !busy && (
              <div className="tp-workspace">
                {isAborted && (
                  <div className="tp-abort-card fade-in">
                    <div className="tp-abort-banner">✕ Route Assessment Rejected</div>
                    <div className="tp-abort-body">
                      <p>{graphState.reason}</p>
                      <button className="tp-btn tp-btn-secondary" onClick={resetStore}>
                        Restart Session
                      </button>
                    </div>
                  </div>
                )}

                {isComplete && (
                  <div className="tp-results-view fade-in">
                    <div className="tp-results-header-block">
                      <div>
                        <h2>{graphState.place}</h2>
                        <span className="tp-geo-tag">
                          {graphState.region || "Identified bounds"} ·{" "}
                          {graphState.terrain || "Standard landscape"}
                        </span>
                      </div>
                      <button className="tp-btn tp-btn-secondary" onClick={resetStore}>
                        Plan Another Trip
                      </button>
                    </div>

                    {sectionsMap.media?.image_url && (
                      <div className="tp-hero-wrapper">
                        <img
                          className="tp-hero-image"
                          src={sectionsMap.media.image_url}
                          alt={`View of ${graphState.place}`}
                        />
                        <div className="tp-hero-overlay"></div>
                      </div>
                    )}

                    <div className="tp-dashboard-row">
                      <div className="tp-dashboard-card metric-weather">
                        <div className="tp-card-header-icon">
                          <h5>Live Weather Outlook</h5>
                          <span className="tp-icon-emoji" title="Weather">🌤️</span>
                        </div>
                        <div className="tp-card-content">
                          <p className="tp-weather-text">
                            {sectionsMap.weather?.forecast || "Metrics cached."}
                          </p>
                        </div>
                      </div>

                      {graphState.budget_choice !== "Custom" && (
                        <div className="tp-dashboard-card metric-budget">
                          <div className="tp-card-header-icon">
                            <h5 style={{ color: "var(--accent-green)" }}>Estimated Trip Cost</h5>
                            <span className="tp-icon-emoji" title="Budget">💳</span>
                          </div>
                          <div className="tp-card-content tp-cost-breakdown">
                            <div className="tp-cost-row">
                              <span className="tp-cost-label">Transit:</span>
                              <span className="tp-cost-value">
                                {sectionsMap.transportation?.estimated_cost || "N/A"}
                              </span>
                            </div>
                            <div className="tp-cost-row">
                              <span className="tp-cost-label">Lodging:</span>
                              <span className="tp-cost-value">
                                {sectionsMap.accommodation?.estimated_cost_per_night || "N/A"}
                              </span>
                            </div>
                            <div className="tp-cost-divider"></div>
                            <p className="tp-cost-disclaimer">
                              *Lodging rate is per night (Total: {graphState.days} days)
                            </p>
                          </div>
                        </div>
                      )}

                      <div className="tp-dashboard-card metric-safety">
                        <div className="tp-card-header-icon">
                          <h5>Security &amp; Clearances</h5>
                          <span className="tp-icon-emoji" title="Security">🛡️</span>
                        </div>
                        <div className="tp-card-content tp-safety-breakdown">
                          <div className="tp-safety-row">
                            <span className="tp-safety-label">Status:</span>
                            <span
                              className="tp-safety-value"
                              style={{
                                color: sectionsMap.safety?.risk_level
                                  ?.toLowerCase()
                                  .includes("high")
                                  ? "var(--accent-red)"
                                  : "var(--text-primary)",
                              }}
                            >
                              {sectionsMap.safety?.risk_level || "Data unavailable"}
                            </span>
                          </div>
                          <div className="tp-safety-row tp-permit-sub">
                            <span className="tp-safety-label">Permits:</span>
                            <span className="tp-safety-value">
                              {sectionsMap.safety?.permits_required || "Unknown"}
                            </span>
                          </div>
                        </div>
                      </div>

                      {sectionsMap.vlogs?.vlog_links?.length > 0 && (
                        <div className="tp-dashboard-card metric-vlogs">
                          <div className="tp-card-header-icon">
                            <h5>Curated Video Logs</h5>
                            <span className="tp-icon-emoji" title="Videos">🎥</span>
                          </div>
                          <div className="tp-card-content">
                            <div className="tp-vlog-grid">
                              {sectionsMap.vlogs.vlog_links.map((link, idx) => {
                                const videoId = extractYouTubeId(link);
                                if (!videoId) return null;
                                return (
                                  <div key={idx} className="tp-iframe-container">
                                    <iframe
                                      src={`https://www.youtube.com/embed/${videoId}?rel=0`}
                                      title={`Travel Vlog ${idx + 1}`}
                                      frameBorder="0"
                                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                                      allowFullScreen
                                    ></iframe>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      )}

                      {sectionsMap.news?.latest_news?.length > 0 && (
                        <div className="tp-dashboard-card metric-news">
                          <div className="tp-card-header-icon">
                            <h5>Real-Time Context</h5>
                            <span className="tp-icon-emoji" title="News">📰</span>
                          </div>
                          <div className="tp-card-content">
                            <ul className="tp-news-bullet-list">
                              {sectionsMap.news.latest_news.map((snippet, idx) => (
                                <li key={idx}>
                                  <span className="tp-bullet-icon">⚡</span>
                                  <span>
                                    {snippet.length > 90 ? `${snippet.substring(0, 90)}…` : snippet}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Phase 3: every budget now produces ONE itinerary built
                        from the traveller's own picks. The old three-column
                        Custom matrix is gone — under "Custom" the user mixes
                        tiers per section instead of choosing a whole plan. */}
                    <div className="tp-single-tier-view">
                      <h4 className="tp-section-title">
                        Your selections
                        {graphState.time_of_year ? ` · ${graphState.time_of_year}` : ""}
                      </h4>
                      <div className="tp-table-wrapper">
                        <table className="tp-table">
                          <thead>
                            <tr>
                              <th>Section</th>
                              <th>Your choice</th>
                              <th>Tier</th>
                              <th>Cost</th>
                            </tr>
                          </thead>
                          <tbody>
                            {Object.entries(graphState.selections || {}).map(
                              ([name, opt]) => (
                                <tr key={name}>
                                  <td><strong>{name[0].toUpperCase() + name.slice(1)}</strong></td>
                                  <td>
                                    {opt.label}
                                    {opt.mode ? ` · ${opt.mode}` : ""}
                                    <div className="tp-sel-detail">{opt.detail}</div>
                                  </td>
                                  <td>
                                    <span className={`tp-option-tier tier-${(opt.tier || "").toLowerCase()}`}>
                                      {opt.tier}
                                    </span>
                                  </td>
                                  <td>
                                    <span className="tp-table-cost-tag">{opt.cost}</span>
                                  </td>
                                </tr>
                              ),
                            )}
                          </tbody>
                        </table>
                      </div>

                      {sectionsMap.itinerary?.plan && (
                        <div className="tp-itinerary-output-panel">
                          <h4>Day-by-Day Strategic Schedule Blueprint</h4>
                          <div className="tp-markdown-content">
                            <ReactMarkdown>{sectionsMap.itinerary.plan}</ReactMarkdown>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </main>

          {showTrace && (
            <aside className="tp-sidebar fade-in">
              <AgentTrace activeId={currentTraceId} isAborted={isAborted} />
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
