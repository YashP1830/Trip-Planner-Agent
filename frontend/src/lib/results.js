// Helpers for the revamped results view (wireframe 4a).
import { currencyCodeOf, convert, CODE_SYMBOL } from './fx';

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
 *
 * Each section may be quoted in its own currency (the transport in ₹, the hotel
 * in $, …). Adding those raw would be nonsense, so every section is detected and
 * converted to a single target currency first: if the trip mixes currencies we
 * convert everything to rupees (the app's home currency); if it's all one
 * currency we keep it as-is and convert nothing.
 */
export function budgetBreakdown(selections, days) {
  const nights = Math.max((Number(days) || 1) - 1, 1);
  const sel = selections || {};

  // Raw amount + its own currency for each section, accommodation expanded to
  // the whole stay when it's quoted per night.
  const raw = {
    transport: { amount: parseAmount(sel.transport?.cost), code: currencyCodeOf(sel.transport?.cost) },
    stay: (() => {
      const a = parseAmount(sel.accommodation?.cost);
      const perNight = /night/i.test(sel.accommodation?.cost || '');
      return { amount: perNight ? a * nights : a, code: currencyCodeOf(sel.accommodation?.cost), perNight };
    })(),
    food: { amount: parseAmount(sel.food?.cost), code: currencyCodeOf(sel.food?.cost) },
    activities: { amount: parseAmount(sel.activities?.cost), code: currencyCodeOf(sel.activities?.cost) },
  };

  // Which currencies actually appear (ignoring blank/zero lines).
  const codes = [...new Set(
    Object.values(raw).filter((r) => r.amount > 0 && r.code).map((r) => r.code),
  )];
  const mixed = codes.length > 1;
  // Mixed → rupees; single currency → that currency; nothing detected → $.
  const target = mixed ? 'INR' : (codes[0] || 'USD');

  const c = (r) => convert(r.amount, r.code || target, target);

  const transport = c(raw.transport);
  const stay = c(raw.stay);
  const food = c(raw.food) + c(raw.activities);

  const total = transport + stay + food;
  const pct = (v) => (total > 0 ? Math.round((v / total) * 100) : 0);

  return {
    total,
    nights,
    symbol: CODE_SYMBOL[target] || '$',
    targetCode: target,
    converted: mixed,        // true when we had to convert mixed currencies
    stayPerNight: raw.stay.perNight,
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
// Keyword → chip. Order matters (first match per keyword wins); we surface up
// to three per day. Derived from the day's own text since the model doesn't
// emit structured tags — purely descriptive, never load-bearing.
const CHIP_RULES = [
  [/\b(arriv|check[\s-]?in|land|depart|transfer|travel day)\b/i, '🏨', 'Travel'],
  [/\b(temple|shrine|torii|palace|fort|museum|heritage|monument|cathedral|church)\b/i, '⛩', 'Sightseeing'],
  [/\b(food|eat|dining|lunch|dinner|breakfast|cuisine|street food|restaurant|izakaya|cafe)\b/i, '🍜', 'Food'],
  [/\b(market|bazaar|shopping|shop|souk)\b/i, '🛍', 'Market'],
  [/\b(hike|trek|trail|summit|climb)\b/i, '🥾', 'Hiking'],
  [/\b(beach|coast|shore|island|snorkel|dive)\b/i, '🏖', 'Beach'],
  [/\b(cruise|boat|ferry|kayak|river|canal)\b/i, '🚣', 'Cruise'],
  [/\b(garden|grove|park|forest|lake|nature|valley|waterfall)\b/i, '🌿', 'Nature'],
  [/\b(walk|stroll|wander|old town|promenade)\b/i, '🚶', 'Walking'],
  [/\b(night|bar|club|pub|live music)\b/i, '🌙', 'Nightlife'],
  [/\b(spa|onsen|relax|rest|leisure)\b/i, '💆', 'Relax'],
];

export function dayChips(text) {
  const seen = new Set();
  const chips = [];
  for (const [re, icon, label] of CHIP_RULES) {
    if (chips.length >= 3) break;
    if (re.test(text) && !seen.has(label)) {
      seen.add(label);
      chips.push({ icon, label });
    }
  }
  return chips;
}

/** Build a portable Markdown document of the whole trip for download. */
export function buildItineraryMarkdown(state, planText) {
  const s = state || {};
  const sel = s.selections || {};
  const b = budgetBreakdown(sel, s.days);
  const meta = [s.region, s.terrain, s.time_of_year].filter(Boolean).join(' · ');

  const lines = [
    `# ${s.place || 'Trip'} — itinerary`,
    meta,
    s.origin ? `Departing from ${s.origin}` : '',
    '',
    '## Budget summary',
    b.total > 0 ? `**Total est. ${fmtMoney(b.total, b.symbol)}**` : '',
    ...b.parts.filter((p) => p.value > 0).map((p) => `- ${p.label}: ${fmtMoney(p.value, b.symbol)}`),
    '',
    '## Your selections',
    ...Object.entries(sel).map(([name, o]) => {
      const cap = name.charAt(0).toUpperCase() + name.slice(1);
      const legs = (o.legs || []).length > 1
        ? o.legs.map((l) => `    - ${l.from_place} → ${l.to_place} by ${l.mode} (${l.cost})`).join('\n')
        : '';
      return `- **${cap}:** ${o.label}${o.tier ? ` — ${o.tier} tier` : ''} · ${o.cost}${legs ? '\n' + legs : ''}`;
    }),
    '',
    '## Day by day',
    (planText || '').trim(),
    '',
  ];
  return lines.filter((l) => l !== null && l !== undefined).join('\n');
}

/** Trigger a client-side file download. */
export function downloadFile(filename, content, type = 'text/markdown') {
  const blob = new Blob([content], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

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
