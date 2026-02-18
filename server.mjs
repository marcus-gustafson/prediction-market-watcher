import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.join(__dirname, "public");
const envPath = path.join(__dirname, ".env");

function loadEnvFile(filePath) {
  let content = "";
  try {
    content = readFileSync(filePath, "utf8");
  } catch {
    return;
  }

  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIdx).trim();
    if (!/^[A-Z0-9_]+$/.test(key)) {
      continue;
    }
    let value = trimmed.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile(envPath);

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "127.0.0.1";
const POLYMARKET_LIMIT = Number(process.env.POLYMARKET_LIMIT ?? 2000);
const POLYMARKET_PAGE_SIZE = Math.min(500, Math.max(1, Number(process.env.POLYMARKET_PAGE_SIZE ?? 500)));
const KALSHI_LIMIT = Number(process.env.KALSHI_LIMIT ?? process.env.KALHSI_LIMIT ?? 2000);
const POLYMARKET_POLL_MS = Number(process.env.POLYMARKET_POLL_MS ?? 8000);
const KALSHI_POLL_MS = Number(process.env.KALSHI_POLL_MS ?? 30000);
const CRYPTO_POLL_MS = Number(process.env.CRYPTO_POLL_MS ?? 3000);
const SEARCH_MAX_RESULTS = Math.max(10, Number(process.env.SEARCH_MAX_RESULTS ?? 150));
const SEARCH_POLYMARKET_SCAN_LIMIT = Math.max(
  500,
  Number(process.env.SEARCH_POLYMARKET_SCAN_LIMIT ?? 6000)
);
const SEARCH_KALSHI_SCAN_LIMIT = Math.max(500, Number(process.env.SEARCH_KALSHI_SCAN_LIMIT ?? 4000));
const STALE_MARKET_GRACE_MS = Math.max(0, Number(process.env.STALE_MARKET_GRACE_MS ?? 2 * 60 * 60 * 1000));
const KALSHI_EVENT_SCAN_LIMIT = Math.max(50, Number(process.env.KALSHI_EVENT_SCAN_LIMIT ?? 200));
const KALSHI_SERIES_PAGE_SIZE = Math.max(10, Math.min(200, Number(process.env.KALSHI_SERIES_PAGE_SIZE ?? 120)));
const KALSHI_SERIES_PER_REFRESH = Math.max(4, Number(process.env.KALSHI_SERIES_PER_REFRESH ?? 4));
const KALSHI_EVENTS_CACHE_MS = Math.max(60 * 1000, Number(process.env.KALSHI_EVENTS_CACHE_MS ?? 10 * 60 * 1000));
const SEARCH_KALSHI_SERIES_LIMIT = Math.max(4, Number(process.env.SEARCH_KALSHI_SERIES_LIMIT ?? 8));
const KALSHI_429_BACKOFF_MS = Math.max(15 * 1000, Number(process.env.KALSHI_429_BACKOFF_MS ?? 120 * 1000));

const CHANGE_WINDOW_MS = 5 * 60 * 1000;
const HISTORY_RETENTION_MS = 20 * 60 * 1000;
const MIN_ARB_EDGE = Number(process.env.MIN_ARB_EDGE ?? 0.03);

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

const state = {
  polymarket: [],
  kalshi: [],
  markets: [],
  cryptoPolymarket: [],
  cryptoSpot: [],
  arbitrage: [],
  errors: {},
  lastUpdated: {
    polymarket: null,
    kalshi: null,
    crypto: null
  }
};

const sourceDiagnostics = {
  polymarket: {
    requests: 0,
    successes: 0,
    failures: 0,
    statusCounts: {},
    lastRequestAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastError: null,
    rateLimitedCount: 0,
    last429At: null
  },
  kalshi: {
    requests: 0,
    successes: 0,
    failures: 0,
    statusCounts: {},
    lastRequestAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastError: null,
    rateLimitedCount: 0,
    last429At: null
  },
  crypto_binance: {
    requests: 0,
    successes: 0,
    failures: 0,
    statusCounts: {},
    lastRequestAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastError: null,
    rateLimitedCount: 0,
    last429At: null
  },
  crypto_coinbase: {
    requests: 0,
    successes: 0,
    failures: 0,
    statusCounts: {},
    lastRequestAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastError: null,
    rateLimitedCount: 0,
    last429At: null
  },
  kalshi_events: {
    requests: 0,
    successes: 0,
    failures: 0,
    statusCounts: {},
    lastRequestAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastError: null,
    rateLimitedCount: 0,
    last429At: null
  },
  kalshi_search: {
    requests: 0,
    successes: 0,
    failures: 0,
    statusCounts: {},
    lastRequestAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastError: null,
    rateLimitedCount: 0,
    last429At: null
  }
};

const inFlight = {
  polymarket: false,
  kalshi: false,
  crypto: false
};

const sseClients = new Set();
const priceHistory = new Map();
const historyTouch = new Map();

const CRYPTO_SYMBOL_PATTERNS = [
  { symbol: "BTC", pattern: /\b(bitcoin|btc)\b/i },
  { symbol: "ETH", pattern: /\b(ethereum|eth)\b/i },
  { symbol: "SOL", pattern: /\b(solana|sol)\b/i },
  { symbol: "DOGE", pattern: /\b(dogecoin|doge)\b/i }
];

const STOPWORDS = new Set([
  "a",
  "about",
  "after",
  "all",
  "an",
  "and",
  "are",
  "at",
  "be",
  "before",
  "by",
  "for",
  "from",
  "if",
  "in",
  "is",
  "it",
  "market",
  "on",
  "or",
  "price",
  "the",
  "to",
  "will",
  "with"
]);

const searchCache = new Map();
const SEARCH_CACHE_TTL_MS = 30 * 1000;
let polymarketTotalCache = {
  value: null,
  ts: 0
};
let kalshiSeriesCache = {
  series: [],
  ts: 0
};
let kalshiSeriesOffset = 0;
let kalshiBackoffUntil = 0;

function toNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toShortText(value, maxLen = 260) {
  if (!value) {
    return "";
  }
  const text = String(value).replace(/\s+/g, " ").trim();
  if (text.length <= maxLen) {
    return text;
  }
  return `${text.slice(0, maxLen - 1)}…`;
}

function toAbsoluteUrl(origin, candidate) {
  if (typeof candidate !== "string" || candidate.length === 0) {
    return null;
  }
  try {
    return new URL(candidate, origin).toString();
  } catch {
    return null;
  }
}

function clampProbability(value) {
  if (value === null) {
    return null;
  }
  if (value < 0 || value > 1) {
    return null;
  }
  return value;
}

function toProbability(value) {
  const parsed = toNumber(value);
  if (parsed === null) {
    return null;
  }
  if (parsed > 1) {
    return clampProbability(parsed / 100);
  }
  return clampProbability(parsed);
}

function parseArray(value) {
  if (Array.isArray(value)) {
    return value;
  }
  if (typeof value !== "string") {
    return [];
  }
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function summarizeOutcomes(outcomes) {
  if (!Array.isArray(outcomes) || outcomes.length === 0) {
    return "";
  }
  return outcomes
    .filter((outcome) => outcome.price !== null)
    .slice(0, 3)
    .map((outcome) => `${outcome.label}: ${(outcome.price * 100).toFixed(1)}%`)
    .join(" | ");
}

function detectCryptoSymbol(text) {
  for (const candidate of CRYPTO_SYMBOL_PATTERNS) {
    if (candidate.pattern.test(text)) {
      return candidate.symbol;
    }
  }
  return null;
}

function isCryptoText(text) {
  if (detectCryptoSymbol(text)) {
    return true;
  }
  return /\b(crypto|token|stablecoin|defi|blockchain)\b/i.test(text);
}

function inferCategory(baseCategory, text) {
  const base = String(baseCategory ?? "").trim();
  if (base && base.toLowerCase() !== "other") {
    return base;
  }

  const haystack = String(text ?? "").toLowerCase();
  if (isCryptoText(haystack)) {
    return "Crypto";
  }
  if (
    /\b(nba|nfl|nhl|mlb|epl|soccer|football|basketball|baseball|tennis|golf|ufc|mma|f1|formula 1|world cup|olympics|match|vs\.?|wins?|playoffs?)\b/.test(
      haystack
    )
  ) {
    return "Sports";
  }
  if (
    /\b(trump|biden|president|election|senate|house|congress|gop|democrat|republican|white house|governor|minister|prime minister|parliament|fed|fomc)\b/.test(
      haystack
    )
  ) {
    return "Politics";
  }
  if (
    /\b(ai|openai|chatgpt|anthropic|google|apple|microsoft|meta|tesla|nvidia|xai|startup|technology|tech)\b/.test(
      haystack
    )
  ) {
    return "Tech";
  }
  if (/\b(inflation|recession|gdp|cpi|rates?|economy|bond|treasury|earnings|stock|nasdaq|s&p|sp500)\b/.test(haystack)) {
    return "Macro";
  }
  if (/\b(movie|box office|album|grammy|oscar|tv|streaming|celebrity|music|entertainment)\b/.test(haystack)) {
    return "Entertainment";
  }
  return "Other";
}

function tokenizeText(text) {
  const parts = String(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 2 && !STOPWORDS.has(token));
  return new Set(parts);
}

function jaccardSimilarity(left, right) {
  if (left.size === 0 || right.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) {
      intersection += 1;
    }
  }
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function parseDateMs(value) {
  if (!value) {
    return null;
  }
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

function normalizeQuery(query) {
  return String(query ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function queryTokens(query) {
  return normalizeQuery(query)
    .split(" ")
    .map((token) => token.trim())
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token));
}

function marketMatchesTokens(market, tokens) {
  if (!tokens.length) {
    return false;
  }
  const haystack = `${market.title ?? ""} ${market.subtitle ?? ""} ${market.category ?? ""}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function isMarketStale(market, now = Date.now()) {
  const closeMs = parseDateMs(market.closeTime);
  if (closeMs === null) {
    return false;
  }
  return closeMs < now - STALE_MARKET_GRACE_MS;
}

function looksLikeBtcUpDownMarket(title) {
  return /\b(bitcoin|btc)\b.*\bup\b.*\bdown\b/i.test(String(title ?? ""));
}

function marketRelevanceScore(market, tokens, normalizedQuery, now = Date.now()) {
  const haystack = `${market.title ?? ""} ${market.subtitle ?? ""} ${market.category ?? ""}`.toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (haystack.includes(token)) {
      score += 1;
    }
    if (String(market.title ?? "").toLowerCase().includes(token)) {
      score += 2;
    }
    if (String(market.category ?? "").toLowerCase().includes(token)) {
      score += 0.5;
    }
  }
  score += market.volume ? Math.log10(Math.max(1, market.volume)) / 4 : 0;

  const closeMs = parseDateMs(market.closeTime);
  if (closeMs !== null) {
    const deltaMs = closeMs - now;
    if (deltaMs >= 0) {
      const hoursUntil = deltaMs / (60 * 60 * 1000);
      score += Math.max(0.2, 4 - Math.min(3.8, hoursUntil / 8));
    } else {
      const hoursPast = Math.abs(deltaMs) / (60 * 60 * 1000);
      score -= Math.min(8, 2 + hoursPast / 6);
    }
  }

  if (/\b(bitcoin|btc)\b/.test(normalizedQuery) && looksLikeBtcUpDownMarket(market.title)) {
    score += 5;
  }

  return score;
}

function dedupeMarkets(markets) {
  const seen = new Set();
  const deduped = [];
  for (const market of markets) {
    const key = `${market.venue}:${market.id}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(market);
  }
  return deduped;
}

function isDateCompatible(a, b) {
  const aTime = parseDateMs(a.closeTime);
  const bTime = parseDateMs(b.closeTime);
  if (aTime === null || bTime === null) {
    return true;
  }
  return Math.abs(aTime - bTime) <= 72 * 60 * 60 * 1000;
}

function updateHistory(key, value, now) {
  if (value === null) {
    return null;
  }
  let series = priceHistory.get(key);
  if (!series) {
    series = [];
    priceHistory.set(key, series);
  }
  series.push({ ts: now, value });
  const cutoff = now - HISTORY_RETENTION_MS;
  while (series.length > 0 && series[0].ts < cutoff) {
    series.shift();
  }
  historyTouch.set(key, now);

  const baselineTarget = now - CHANGE_WINDOW_MS;
  let baseline = null;
  for (let idx = series.length - 1; idx >= 0; idx -= 1) {
    if (series[idx].ts <= baselineTarget) {
      baseline = series[idx].value;
      break;
    }
  }
  return baseline === null ? null : value - baseline;
}

function cleanupHistory(now) {
  const cutoff = now - HISTORY_RETENTION_MS;
  for (const [key, touched] of historyTouch) {
    if (touched < cutoff) {
      historyTouch.delete(key);
      priceHistory.delete(key);
    }
  }
}

function parseHttpStatusFromError(error) {
  const message = String(error?.message ?? "");
  const match = message.match(/HTTP\s+(\d{3})/i);
  return match ? Number(match[1]) : null;
}

function ensureSourceStats(source) {
  if (!sourceDiagnostics[source]) {
    sourceDiagnostics[source] = {
      requests: 0,
      successes: 0,
      failures: 0,
      statusCounts: {},
      lastRequestAt: null,
      lastSuccessAt: null,
      lastFailureAt: null,
      lastError: null,
      rateLimitedCount: 0,
      last429At: null
    };
  }
  return sourceDiagnostics[source];
}

function noteSourceRequest(source) {
  const stats = ensureSourceStats(source);
  stats.requests += 1;
  stats.lastRequestAt = Date.now();
}

function noteSourceSuccess(source, statusCode) {
  const stats = ensureSourceStats(source);
  stats.successes += 1;
  stats.lastSuccessAt = Date.now();
  if (Number.isFinite(statusCode)) {
    stats.statusCounts[statusCode] = (stats.statusCounts[statusCode] ?? 0) + 1;
  }
}

function noteSourceFailure(source, statusCode, errorMessage) {
  const stats = ensureSourceStats(source);
  stats.failures += 1;
  stats.lastFailureAt = Date.now();
  stats.lastError = String(errorMessage ?? "");
  if (Number.isFinite(statusCode)) {
    stats.statusCounts[statusCode] = (stats.statusCounts[statusCode] ?? 0) + 1;
    if (statusCode === 429) {
      stats.rateLimitedCount += 1;
      stats.last429At = Date.now();
    }
  }
}

function buildRateLimitSnapshot() {
  const now = Date.now();
  return {
    timestamp: now,
    config: {
      polymarketPollMs: POLYMARKET_POLL_MS,
      kalshiPollMs: KALSHI_POLL_MS,
      cryptoPollMs: CRYPTO_POLL_MS,
      polymarketLimit: POLYMARKET_LIMIT,
      kalshiLimit: KALSHI_LIMIT,
      kalshi429BackoffMs: KALSHI_429_BACKOFF_MS
    },
    kalshiBackoffUntil,
    kalshiBackoffRemainingMs: Math.max(0, kalshiBackoffUntil - now),
    sources: sourceDiagnostics,
    lastUpdated: state.lastUpdated,
    errors: state.errors
  };
}

async function fetchJson(url, timeoutMs = 10000, source = "unknown") {
  noteSourceRequest(source);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response;
    try {
      response = await fetch(url, {
        headers: {
          accept: "application/json",
          "user-agent": "prediction-market-watcher/1.0"
        },
        signal: controller.signal
      });
    } catch (error) {
      noteSourceFailure(source, null, error instanceof Error ? error.message : String(error));
      throw error;
    }
    if (!response.ok) {
      noteSourceFailure(source, response.status, `${response.status} ${response.statusText}`);
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    noteSourceSuccess(source, response.status);
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

function normalizePolymarketMarket(raw, now) {
  const id = raw?.id ? String(raw.id) : null;
  if (!id) {
    return null;
  }

  const outcomes = parseArray(raw.outcomes).map((entry) => String(entry));
  const outcomePrices = parseArray(raw.outcomePrices).map((entry) => clampProbability(toNumber(entry)));
  const outcomeDetails = outcomes.map((label, index) => ({
    label,
    price: outcomePrices[index] ?? null
  }));
  const lowerOutcomes = outcomes.map((outcome) => outcome.toLowerCase());
  const yesIndex = lowerOutcomes.findIndex((outcome) => outcome === "yes");
  const noIndex = lowerOutcomes.findIndex((outcome) => outcome === "no");
  const yesPrice = yesIndex >= 0 ? outcomePrices[yesIndex] ?? null : null;
  const noPriceFromOutcome = noIndex >= 0 ? outcomePrices[noIndex] ?? null : null;
  const noPrice = noPriceFromOutcome ?? (yesPrice !== null ? clampProbability(1 - yesPrice) : null);

  const title = raw.question ? String(raw.question) : "Untitled";
  const tags = Array.isArray(raw.tags)
    ? raw.tags
        .map((tag) => {
          if (typeof tag === "string") {
            return tag;
          }
          return tag?.label ? String(tag.label) : null;
        })
        .filter(Boolean)
    : [];
  const eventTitle =
    Array.isArray(raw.events) && raw.events[0]?.title ? String(raw.events[0].title) : "";
  const baseCategory = raw.category ? String(raw.category) : tags[0] ?? "Other";
  const textForClassification = [title, raw.description, raw.slug, baseCategory, eventTitle].filter(Boolean).join(" ");
  const category = inferCategory(baseCategory, textForClassification);
  const isCrypto = isCryptoText(textForClassification);
  const cryptoSymbol = detectCryptoSymbol(textForClassification);

  let historyPrice = yesPrice;
  if (historyPrice === null && outcomePrices.length > 0) {
    const ranked = outcomePrices.filter((entry) => entry !== null);
    if (ranked.length > 0) {
      historyPrice = Math.max(...ranked);
    }
  }

  const change5m = updateHistory(`polymarket:${id}`, historyPrice, now);
  const slug = raw.slug ? String(raw.slug) : null;
  const eventSlug =
    Array.isArray(raw.events) && raw.events[0]?.slug ? String(raw.events[0].slug) : null;
  const directMarketUrl = slug ? `https://polymarket.com/market/${slug}` : null;
  const eventUrl = eventSlug ? `https://polymarket.com/event/${eventSlug}` : null;
  const marketUrl =
    directMarketUrl ??
    toAbsoluteUrl("https://polymarket.com", raw.url) ??
    eventUrl ??
    "https://polymarket.com";

  return {
    id,
    venue: "polymarket",
    title,
    subtitle: toShortText(raw.description),
    category,
    closeTime: raw.endDate ?? raw.endDateIso ?? null,
    yesPrice,
    noPrice,
    isBinary: outcomes.length === 2 && yesPrice !== null,
    outcomes: outcomeDetails,
    outcomeSummary: summarizeOutcomes(outcomeDetails),
    volume: toNumber(raw.volumeNum ?? raw.volume),
    liquidity: toNumber(raw.liquidityNum ?? raw.liquidity),
    change5m,
    isCrypto,
    cryptoSymbol,
    url: marketUrl,
    updatedAt: now
  };
}

const KALSHI_CRYPTO_SERIES = ["KXBTC", "KXBTCD", "KXETH", "KXETHD"];

function kalshiSeriesPriority(seriesTicker) {
  if (!seriesTicker) {
    return 99;
  }
  if (KALSHI_CRYPTO_SERIES.includes(seriesTicker)) {
    return 0;
  }
  if (/^KX(BTC|ETH|SOL|DOGE|CRYPTO)/.test(seriesTicker)) {
    return 1;
  }
  if (/^KX(NBA|NFL|MLB|NHL|SOCCER|TENNIS|GOLF|MMA|UFC|F1)/.test(seriesTicker)) {
    return 2;
  }
  if (/^KX(PRES|EL|POL|GOV|SEN|HOUSE|FED)/.test(seriesTicker)) {
    return 3;
  }
  return 4;
}

function shouldSkipKalshiRawMarket(raw) {
  if (!raw || typeof raw !== "object") {
    return true;
  }
  if (raw.is_provisional === true) {
    return true;
  }
  if (Array.isArray(raw.mve_selected_legs) && raw.mve_selected_legs.length > 0) {
    return true;
  }
  const title = String(raw.title ?? "").trim().toLowerCase();
  if ((title.startsWith("yes ") || title.startsWith("no ")) && title.includes(",")) {
    return true;
  }
  return false;
}

function kalshiSeriesHintsFromQuery(query) {
  const normalized = normalizeQuery(query);
  const hints = [];
  if (/\b(bitcoin|btc)\b/.test(normalized)) {
    hints.push("KXBTC", "KXBTCD");
  }
  if (/\b(ethereum|eth)\b/.test(normalized)) {
    hints.push("KXETH", "KXETHD");
  }
  if (/\b(nba|basketball)\b/.test(normalized)) {
    hints.push("KXNBA");
  }
  if (/\b(nfl|football)\b/.test(normalized)) {
    hints.push("KXNFL");
  }
  return [...new Set(hints)];
}

function kalshiUrl(raw) {
  const apiProvided = toAbsoluteUrl("https://kalshi.com", raw?.url);
  if (apiProvided) {
    return apiProvided;
  }
  const fromSeries = raw?.series_ticker ? String(raw.series_ticker) : null;
  const fromEvent = raw?.event_ticker ? String(raw.event_ticker).split("-")[0] : null;
  const fromTicker = raw?.ticker ? String(raw.ticker).split("-")[0] : null;
  const seriesTicker = (fromSeries ?? fromEvent ?? fromTicker ?? "").trim().toLowerCase();
  if (seriesTicker) {
    return `https://kalshi.com/markets/${seriesTicker}`;
  }
  const ticker = raw?.ticker ? String(raw.ticker) : null;
  if (!ticker) {
    return "https://kalshi.com/markets";
  }
  return `https://kalshi.com/markets/${ticker.toLowerCase()}`;
}

function normalizeKalshiMarket(raw, now) {
  const id = raw?.ticker ? String(raw.ticker) : null;
  if (!id) {
    return null;
  }

  const yesBid = toProbability(raw.yes_bid);
  const yesAsk = toProbability(raw.yes_ask);
  const lastPrice = toProbability(raw.last_price);

  let yesPrice = null;
  if (yesBid !== null && yesAsk !== null) {
    yesPrice = clampProbability((yesBid + yesAsk) / 2);
  } else {
    yesPrice = lastPrice ?? yesBid ?? yesAsk;
  }

  const noPrice = yesPrice !== null ? clampProbability(1 - yesPrice) : null;
  const title = toShortText(raw.title ? String(raw.title) : id);
  const baseCategory = raw.category ? String(raw.category) : "Other";
  const textForClassification = [title, raw.subtitle, raw.event_ticker, raw.series_ticker, baseCategory]
    .filter(Boolean)
    .join(" ");
  const category = inferCategory(baseCategory, textForClassification);
  const isCrypto = isCryptoText(textForClassification);
  const cryptoSymbol = detectCryptoSymbol(textForClassification);

  const change5m = updateHistory(`kalshi:${id}`, yesPrice, now);

  return {
    id,
    venue: "kalshi",
    title,
    subtitle: toShortText(raw.subtitle),
    category,
    closeTime: raw.close_time ?? null,
    yesPrice,
    noPrice,
    isBinary: yesPrice !== null,
    outcomes: [
      { label: "Yes", price: yesPrice },
      { label: "No", price: noPrice }
    ],
    outcomeSummary: "",
    volume: toNumber(raw.volume),
    liquidity: toNumber(raw.open_interest),
    change5m,
    isCrypto,
    cryptoSymbol,
    url: kalshiUrl(raw),
    updatedAt: now
  };
}

async function fetchPolymarketMarkets() {
  const totalCount = await fetchPolymarketTotalCount();
  const collected = [];
  const seen = new Set();
  let offset = totalCount !== null ? Math.max(0, totalCount - POLYMARKET_LIMIT) : 0;

  while (collected.length < POLYMARKET_LIMIT && (totalCount === null || offset < totalCount)) {
    const batchSize = Math.min(POLYMARKET_PAGE_SIZE, POLYMARKET_LIMIT - collected.length);
    const url = new URL("https://gamma-api.polymarket.com/markets");
    url.searchParams.set("closed", "false");
    url.searchParams.set("limit", String(batchSize));
    url.searchParams.set("offset", String(offset));

    const payload = await fetchJson(url.toString(), 15000, "polymarket");
    if (!Array.isArray(payload)) {
      throw new Error("Unexpected Polymarket payload shape");
    }
    if (payload.length === 0) {
      break;
    }

    let newCount = 0;
    for (const market of payload) {
      const id = market?.id ? String(market.id) : null;
      if (!id || seen.has(id)) {
        continue;
      }
      seen.add(id);
      collected.push(market);
      newCount += 1;
      if (collected.length >= POLYMARKET_LIMIT) {
        break;
      }
    }

    if (payload.length < batchSize || newCount === 0) {
      break;
    }
    offset += payload.length;
  }

  const now = Date.now();
  return collected.map((market) => normalizePolymarketMarket(market, now)).filter(Boolean);
}

async function fetchPolymarketTotalCount(force = false) {
  const now = Date.now();
  if (!force && polymarketTotalCache.value !== null && now - polymarketTotalCache.ts < 90 * 1000) {
    return polymarketTotalCache.value;
  }

  const hasAtOffset = async (offset) => {
    const url = new URL("https://gamma-api.polymarket.com/markets");
    url.searchParams.set("closed", "false");
    url.searchParams.set("limit", "1");
    url.searchParams.set("offset", String(offset));
    const payload = await fetchJson(url.toString(), 10000, "polymarket");
    return Array.isArray(payload) && payload.length > 0;
  };

  if (!(await hasAtOffset(0))) {
    polymarketTotalCache = { value: 0, ts: now };
    return 0;
  }

  let low = 0;
  let high = 1;
  while (await hasAtOffset(high)) {
    low = high;
    high *= 2;
    if (high > 2_000_000) {
      break;
    }
  }

  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (await hasAtOffset(mid)) {
      low = mid;
    } else {
      high = mid;
    }
  }

  polymarketTotalCache = { value: high, ts: now };
  return high;
}

async function fetchKalshiOpenSeriesTickers() {
  if (Date.now() < kalshiBackoffUntil && kalshiSeriesCache.series.length > 0) {
    return kalshiSeriesCache.series;
  }
  const now = Date.now();
  if (kalshiSeriesCache.series.length > 0 && now - kalshiSeriesCache.ts < KALSHI_EVENTS_CACHE_MS) {
    return kalshiSeriesCache.series;
  }

  const tickers = new Set(KALSHI_CRYPTO_SERIES);
  let cursor = null;
  let scanned = 0;

  while (scanned < KALSHI_EVENT_SCAN_LIMIT) {
    const batchSize = Math.min(200, KALSHI_EVENT_SCAN_LIMIT - scanned);
    const url = new URL("https://api.elections.kalshi.com/trade-api/v2/events");
    url.searchParams.set("status", "open");
    url.searchParams.set("limit", String(batchSize));
    if (cursor) {
      url.searchParams.set("cursor", cursor);
    }
    let payload;
    try {
      payload = await fetchJson(url.toString(), 15000, "kalshi_events");
    } catch (error) {
      if (String(error?.message ?? "").includes("HTTP 429")) {
        kalshiBackoffUntil = Date.now() + KALSHI_429_BACKOFF_MS;
        if (kalshiSeriesCache.series.length > 0) {
          return kalshiSeriesCache.series;
        }
      }
      throw error;
    }
    if (!payload || !Array.isArray(payload.events) || payload.events.length === 0) {
      break;
    }
    scanned += payload.events.length;
    for (const event of payload.events) {
      if (typeof event?.series_ticker === "string" && event.series_ticker.length > 0) {
        tickers.add(event.series_ticker);
      }
    }
    if (!payload.cursor) {
      break;
    }
    cursor = payload.cursor;
  }

  const sorted = [...tickers].sort((left, right) => {
    const leftPriority = kalshiSeriesPriority(left);
    const rightPriority = kalshiSeriesPriority(right);
    if (leftPriority !== rightPriority) {
      return leftPriority - rightPriority;
    }
    return left.localeCompare(right);
  });
  kalshiSeriesCache = {
    series: sorted,
    ts: now
  };
  return sorted;
}

async function fetchKalshiSeriesMarkets(seriesTicker, limit, cursor = null, source = "kalshi") {
  const url = new URL("https://api.elections.kalshi.com/trade-api/v2/markets");
  url.searchParams.set("status", "open");
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("series_ticker", seriesTicker);
  if (cursor) {
    url.searchParams.set("cursor", cursor);
  }
  const payload = await fetchJson(url.toString(), 15000, source);
  if (!payload || !Array.isArray(payload.markets)) {
    throw new Error(`Unexpected Kalshi payload for series ${seriesTicker}`);
  }
  return payload;
}

async function fetchKalshiMarkets() {
  if (Date.now() < kalshiBackoffUntil) {
    throw new Error("Kalshi backoff active after rate limit");
  }
  const now = Date.now();
  const deduped = [];
  const seen = new Set();
  const seriesTickers = await fetchKalshiOpenSeriesTickers();
  if (seriesTickers.length === 0) {
    return deduped;
  }

  const cryptoSeries = KALSHI_CRYPTO_SERIES.filter((series) => seriesTickers.includes(series));
  const nonCryptoSeries = seriesTickers.filter((series) => !cryptoSeries.includes(series));

  const rotating = [];
  const rotatingSlots = Math.max(0, KALSHI_SERIES_PER_REFRESH - cryptoSeries.length);
  if (nonCryptoSeries.length > 0) {
    for (let idx = 0; idx < Math.min(rotatingSlots, nonCryptoSeries.length); idx += 1) {
      const pick = nonCryptoSeries[(kalshiSeriesOffset + idx) % nonCryptoSeries.length];
      rotating.push(pick);
    }
    kalshiSeriesOffset = (kalshiSeriesOffset + Math.max(1, rotatingSlots)) % nonCryptoSeries.length;
  }

  const selectedSeries = [...new Set([...cryptoSeries, ...rotating])];

  for (const seriesTicker of selectedSeries) {
    if (deduped.length >= KALSHI_LIMIT) {
      break;
    }
    const batchSize = Math.min(KALSHI_SERIES_PAGE_SIZE, KALSHI_LIMIT - deduped.length);
    let payload = null;
    try {
      payload = await fetchKalshiSeriesMarkets(seriesTicker, batchSize, null);
    } catch (error) {
      if (String(error?.message ?? "").includes("HTTP 429")) {
        kalshiBackoffUntil = Date.now() + KALSHI_429_BACKOFF_MS;
        break;
      }
      continue;
    }
    for (const raw of payload.markets) {
      if (shouldSkipKalshiRawMarket(raw)) {
        continue;
      }
      const normalized = normalizeKalshiMarket(raw, now);
      if (!normalized || seen.has(normalized.id)) {
        continue;
      }
      seen.add(normalized.id);
      deduped.push(normalized);
      if (deduped.length >= KALSHI_LIMIT) {
        break;
      }
    }
  }

  return deduped;
}

async function searchPolymarketMarkets(query, maxResults) {
  const tokens = queryTokens(query);
  if (!tokens.length) {
    return [];
  }
  const results = [];
  const totalCount = await fetchPolymarketTotalCount();
  let offset = totalCount !== null ? Math.max(0, totalCount - SEARCH_POLYMARKET_SCAN_LIMIT) : 0;
  let scanned = 0;
  const pageSize = Math.min(POLYMARKET_PAGE_SIZE, 500);
  const now = Date.now();

  while (
    results.length < maxResults &&
    scanned < SEARCH_POLYMARKET_SCAN_LIMIT &&
    (totalCount === null || offset < totalCount)
  ) {
    const batchSize = Math.min(pageSize, SEARCH_POLYMARKET_SCAN_LIMIT - scanned);
    const url = new URL("https://gamma-api.polymarket.com/markets");
    url.searchParams.set("closed", "false");
    url.searchParams.set("limit", String(batchSize));
    url.searchParams.set("offset", String(offset));
    const payload = await fetchJson(url.toString(), 15000, "polymarket");
    if (!Array.isArray(payload) || payload.length === 0) {
      break;
    }
    scanned += payload.length;
    offset += payload.length;

    for (const raw of payload) {
      const market = normalizePolymarketMarket(raw, now);
      if (!market || isMarketStale(market, now) || !marketMatchesTokens(market, tokens)) {
        continue;
      }
      results.push(market);
      if (results.length >= maxResults) {
        break;
      }
    }

    if (payload.length < batchSize) {
      break;
    }
  }
  return results;
}

async function searchKalshiMarkets(query, maxResults) {
  if (Date.now() < kalshiBackoffUntil) {
    return [];
  }
  const tokens = queryTokens(query);
  if (!tokens.length) {
    return [];
  }
  const results = [];
  let scanned = 0;
  const now = Date.now();
  const hints = kalshiSeriesHintsFromQuery(query);
  const discovered = await fetchKalshiOpenSeriesTickers();
  const fallbackSeries = hints.length > 0 ? 2 : SEARCH_KALSHI_SERIES_LIMIT;
  const orderedSeries = [
    ...hints,
    ...discovered.filter((series) => !hints.includes(series)).slice(0, fallbackSeries)
  ].slice(0, SEARCH_KALSHI_SERIES_LIMIT);

  for (const seriesTicker of orderedSeries) {
    if (results.length >= maxResults || scanned >= SEARCH_KALSHI_SCAN_LIMIT) {
      break;
    }
    const batchSize = Math.min(120, SEARCH_KALSHI_SCAN_LIMIT - scanned);
    let payload = null;
    try {
      payload = await fetchKalshiSeriesMarkets(seriesTicker, batchSize, null, "kalshi_search");
    } catch (error) {
      if (String(error?.message ?? "").includes("HTTP 429")) {
        kalshiBackoffUntil = Date.now() + KALSHI_429_BACKOFF_MS;
        break;
      }
      continue;
    }
    if (!payload || !Array.isArray(payload.markets) || payload.markets.length === 0) {
      continue;
    }
    scanned += payload.markets.length;
    for (const raw of payload.markets) {
      if (shouldSkipKalshiRawMarket(raw)) {
        continue;
      }
      const market = normalizeKalshiMarket(raw, now);
      if (!market || isMarketStale(market, now) || !marketMatchesTokens(market, tokens)) {
        continue;
      }
      results.push(market);
      if (results.length >= maxResults) {
        break;
      }
    }
  }
  return results;
}

async function searchMarketsOnDemand(query, maxResults = SEARCH_MAX_RESULTS) {
  const normalized = normalizeQuery(query);
  const tokens = queryTokens(normalized);
  if (normalized.length < 2 || tokens.length === 0) {
    return [];
  }

  const cached = searchCache.get(normalized);
  const now = Date.now();
  if (cached && now - cached.ts < SEARCH_CACHE_TTL_MS) {
    return cached.results;
  }

  const [poly, kalshi] = await Promise.allSettled([
    searchPolymarketMarkets(normalized, maxResults),
    searchKalshiMarkets(normalized, maxResults)
  ]);

  const merged = [
    ...(poly.status === "fulfilled" ? poly.value : []),
    ...(kalshi.status === "fulfilled" ? kalshi.value : [])
  ];
  const deduped = dedupeMarkets(merged)
    .filter((market) => !isMarketStale(market, now))
    .map((market) => ({
      market,
      score: marketRelevanceScore(market, tokens, normalized, now)
    }))
    .sort((left, right) => right.score - left.score)
    .slice(0, maxResults)
    .map((entry) => entry.market);

  searchCache.set(normalized, { ts: now, results: deduped });
  return deduped;
}

async function fetchCryptoSpot() {
  const symbols = ["BTC", "ETH"];
  const now = Date.now();
  const settled = await Promise.allSettled(
    symbols.map(async (symbol) => {
      const quote = await fetchSpotPriceWithFallback(symbol);
      const change5m = updateHistory(`spot:${symbol}`, quote.price, now);
      return {
        symbol,
        market: `${symbol}USD`,
        price: quote.price,
        change5m,
        source: quote.source,
        updatedAt: now
      };
    })
  );

  const entries = [];
  const errors = [];
  for (let index = 0; index < settled.length; index += 1) {
    const result = settled[index];
    if (result.status === "fulfilled") {
      entries.push(result.value);
    } else {
      errors.push(`${symbols[index]}: ${result.reason?.message ?? String(result.reason)}`);
    }
  }

  if (entries.length === 0) {
    throw new Error(errors.join(" | "));
  }
  return { entries, errors };
}

async function fetchSpotPriceWithFallback(symbol) {
  const binancePair = `${symbol}USDT`;
  const coinbasePair = `${symbol}-USD`;
  const providers = [
    {
      name: "binance",
      fetcher: async () => {
        const payload = await fetchJson(
          `https://api.binance.com/api/v3/ticker/price?symbol=${binancePair}`,
          6000,
          "crypto_binance"
        );
        const price = toNumber(payload?.price);
        if (price === null) {
          throw new Error("Invalid payload");
        }
        return price;
      }
    },
    {
      name: "coinbase",
      fetcher: async () => {
        const payload = await fetchJson(
          `https://api.coinbase.com/v2/prices/${coinbasePair}/spot`,
          6000,
          "crypto_coinbase"
        );
        const price = toNumber(payload?.data?.amount);
        if (price === null) {
          throw new Error("Invalid payload");
        }
        return price;
      }
    }
  ];

  const failures = [];
  for (const provider of providers) {
    try {
      const price = await provider.fetcher();
      return { price, source: provider.name };
    } catch (error) {
      failures.push(`${provider.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  throw new Error(`No provider available (${failures.join("; ")})`);
}

function buildArbitrageCandidates(polymarket, kalshi) {
  const polyCandidates = polymarket
    .filter((market) => market.isBinary && market.yesPrice !== null)
    .map((market) => ({
      market,
      tokens: tokenizeText(`${market.title} ${market.subtitle}`)
    }));

  const kalshiCandidates = kalshi
    .filter((market) => market.isBinary && market.yesPrice !== null)
    .map((market) => ({
      market,
      tokens: tokenizeText(`${market.title} ${market.subtitle}`)
    }));

  const candidates = [];
  for (const poly of polyCandidates) {
    for (const kal of kalshiCandidates) {
      if (!isDateCompatible(poly.market, kal.market)) {
        continue;
      }
      const similarity = jaccardSimilarity(poly.tokens, kal.tokens);
      if (similarity < 0.58) {
        continue;
      }
      const edge = Math.abs(poly.market.yesPrice - kal.market.yesPrice);
      if (edge < MIN_ARB_EDGE) {
        continue;
      }

      const buyYes = poly.market.yesPrice <= kal.market.yesPrice ? poly.market : kal.market;
      const buyNo = buyYes.venue === "polymarket" ? kal.market : poly.market;
      candidates.push({
        key: `${poly.market.id}:${kal.market.id}`,
        similarity,
        edge,
        polyYes: poly.market.yesPrice,
        kalshiYes: kal.market.yesPrice,
        buyYesVenue: buyYes.venue,
        buyNoVenue: buyNo.venue,
        description: poly.market.title,
        polyMarket: {
          id: poly.market.id,
          title: poly.market.title,
          url: poly.market.url
        },
        kalshiMarket: {
          id: kal.market.id,
          title: kal.market.title,
          url: kal.market.url
        }
      });
    }
  }

  return candidates
    .sort((left, right) => right.edge - left.edge || right.similarity - left.similarity)
    .slice(0, 30);
}

function rebuildDerivedState() {
  state.markets = [...state.polymarket, ...state.kalshi].sort((left, right) => {
    const leftVolume = left.volume ?? 0;
    const rightVolume = right.volume ?? 0;
    if (leftVolume !== rightVolume) {
      return rightVolume - leftVolume;
    }
    return right.updatedAt - left.updatedAt;
  });
  state.cryptoPolymarket = state.polymarket
    .filter((market) => market.isCrypto)
    .sort((left, right) => (right.volume ?? 0) - (left.volume ?? 0));
  state.arbitrage = buildArbitrageCandidates(state.polymarket, state.kalshi);
  cleanupHistory(Date.now());
}

function buildSnapshot() {
  return {
    timestamp: Date.now(),
    markets: state.markets,
    cryptoPolymarket: state.cryptoPolymarket,
    cryptoSpot: state.cryptoSpot,
    arbitrage: state.arbitrage,
    errors: state.errors,
    lastUpdated: state.lastUpdated,
    stats: {
      totalMarkets: state.markets.length,
      polymarketMarkets: state.polymarket.length,
      kalshiMarkets: state.kalshi.length,
      cryptoPolymarketMarkets: state.cryptoPolymarket.length
    }
  };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function broadcastSnapshot() {
  const body = `data: ${JSON.stringify(buildSnapshot())}\n\n`;
  for (const client of sseClients) {
    client.write(body);
  }
}

function heartbeatSse() {
  for (const client of sseClients) {
    client.write(": keep-alive\n\n");
  }
}

function setError(source, error) {
  state.errors[source] = error instanceof Error ? error.message : String(error);
}

function clearError(source) {
  delete state.errors[source];
}

async function refreshPolymarket() {
  if (inFlight.polymarket) {
    return;
  }
  inFlight.polymarket = true;
  try {
    state.polymarket = await fetchPolymarketMarkets();
    state.lastUpdated.polymarket = Date.now();
    clearError("polymarket");
  } catch (error) {
    setError("polymarket", error);
  } finally {
    inFlight.polymarket = false;
    rebuildDerivedState();
    broadcastSnapshot();
  }
}

async function refreshKalshi() {
  if (inFlight.kalshi) {
    return;
  }
  inFlight.kalshi = true;
  try {
    state.kalshi = await fetchKalshiMarkets();
    state.lastUpdated.kalshi = Date.now();
    clearError("kalshi");
  } catch (error) {
    setError("kalshi", error);
  } finally {
    inFlight.kalshi = false;
    rebuildDerivedState();
    broadcastSnapshot();
  }
}

async function refreshCryptoSpot() {
  if (inFlight.crypto) {
    return;
  }
  inFlight.crypto = true;
  try {
    const { entries, errors } = await fetchCryptoSpot();
    state.cryptoSpot = entries;
    state.lastUpdated.crypto = Date.now();
    if (errors.length > 0) {
      state.errors.crypto = errors.join(" | ");
    } else {
      clearError("crypto");
    }
  } catch (error) {
    setError("crypto", error);
  } finally {
    inFlight.crypto = false;
    broadcastSnapshot();
  }
}

async function serveStatic(pathname, res) {
  const requestPath = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.normalize(path.join(publicDir, requestPath));

  if (!filePath.startsWith(publicDir)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

  try {
    const content = await readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    res.writeHead(200, { "Content-Type": contentType, "Cache-Control": "no-store" });
    res.end(content);
  } catch (error) {
    if (error?.code === "ENOENT" && path.extname(requestPath) === "") {
      const fallback = await readFile(path.join(publicDir, "index.html"));
      res.writeHead(200, { "Content-Type": MIME_TYPES[".html"], "Cache-Control": "no-store" });
      res.end(fallback);
      return;
    }
    sendJson(res, 404, { error: "Not found" });
  }
}

const server = createServer(async (req, res) => {
  if (!req.url) {
    sendJson(res, 400, { error: "Missing URL" });
    return;
  }

  const parsed = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
  if (parsed.pathname === "/api/snapshot") {
    sendJson(res, 200, buildSnapshot());
    return;
  }

  if (parsed.pathname === "/api/rate-limits") {
    sendJson(res, 200, buildRateLimitSnapshot());
    return;
  }

  if (parsed.pathname === "/api/stream") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive"
    });
    res.write(`data: ${JSON.stringify(buildSnapshot())}\n\n`);
    sseClients.add(res);
    req.on("close", () => {
      sseClients.delete(res);
    });
    return;
  }

  if (parsed.pathname === "/api/search-markets") {
    const query = parsed.searchParams.get("q") ?? "";
    const limit = Math.min(500, Math.max(10, Number(parsed.searchParams.get("limit") ?? SEARCH_MAX_RESULTS)));
    if (normalizeQuery(query).length < 2) {
      sendJson(res, 200, { query, results: [] });
      return;
    }
    try {
      const results = await searchMarketsOnDemand(query, limit);
      sendJson(res, 200, { query, results });
    } catch (error) {
      sendJson(res, 500, {
        query,
        error: error instanceof Error ? error.message : String(error),
        results: []
      });
    }
    return;
  }

  if (parsed.pathname === "/health") {
    sendJson(res, 200, { ok: true });
    return;
  }

  await serveStatic(parsed.pathname, res);
});

async function bootstrap() {
  await Promise.allSettled([refreshPolymarket(), refreshKalshi(), refreshCryptoSpot()]);
}

server.on("error", (error) => {
  if (error?.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use on ${HOST}. Stop the other process or change PORT in .env.`);
    process.exit(1);
  }
  console.error("Server failed to start:", error);
  process.exit(1);
});

setInterval(() => {
  void refreshPolymarket();
}, POLYMARKET_POLL_MS).unref();

setInterval(() => {
  void refreshKalshi();
}, KALSHI_POLL_MS).unref();

setInterval(() => {
  void refreshCryptoSpot();
}, CRYPTO_POLL_MS).unref();

setInterval(heartbeatSse, 15000).unref();

server.listen(PORT, HOST, () => {
  console.log(`Prediction Market Watcher running on http://${HOST}:${PORT}`);
  void bootstrap();
});
