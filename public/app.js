const elements = {
  signalDot: document.querySelector("#signal-dot"),
  connectionState: document.querySelector("#connection-state"),
  marketCounts: document.querySelector("#market-counts"),
  sourceUpdates: document.querySelector("#source-updates"),
  searchInput: document.querySelector("#search-input"),
  categorySelect: document.querySelector("#category-select"),
  closeFromInput: document.querySelector("#close-from-input"),
  closeToInput: document.querySelector("#close-to-input"),
  minVolumeSelect: document.querySelector("#min-volume-select"),
  sortBySelect: document.querySelector("#sort-by-select"),
  sortOrderSelect: document.querySelector("#sort-order-select"),
  venuePolymarket: document.querySelector("#venue-polymarket"),
  venueKalshi: document.querySelector("#venue-kalshi"),
  cryptoOnly: document.querySelector("#crypto-only"),
  binaryOnly: document.querySelector("#binary-only"),
  upcomingOnly: document.querySelector("#upcoming-only"),
  resetFilters: document.querySelector("#reset-filters"),
  spotCards: document.querySelector("#spot-cards"),
  allMarketRows: document.querySelector("#all-market-rows"),
  arbRows: document.querySelector("#arb-rows")
};

let currentSnapshot = null;
let stream = null;
let reconnectTimer = null;
let remoteSearchResults = [];
let remoteSearchQuery = "";
let remoteSearchTimer = null;
let remoteSearchAbort = null;

const compactFormatter = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1
});
const moneyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2
});

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatProbability(value) {
  if (value === null || value === undefined) {
    return "--";
  }
  return `${(value * 100).toFixed(1)}%`;
}

function formatProbChange(value) {
  if (value === null || value === undefined) {
    return "--";
  }
  const sign = value >= 0 ? "+" : "";
  return `${sign}${(value * 100).toFixed(2)} pts`;
}

function formatDollarChange(value) {
  if (value === null || value === undefined) {
    return "--";
  }
  const sign = value >= 0 ? "+" : "-";
  return `${sign}${moneyFormatter.format(Math.abs(value))}`;
}

function formatVolume(value) {
  if (value === null || value === undefined) {
    return "--";
  }
  return compactFormatter.format(value);
}

function formatDate(value) {
  if (!value) {
    return "--";
  }
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    return "--";
  }
  return new Date(timestamp).toLocaleString();
}

function formatAge(value) {
  if (!value) {
    return "never";
  }
  const elapsedSeconds = Math.max(0, Math.round((Date.now() - value) / 1000));
  if (elapsedSeconds < 60) {
    return `${elapsedSeconds}s ago`;
  }
  const elapsedMinutes = Math.floor(elapsedSeconds / 60);
  if (elapsedMinutes < 60) {
    return `${elapsedMinutes}m ago`;
  }
  const elapsedHours = Math.floor(elapsedMinutes / 60);
  return `${elapsedHours}h ago`;
}

function changeClass(value) {
  if (value === null || value === undefined) {
    return "neutral";
  }
  if (value > 0) {
    return "positive";
  }
  if (value < 0) {
    return "negative";
  }
  return "neutral";
}

function marketLink(title, url) {
  const safeTitle = escapeHtml(title);
  if (!url) {
    return safeTitle;
  }
  return `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${safeTitle}</a>`;
}

function marketCell(market) {
  const title = marketLink(market.title, market.url);
  const subtitle = String(market.subtitle ?? "").trim();
  if (!subtitle) {
    return title;
  }
  return `${title}<div class="market-subtitle">${escapeHtml(subtitle)}</div>`;
}

function normalizeSearchTerm(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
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

function closeTimestamp(market) {
  if (!market?.closeTime) {
    return null;
  }
  const ts = Date.parse(market.closeTime);
  return Number.isNaN(ts) ? null : ts;
}

function parseDateInputMs(value) {
  const text = String(value ?? "").trim();
  if (!text) {
    return null;
  }
  const ts = Date.parse(text);
  return Number.isNaN(ts) ? null : ts;
}

function compareNullableNumbers(left, right, order) {
  if (left === null && right === null) {
    return 0;
  }
  if (left === null) {
    return 1;
  }
  if (right === null) {
    return -1;
  }
  return (left - right) * order;
}

function sortMarkets(rows, search) {
  const sortBy = elements.sortBySelect.value;
  const order = elements.sortOrderSelect.value === "asc" ? 1 : -1;

  if (sortBy === "smart") {
    if (!search) {
      return rows;
    }
    return [...rows].sort(
      (left, right) => frontEndSearchRank(right, search) - frontEndSearchRank(left, search)
    );
  }

  return [...rows].sort((left, right) => {
    let cmp = 0;
    if (sortBy === "title") {
      cmp = String(left.title ?? "").localeCompare(String(right.title ?? "")) * order;
    } else if (sortBy === "close_time") {
      cmp = compareNullableNumbers(closeTimestamp(left), closeTimestamp(right), order);
    } else if (sortBy === "volume") {
      cmp = compareNullableNumbers(
        Number.isFinite(left.volume) ? left.volume : null,
        Number.isFinite(right.volume) ? right.volume : null,
        order
      );
    } else if (sortBy === "change_5m") {
      cmp = compareNullableNumbers(
        Number.isFinite(left.change5m) ? left.change5m : null,
        Number.isFinite(right.change5m) ? right.change5m : null,
        order
      );
    } else if (sortBy === "yes_price") {
      cmp = compareNullableNumbers(
        Number.isFinite(left.yesPrice) ? left.yesPrice : null,
        Number.isFinite(right.yesPrice) ? right.yesPrice : null,
        order
      );
    }

    if (cmp !== 0) {
      return cmp;
    }
    return String(left.title ?? "").localeCompare(String(right.title ?? ""));
  });
}

function frontEndSearchRank(market, search) {
  const tokens = normalizeSearchTerm(search)
    .split(" ")
    .filter((token) => token.length >= 2);
  const title = String(market.title ?? "").toLowerCase();
  const subtitle = String(market.subtitle ?? "").toLowerCase();
  const category = String(market.category ?? "").toLowerCase();
  const haystack = `${title} ${subtitle} ${category}`;
  let score = 0;

  for (const token of tokens) {
    if (haystack.includes(token)) {
      score += 1;
    }
    if (title.includes(token)) {
      score += 2;
    }
    if (category.includes(token)) {
      score += 0.6;
    }
  }

  if (/\b(bitcoin|btc)\b/.test(search) && /\b(bitcoin|btc)\b.*\bup\b.*\bdown\b/i.test(market.title ?? "")) {
    score += 5;
  }

  const closeTs = closeTimestamp(market);
  if (closeTs !== null) {
    const deltaMs = closeTs - Date.now();
    if (deltaMs >= 0) {
      const hoursUntil = deltaMs / (60 * 60 * 1000);
      score += Math.max(0.2, 4 - Math.min(3.8, hoursUntil / 8));
    } else {
      const hoursPast = Math.abs(deltaMs) / (60 * 60 * 1000);
      score -= Math.min(8, 2 + hoursPast / 6);
    }
  }
  return score;
}

function getSelectedVenues() {
  const venues = new Set();
  if (elements.venuePolymarket.checked) {
    venues.add("polymarket");
  }
  if (elements.venueKalshi.checked) {
    venues.add("kalshi");
  }
  return venues;
}

function filteredMarkets(snapshot) {
  if (!snapshot?.markets) {
    return [];
  }
  const normalizedSearch = normalizeSearchTerm(elements.searchInput.value);
  const hasRemote = normalizedSearch && normalizedSearch === remoteSearchQuery && remoteSearchResults.length > 0;
  const baseMarkets = hasRemote ? [...remoteSearchResults, ...snapshot.markets] : [...snapshot.markets];
  const markets = dedupeMarkets(baseMarkets);
  const venues = getSelectedVenues();
  const selectedCategory = elements.categorySelect.value.trim().toLowerCase();
  const search = normalizedSearch;
  const onlyCrypto = elements.cryptoOnly.checked;
  const onlyBinary = elements.binaryOnly.checked;
  const upcomingOnly = elements.upcomingOnly.checked;
  const closeFromMs = parseDateInputMs(elements.closeFromInput.value);
  const closeToMs = parseDateInputMs(elements.closeToInput.value);
  const minVolume = Number(elements.minVolumeSelect.value || 0);
  const now = Date.now();

  const filtered = markets.filter((market) => {
    if (!venues.has(market.venue)) {
      return false;
    }
    if (selectedCategory && String(market.category).toLowerCase() !== selectedCategory) {
      return false;
    }
    if (onlyCrypto && !market.isCrypto) {
      return false;
    }
    if (onlyBinary && !market.isBinary) {
      return false;
    }
    if (minVolume > 0 && (market.volume ?? 0) < minVolume) {
      return false;
    }

    const closeTs = closeTimestamp(market);
    if (upcomingOnly) {
      if (closeTs === null || closeTs < now) {
        return false;
      }
    }
    if (closeFromMs !== null || closeToMs !== null) {
      if (closeTs === null) {
        return false;
      }
      if (closeFromMs !== null && closeTs < closeFromMs) {
        return false;
      }
      if (closeToMs !== null && closeTs > closeToMs) {
        return false;
      }
    }

    if (!search) {
      return true;
    }
    const haystack = `${market.title} ${market.subtitle ?? ""} ${market.category ?? ""}`.toLowerCase();
    return haystack.includes(search);
  });

  if (!search) {
    return sortMarkets(filtered, search);
  }
  return sortMarkets(filtered, search);
}

async function fetchRemoteSearch(query) {
  if (query.length < 2) {
    remoteSearchQuery = "";
    remoteSearchResults = [];
    render(currentSnapshot);
    return;
  }

  if (remoteSearchAbort) {
    remoteSearchAbort.abort();
  }
  remoteSearchAbort = new AbortController();
  const signal = remoteSearchAbort.signal;
  try {
    const response = await fetch(`/api/search-markets?q=${encodeURIComponent(query)}&limit=150`, {
      cache: "no-store",
      signal
    });
    if (!response.ok) {
      return;
    }
    const payload = await response.json();
    if (signal.aborted) {
      return;
    }
    remoteSearchQuery = normalizeSearchTerm(payload.query ?? query);
    remoteSearchResults = Array.isArray(payload.results) ? payload.results : [];
    render(currentSnapshot);
  } catch (error) {
    if (error?.name !== "AbortError") {
      console.error("Remote search failed", error);
    }
  }
}

function scheduleRemoteSearch() {
  const query = normalizeSearchTerm(elements.searchInput.value);
  if (remoteSearchTimer) {
    clearTimeout(remoteSearchTimer);
    remoteSearchTimer = null;
  }
  remoteSearchTimer = setTimeout(() => {
    remoteSearchTimer = null;
    void fetchRemoteSearch(query);
  }, 350);
}

function resetFilters() {
  elements.searchInput.value = "";
  elements.categorySelect.value = "";
  elements.closeFromInput.value = "";
  elements.closeToInput.value = "";
  elements.minVolumeSelect.value = "";
  elements.sortBySelect.value = "smart";
  elements.sortOrderSelect.value = "desc";
  elements.venuePolymarket.checked = true;
  elements.venueKalshi.checked = true;
  elements.cryptoOnly.checked = false;
  elements.binaryOnly.checked = false;
  elements.upcomingOnly.checked = false;
  remoteSearchQuery = "";
  remoteSearchResults = [];
  if (remoteSearchAbort) {
    remoteSearchAbort.abort();
    remoteSearchAbort = null;
  }
  if (currentSnapshot) {
    render(currentSnapshot);
  }
}

function renderHeader(snapshot) {
  const stats = snapshot?.stats ?? {};
  const errors = snapshot?.errors ?? {};
  const issueCount = Object.keys(errors).length;

  elements.marketCounts.textContent =
    `${stats.totalMarkets ?? 0} total markets · ` +
    `${stats.polymarketMarkets ?? 0} Polymarket · ` +
    `${stats.kalshiMarkets ?? 0} Kalshi`;

  const sourceLine =
    `Polymarket ${formatAge(snapshot?.lastUpdated?.polymarket)} · ` +
    `Kalshi ${formatAge(snapshot?.lastUpdated?.kalshi)} · ` +
    `Crypto ${formatAge(snapshot?.lastUpdated?.crypto)}`;

  elements.sourceUpdates.textContent =
    issueCount > 0 ? `${sourceLine} · ${issueCount} source warning(s)` : sourceLine;
}

function renderSpotCards(snapshot) {
  const rows = snapshot?.cryptoSpot ?? [];
  if (rows.length === 0) {
    elements.spotCards.innerHTML = `<div class="empty">No crypto spot data yet.</div>`;
    return;
  }
  elements.spotCards.innerHTML = rows
    .map((entry) => {
      const className = changeClass(entry.change5m);
      return `
        <article class="spot-card">
          <div class="spot-symbol">${escapeHtml(entry.symbol)}</div>
          <div class="spot-price">${moneyFormatter.format(entry.price)}</div>
          <div class="spot-change ${className}">${formatDollarChange(entry.change5m)} (5m)</div>
          <div class="spot-meta">${escapeHtml(entry.market)} · ${formatAge(entry.updatedAt)}</div>
        </article>
      `;
    })
    .join("");
}

function renderCategoryOptions(snapshot) {
  const markets = snapshot?.markets ?? [];
  const categories = [...new Set(markets.map((market) => market.category).filter(Boolean))]
    .map((category) => String(category))
    .sort((left, right) => left.localeCompare(right));

  const selected = elements.categorySelect.value;
  const currentValues = [...elements.categorySelect.options].map((option) => option.value);
  const nextValues = ["", ...categories];
  const unchanged =
    currentValues.length === nextValues.length &&
    currentValues.every((value, index) => value === nextValues[index]);

  if (unchanged) {
    return;
  }

  elements.categorySelect.innerHTML =
    `<option value="">All categories</option>` +
    categories.map((category) => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("");

  if (nextValues.includes(selected)) {
    elements.categorySelect.value = selected;
  }
}

function renderArbitrage(snapshot) {
  const rows = snapshot?.arbitrage ?? [];
  if (rows.length === 0) {
    elements.arbRows.innerHTML = `<tr><td colspan="7" class="empty">No high-confidence opportunities found yet.</td></tr>`;
    return;
  }

  elements.arbRows.innerHTML = rows
    .map((candidate) => {
      const strategy =
        `Buy YES on ${candidate.buyYesVenue}, ` + `buy NO on ${candidate.buyNoVenue}`;
      return `
        <tr>
          <td>${marketLink(candidate.polyMarket.title, candidate.polyMarket.url)}</td>
          <td>${marketLink(candidate.kalshiMarket.title, candidate.kalshiMarket.url)}</td>
          <td>${formatProbability(candidate.polyYes)}</td>
          <td>${formatProbability(candidate.kalshiYes)}</td>
          <td class="positive">+${(candidate.edge * 100).toFixed(2)} pts</td>
          <td>${(candidate.similarity * 100).toFixed(0)}%</td>
          <td>${escapeHtml(strategy)}</td>
        </tr>
      `;
    })
    .join("");
}

function renderAllMarkets(snapshot) {
  const rows = filteredMarkets(snapshot);
  if (rows.length === 0) {
    elements.allMarketRows.innerHTML = `<tr><td colspan="8" class="empty">No markets match the current filters.</td></tr>`;
    return;
  }

  elements.allMarketRows.innerHTML = rows
    .map((market) => {
      const yesCell = market.isBinary
        ? formatProbability(market.yesPrice)
        : escapeHtml(market.outcomeSummary || "--");
      const noCell = market.isBinary ? formatProbability(market.noPrice) : "--";

      return `
        <tr>
          <td><span class="venue ${escapeHtml(market.venue)}">${escapeHtml(market.venue)}</span></td>
          <td>${marketCell(market)}</td>
          <td>${escapeHtml(market.category ?? "Other")}</td>
          <td>${yesCell}</td>
          <td>${noCell}</td>
          <td class="${changeClass(market.change5m)}">${formatProbChange(market.change5m)}</td>
          <td>${formatVolume(market.volume)}</td>
          <td>${formatDate(market.closeTime)}</td>
        </tr>
      `;
    })
    .join("");
}

function render(snapshot) {
  if (!snapshot) {
    return;
  }
  renderHeader(snapshot);
  renderCategoryOptions(snapshot);
  renderSpotCards(snapshot);
  renderArbitrage(snapshot);
  renderAllMarkets(snapshot);
}

function setConnectionState(status) {
  elements.connectionState.textContent = status;
  elements.signalDot.dataset.state = status.toLowerCase();
}

function scheduleReconnect() {
  if (reconnectTimer) {
    return;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectStream();
  }, 2000);
}

function connectStream() {
  if (stream) {
    stream.close();
  }
  setConnectionState("Reconnecting");
  stream = new EventSource("/api/stream");

  stream.onopen = () => {
    setConnectionState("Live");
  };

  stream.onmessage = (event) => {
    try {
      const payload = JSON.parse(event.data);
      currentSnapshot = payload;
      render(currentSnapshot);
    } catch (error) {
      console.error("Failed to parse stream payload", error);
    }
  };

  stream.onerror = () => {
    setConnectionState("Reconnecting");
    stream.close();
    scheduleReconnect();
  };
}

function wireFilters() {
  const rerender = () => {
    if (currentSnapshot) {
      render(currentSnapshot);
    }
  };

  elements.searchInput.addEventListener("input", () => {
    scheduleRemoteSearch();
    rerender();
  });
  elements.categorySelect.addEventListener("change", rerender);
  elements.closeFromInput.addEventListener("change", rerender);
  elements.closeToInput.addEventListener("change", rerender);
  elements.minVolumeSelect.addEventListener("change", rerender);
  elements.sortBySelect.addEventListener("change", rerender);
  elements.sortOrderSelect.addEventListener("change", rerender);
  elements.venuePolymarket.addEventListener("change", rerender);
  elements.venueKalshi.addEventListener("change", rerender);
  elements.cryptoOnly.addEventListener("change", rerender);
  elements.binaryOnly.addEventListener("change", rerender);
  elements.upcomingOnly.addEventListener("change", rerender);
  elements.resetFilters.addEventListener("click", resetFilters);
}

async function loadInitialSnapshot() {
  try {
    const response = await fetch("/api/snapshot", { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`Snapshot request failed (${response.status})`);
    }
    currentSnapshot = await response.json();
    render(currentSnapshot);
  } catch (error) {
    console.error("Failed to load initial snapshot", error);
  }
}

async function init() {
  setConnectionState("Connecting");
  wireFilters();
  await loadInitialSnapshot();
  connectStream();
  setInterval(() => {
    if (currentSnapshot) {
      renderHeader(currentSnapshot);
    }
  }, 1000);
}

void init();
