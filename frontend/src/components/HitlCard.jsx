import React, { useState } from 'react';

/**
 * The decision card from wireframe 1d.
 *
 * Two interrupt shapes arrive from the graph and are normalised here rather
 * than in the planner: plain string options (region / terrain / budget) and
 * rich option objects (transport, stay, food, activities).
 */
const AGENT_PICK = '__AGENT_PICK__';

// Per-step glyph for the decision-card header (wireframe 3e).
const STEP_ICON = {
  hitl_terrain_prompt: '🏔',
  hitl_region_prompt: '📍',
  hitl_budget_prompt: '💳',
  hitl_transport_prompt: '✈',
  hitl_accommodation_prompt: '🏨',
  hitl_food_prompt: '🍜',
  hitl_activities_prompt: '🎒',
};

export default function HitlCard({ interrupt, onSubmit, disabled }) {
  const [text, setText] = useState('');
  if (!interrupt) return null;

  const {
    step, title, question, options = [], allow_free_text, allow_agent_pick, kind,
  } = interrupt;
  const isCards = kind === 'option_cards';

  const submit = (value) => {
    if (disabled) return;
    onSubmit(value);
    setText('');
  };

  return (
    <div className="tp-decision fade-in">
      <div className="tp-decision-head">
        <div className="tp-decision-mark">{STEP_ICON[step] || ''}</div>
        <span className="tp-decision-title">{title || 'Your input is needed'}</span>
      </div>
      <p className="tp-decision-sub">{question}</p>

      <div className="tp-options">
        {isCards
          ? options.map((opt, i) => (
              <button
                key={`${opt.label}-${i}`}
                // Options arrive best-first, and agent-pick takes the first —
                // so the lead option is the recommended one (wireframe 3e).
                className={`tp-option ${i === 0 ? 'is-recommended' : ''}`}
                onClick={() => submit(opt.label)}
                disabled={disabled}
              >
                {opt.tier && (
                  <span className={`tp-option-tier tier-${opt.tier.toLowerCase()}`}>
                    {opt.tier.toUpperCase()}
                    {i === 0 ? ' · RECOMMENDED' : ''}
                  </span>
                )}
                <span className="tp-option-label">{opt.label}</span>
                {opt.mode && <span className="tp-option-mode">{opt.mode}</span>}
                <p className="tp-option-detail">{opt.detail}</p>

                {/* Multi-leg journeys list every hop, so the origin→hub leg and
                    its cost stay visible instead of vanishing into a total. */}
                {opt.legs?.length > 1 && (
                  <ol className="tp-legs">
                    {opt.legs.map((leg, j) => (
                      <li key={j}>
                        <span className="tp-leg-route">
                          {leg.from_place} → {leg.to_place}
                        </span>
                        <span className="tp-leg-cost">{leg.cost}</span>
                        <span className="tp-leg-mode">{leg.mode}</span>
                        {leg.duration && <span className="tp-leg-time">{leg.duration}</span>}
                      </li>
                    ))}
                  </ol>
                )}

                <span className="tp-option-cost">
                  {opt.legs?.length > 1 ? `Total ${opt.cost}` : opt.cost}
                </span>

                {/* Computed server-side from the user's own tier history — a
                    factual claim about them, never generated prose. */}
                {opt.fit_note && <span className="tp-option-fit">✓ {opt.fit_note}</span>}
              </button>
            ))
          : options.map((opt) => (
              <button
                key={opt}
                className="tp-option"
                onClick={() => submit(opt)}
                disabled={disabled}
              >
                <span className="tp-option-label">{opt}</span>
              </button>
            ))}
      </div>

      {allow_free_text && (
        <div className="tp-row" style={{ marginTop: 12 }}>
          <input
            className="tp-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && text.trim() && submit(text.trim())}
            placeholder="Or type your own…"
            disabled={disabled}
          />
          <button
            className="tp-btn tp-btn-ghost"
            onClick={() => text.trim() && submit(text.trim())}
            disabled={disabled}
            style={{ width: 'auto', flex: '0 0 auto' }}
          >
            Confirm
          </button>
        </div>
      )}

      {allow_agent_pick && (
        <button className="tp-agent-pick" onClick={() => submit(AGENT_PICK)} disabled={disabled}>
          Let the agent choose for me →
        </button>
      )}
    </div>
  );
}
