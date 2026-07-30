import React, { useState } from 'react';

/**
 * The decision card from wireframe 1d.
 *
 * Two interrupt shapes arrive from the graph and are normalised here rather
 * than in the planner: plain string options (region / terrain / budget) and
 * rich option objects (transport, stay, food, activities). Activities set
 * `allow_multi`, letting the traveller pick several before confirming.
 */
const AGENT_PICK = '__AGENT_PICK__';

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
  const [picked, setPicked] = useState([]);
  if (!interrupt) return null;

  const {
    step, title, question, options = [],
    allow_free_text, allow_agent_pick, allow_multi, kind,
  } = interrupt;
  const isCards = kind === 'option_cards';

  const submit = (value) => {
    if (disabled) return;
    onSubmit(value);
    setText('');
    setPicked([]);
  };

  const toggle = (label) =>
    setPicked((p) => (p.includes(label) ? p.filter((l) => l !== label) : [...p, label]));

  return (
    <div className="tp-decision fade-in">
      <div className="tp-decision-head">
        <div className="tp-decision-mark">{STEP_ICON[step] || ''}</div>
        <span className="tp-decision-title">{title || 'Your input is needed'}</span>
      </div>
      <p className="tp-decision-sub">
        {question}
        {allow_multi && <span className="tp-multi-hint"> · pick as many as you like</span>}
      </p>

      <div className="tp-options">
        {isCards
          ? options.map((opt, i) => {
              const isSelected = allow_multi && picked.includes(opt.label);
              return (
                <button
                  key={`${opt.label}-${i}`}
                  // Options arrive best-first; agent-pick takes the first, so the
                  // lead option is the recommended one (single-select only).
                  className={`tp-option${
                    !allow_multi && i === 0 ? ' is-recommended' : ''
                  }${isSelected ? ' is-selected' : ''}`}
                  onClick={() => (allow_multi ? toggle(opt.label) : submit(opt.label))}
                  disabled={disabled}
                >
                  {opt.tier && (
                    <span className={`tp-option-tier tier-${opt.tier.toLowerCase()}`}>
                      {opt.tier.toUpperCase()}
                      {!allow_multi && i === 0 ? ' · RECOMMENDED' : ''}
                    </span>
                  )}
                  <span className="tp-option-label">
                    {allow_multi && <span className="tp-check">{isSelected ? '☑' : '☐'}</span>}
                    {opt.label}
                  </span>
                  {opt.mode && <span className="tp-option-mode">{opt.mode}</span>}
                  <p className="tp-option-detail">{opt.detail}</p>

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

                  {opt.fit_note && <span className="tp-option-fit">✓ {opt.fit_note}</span>}
                </button>
              );
            })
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

      {allow_multi && (
        <button
          className="tp-btn tp-btn-primary"
          style={{ marginTop: 14 }}
          disabled={disabled || picked.length === 0}
          onClick={() => submit(JSON.stringify(picked))}
        >
          {picked.length === 0
            ? 'Select at least one'
            : `Confirm ${picked.length} selection${picked.length === 1 ? '' : 's'}`}
        </button>
      )}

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
