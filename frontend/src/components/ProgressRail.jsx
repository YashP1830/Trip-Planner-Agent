import React from 'react';

/**
 * Horizontal run progress (wireframe 1d/3e), now with an icon per stage.
 *
 * The graph has ~12 distinct steps but the rail shows 7. Early steps (routing,
 * disambiguation, feasibility, research) collapse into one "Route" stage —
 * they're mostly automatic, and a dot per internal step would imply the user
 * has something to do at every one. The remaining stages are exactly the ones
 * that pause for a decision, plus the final synthesis.
 */
export const STAGES = [
  { id: 'route', label: 'Route', icon: '🧭', steps: ['router', 'hitl_terrain_prompt', 'hitl_region_prompt', 'feasibility_check', 'researching'] },
  { id: 'budget', label: 'Budget', icon: '💳', steps: ['hitl_budget_prompt'] },
  { id: 'transport', label: 'Transport', icon: '✈️', steps: ['hitl_transport_prompt'] },
  { id: 'stay', label: 'Stay', icon: '🏨', steps: ['hitl_accommodation_prompt'] },
  { id: 'food', label: 'Food', icon: '🍜', steps: ['hitl_food_prompt'] },
  { id: 'todo', label: 'Things to do', icon: '🎒', steps: ['hitl_activities_prompt'] },
  { id: 'plan', label: 'Itinerary', icon: '🗺️', steps: ['synthesizing', 'completed'] },
];

function stageIndexFor(stepId) {
  if (!stepId) return -1;
  return STAGES.findIndex((s) => s.steps.includes(stepId));
}

export default function ProgressRail({ activeId, isAborted }) {
  const active = stageIndexFor(activeId);
  const done = activeId === 'completed';

  return (
    <div className="tp-rail" aria-label="Trip planning progress">
      {STAGES.map((stage, i) => {
        let state = 'pending';
        if (done) state = 'done';
        else if (active === -1) state = 'pending';
        else if (i < active) state = 'done';
        else if (i === active) state = isAborted ? 'aborted' : 'active';

        return (
          <React.Fragment key={stage.id}>
            {i > 0 && (
              <div className={`tp-rail-line ${i <= active || done ? 'is-done' : ''}`} />
            )}
            <div className={`tp-rail-step is-${state}`}>
              <div className="tp-rail-node" aria-hidden="true">
                <span className="tp-rail-icon">{stage.icon}</span>
              </div>
              <div className="tp-rail-label">{stage.label}</div>
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
}
