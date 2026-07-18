import React from 'react';

export const PIPELINE = [
  { id: 'router', label: 'Route intent', desc: 'Reading destination, party size, season & duration' },
  { id: 'hitl_terrain_prompt', label: 'Resolve terrain', desc: 'Mapping a terrain profile to a region' },
  { id: 'hitl_region_prompt', label: 'Resolve location', desc: 'Disambiguating a broad region into an exact place' },
  { id: 'feasibility_check', label: 'Feasibility check', desc: 'Validating the route is actually possible' },
  { id: 'hitl_budget_prompt', label: 'Select budget tier', desc: 'Waiting on Low / Mid / High / Custom' },
  { id: 'researching', label: 'Live research', desc: 'Weather · Safety · News · Media' },
  { id: 'hitl_transport_prompt', label: 'Choose transport', desc: 'Picking how you travel and get around' },
  { id: 'hitl_accommodation_prompt', label: 'Choose stay', desc: 'Picking where you sleep' },
  { id: 'hitl_food_prompt', label: 'Choose dining', desc: 'Picking how you eat' },
  { id: 'hitl_activities_prompt', label: 'Choose experiences', desc: 'Picking what the trip is built around' },
  { id: 'synthesizing', label: 'Draft itinerary', desc: 'Composing the plan from your choices' },
  { id: 'completed', label: 'Blueprint ready', desc: 'Final expedition layout assembled' },
];

export default function AgentTrace({ activeId, isAborted }) {
  const activeIndex = PIPELINE.findIndex((s) => s.id === activeId);

  return (
    <div className="tp-trace tp-panel" aria-label="Agent processing trace">
      <div className="tp-trace-head">
        <span className="tp-pulse-dot" />
        <h4 style={{ margin: 0, fontSize: '14px', color: '#f3f4f6' }}>Agent Trace Pipeline</h4>
      </div>
      
      <ol className="tp-trace-list">
        {PIPELINE.map((step, i) => {
          let state = 'pending';
          if (isAborted && i === Math.max(activeIndex, 0)) state = 'aborted';
          else if (activeIndex === -1) state = 'pending';
          else if (i < activeIndex) state = 'done';
          else if (i === activeIndex) state = 'active';

          return (
            <li key={step.id} className={`tp-trace-node is-${state}`}>
              <div className="tp-trace-indicator"></div>
              <div className="tp-trace-content">
                <div className="tp-trace-label">{step.label}</div>
                <div className="tp-trace-desc">{step.desc}</div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}