// ---------------------------------------------------------------------------
// Currency detection + conversion for the budget summary.
//
// The agent quotes each section (transport, hotel, food…) in whatever currency
// is natural for it, so a single trip can mix ₹, $, € and so on. Adding those
// raw numbers is wrong. This module detects each amount's currency and converts
// everything to one target currency before it's summed.
//
// Rates are fetched once from a free, key-less, CORS-enabled endpoint and cached
// in localStorage for 12h. If the network call fails we fall back to a rough
// static table — the budget is an estimate, so an approximate rate still beats
// adding mismatched currencies.
// ---------------------------------------------------------------------------

// Symbol / word → ISO code. Order matters: test the unambiguous symbols before
// the '$' catch-all (many currencies use a dollar sign, but USD is the default).
const MATCHERS = [
  [/₹|\bINR\b|\brs\.?\b|rupee/i, 'INR'],
  [/€|\bEUR\b|\beuro/i, 'EUR'],
  [/£|\bGBP\b|\bpound/i, 'GBP'],
  [/¥|\bJPY\b|\byen\b/i, 'JPY'],
  [/\$|\bUSD\b|\bdollar/i, 'USD'],
];

export const CODE_SYMBOL = { INR: '₹', USD: '$', EUR: '€', GBP: '£', JPY: '¥' };

// Approximate INR value of one unit of each currency — used until live rates
// load and whenever the fetch fails.
const FALLBACK_PER_INR = { INR: 1, USD: 83, EUR: 90, GBP: 106, JPY: 0.55 };

const LS_KEY = 'tp:fxRates';
const TTL_MS = 12 * 60 * 60 * 1000;

// Module-level rates, seeded from the fallback and hydrated from cache below.
let perInr = { ...FALLBACK_PER_INR };

try {
  const cached = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
  if (cached?.perInr) perInr = { ...FALLBACK_PER_INR, ...cached.perInr };
} catch {
  /* ignore malformed cache */
}

/** ISO code of the currency named in a cost string, or `fallback` if none. */
export function currencyCodeOf(text, fallback = null) {
  const s = String(text || '');
  for (const [re, code] of MATCHERS) if (re.test(s)) return code;
  return fallback;
}

/** Convert `amount` from one ISO code to another using the current rates. */
export function convert(amount, fromCode, toCode) {
  if (!amount || !fromCode || !toCode || fromCode === toCode) return amount || 0;
  const inr = amount * (perInr[fromCode] ?? FALLBACK_PER_INR[fromCode] ?? 1);
  return inr / (perInr[toCode] ?? FALLBACK_PER_INR[toCode] ?? 1);
}

/**
 * Refresh rates from the network (once per 12h). Resolves to true when the
 * in-memory rates changed, so the caller can trigger a re-render.
 */
export async function loadRates() {
  try {
    const cached = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
    if (cached?.perInr && Date.now() - cached.at < TTL_MS) {
      perInr = { ...FALLBACK_PER_INR, ...cached.perInr };
      return false; // cache still fresh, nothing new
    }
  } catch {
    /* ignore */
  }

  try {
    const res = await fetch('https://open.er-api.com/v6/latest/INR');
    const data = await res.json();
    // data.rates[X] = units of X per 1 INR → INR per unit of X = 1 / that.
    if (data?.result === 'success' && data.rates) {
      const next = { INR: 1 };
      for (const code of ['USD', 'EUR', 'GBP', 'JPY']) {
        if (data.rates[code]) next[code] = 1 / data.rates[code];
      }
      perInr = { ...FALLBACK_PER_INR, ...next };
      localStorage.setItem(LS_KEY, JSON.stringify({ at: Date.now(), perInr: next }));
      return true;
    }
  } catch {
    /* offline or blocked — keep the fallback/cached rates */
  }
  return false;
}
