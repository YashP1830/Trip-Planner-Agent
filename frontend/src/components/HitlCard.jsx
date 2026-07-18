import React, { useState } from 'react';

/**
 * Renders whatever the graph is currently asking for.
 *
 * The backend sends two shapes of interrupt:
 *   - plain string options (region / terrain / budget)
 *   - rich option objects (transport, stay, food, activities) carrying
 *     label, detail, cost, tier and sometimes mode
 * Rather than branching in the planner, both are normalised here.
 */
const AGENT_PICK = '__AGENT_PICK__';

const STEP_ICON = {
  hitl_region_prompt: '📍',
  hitl_terrain_prompt: '🏔️',
  hitl_budget_prompt: '💳',
  hitl_transport_prompt: '🚆',
  hitl_accommodation_prompt: '🏨',
  hitl_food_prompt: '🍜',
  hitl_activities_prompt: '🎒',
};

const TIER_CLASS = { Low: 'tier-low', Mid: 'tier-mid', High: 'tier-high' };

export default function HitlCard({ interrupt, onSubmit, disabled }) {
  const [text, setText] = useState('');
  if (!interrupt) return null;

  const { step, title, question, options = [], allow_free_text, allow_agent_pick } = interrupt;
  const isCards = interrupt.kind === 'option_cards';

  const submit = (value) => {
    if (disabled) return;
    onSubmit(value);
    setText('');
  };

  return (
    <div className="tp-hitl-card fade-in">
      <div className="tp-hitl-icon">{STEP_ICON[step] || '❓'}</div>
      <div className="tp-hitl-content" style={{ width: '100%' }}>
        <h4>{title || 'Your input is needed'}</h4>
        <p>{question}</p>

        {isCards ? (
          <div className="tp-option-grid">
            {options.map((opt, i) => (
              <button
                key={`${opt.label}-${i}`}
                className="tp-option-card"
                onClick={() => submit(opt.label)}
                disabled={disabled}
              >
                <div className="tp-option-head">
                  <span className="tp-option-label">{opt.label}</span>
                  {opt.tier && (
                    <span className={`tp-option-tier ${TIER_CLASS[opt.tier] || ''}`}>
                      {opt.tier}
                    </span>
                  )}
                </div>
                {opt.mode && <span className="tp-option-mode">{opt.mode}</span>}
                <p className="tp-option-detail">{opt.detail}</p>
                <span className="tp-option-cost">{opt.cost}</span>
                {/* Derived from the user's own tier history server-side, so it
                    is a factual claim about them rather than generated prose. */}
                {opt.fit_note && (
                  <span className="tp-option-fit">✓ {opt.fit_note}</span>
                )}
              </button>
            ))}
          </div>
        ) : (
          options.length > 0 && (
            <div className="tp-budget-selector-grid">
              {options.map((opt) => (
                <button
                  key={opt}
                  onClick={() => submit(opt)}
                  disabled={disabled}
                  className={`tp-tier-select-btn ${
                    opt === 'Custom' ? 'tier-btn-custom' : 'tier-btn-standard'
                  }`}
                >
                  <span>{opt}</span>
                </button>
              ))}
            </div>
          )
        )}

        {allow_free_text && (
          <div className="tp-hitl-row">
            <input
              className="tp-input"
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && text.trim() && submit(text.trim())}
              placeholder="Or type your own…"
              disabled={disabled}
            />
            <button
              className="tp-btn tp-btn-primary"
              onClick={() => text.trim() && submit(text.trim())}
              disabled={disabled}
            >
              Confirm
            </button>
          </div>
        )}

        {allow_agent_pick && (
          <button
            className="tp-agent-pick"
            onClick={() => submit(AGENT_PICK)}
            disabled={disabled}
          >
            ✨ Let the agent choose for me
          </button>
        )}
      </div>
    </div>
  );
}
