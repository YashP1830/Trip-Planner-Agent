// Helpers for the revamped results view (wireframe 4a).

/** First numeric value in a cost string ("$74/night" -> 74, "Total $430" -> 430). */
export function parseAmount(cost) {
  if (typeof cost !== 'string') return 0;
  const m = cost.replace(/,/g, '').match(/\d+(?:\.\d+)?/);
  return m ? parseFloat(m[0]) : 0;
}

/**
 * Sniff the currency the model actually quoted, so the budget card doesn't
 * slap a "$" on rupee amounts. Reads whatever symbol/word appears in the
 * selection cost strings; defaults to "$" only when nothing is found.
 */
export function detectCurrency(selections) {
  const blob = Object.values(selections || {})
    .map((o) => String(o?.cost || ''))
    .join(' ');
  if (/₹|\bINR\b|\brs\.?\b|rupee/i.test(blob)) return '₹';
  if (/€|\bEUR\b/i.test(blob)) return '€';
  if (/£|\bGBP\b/i.test(blob)) return '£';
  if (/¥|\bJPY\b/i.test(blob)) return '¥';
  return '$';
}

/**
 * Roll the four selections up into the three budget buckets the summary shows.
 *
 * Per-night accommodation is multiplied out by nights so the bar reflects the
 * real trip cost, not a nightly rate sitting next to whole-trip figures.
 */
export function budgetBreakdown(selections, days) {
  const nights = Math.max((Number(days) || 1) - 1, 1);
  const sel = selections || {};

  const transport = parseAmount(sel.transport?.cost);

  const stayRaw = parseAmount(sel.accommodation?.cost);
  const perNight = /night/i.test(sel.accommodation?.cost || '');
  const stay = perNight ? stayRaw * nights : stayRaw;

  const food = parseAmount(sel.food?.cost) + parseAmount(sel.activities?.cost);

  const total = transport + stay + food;
  const pct = (v) => (total > 0 ? Math.round((v / total) * 100) : 0);

  return {
    total,
    nights,
    symbol: detectCurrency(sel),
    stayPerNight: perNight,
    parts: [
      { key: 'transport', label: 'Transport', value: transport, pct: pct(transport), color: 'var(--accent)' },
      { key: 'stay', label: `Stay · ${nights} night${nights === 1 ? '' : 's'}`, value: stay, pct: pct(stay), color: 'var(--success)' },
      { key: 'food', label: 'Food & activities', value: food, pct: pct(food), color: 'var(--warning)' },
    ],
  };
}

export function fmtMoney(n, symbol = '$') {
  return `${symbol}${Math.round(n).toLocaleString()}`;
}

/**
 * Drop the trailing "Budget Summary" section the itinerary LLM appends.
 *
 * We render a proper budget card from the selection costs, so the model's
 * markdown pipe-table is a redundant (and uglier) duplicate. Cut everything
 * from a "Budget Summary" heading to the end. Also handled at the prompt level
 * for new trips — this covers itineraries already saved before that change.
 */
export function stripBudgetSection(plan) {
  if (typeof plan !== 'string') return plan;
  const m = plan.match(/\n[^\n]*budget\s+summary[^\n]*\n/i);
  return m ? plan.slice(0, m.index).trimEnd() : plan;
}

/**
 * Split an itinerary markdown string into day cards.
 *
 * Matches "### Day 1: Theme", "## Day 2 — Theme", "Day 3:", etc. Everything
 * up to the next day heading is that day's body. Returns [] when the plan has
 * no recognisable day headings, so the caller can fall back to raw markdown
 * rather than showing an empty timeline.
 */
export function parseDays(plan) {
  if (typeof plan !== 'string') return [];
  // Horizontal whitespace only around the title — a plain `\s*` would swallow
  // the trailing newline and pull the next line's text in as the theme.
  const re = /^[ \t]*#{0,4}[ \t]*Day[ \t]+(\d+)[ \t]*[:.—-]*[ \t]*([^\n\r]*)$/gim;
  const heads = [...plan.matchAll(re)];
  if (heads.length === 0) return [];

  return heads.map((h, i) => {
    const start = h.index + h[0].length;
    const end = i + 1 < heads.length ? heads[i + 1].index : plan.length;
    return {
      num: h[1],
      title: (h[2] || '').trim() || `Day ${h[1]}`,
      body: plan.slice(start, end).trim(),
    };
  });
}
