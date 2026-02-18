const elements = {
  signalDot: document.querySelector("#signal-dot"),
  connectionState: document.querySelector("#connection-state"),
  refreshMeta: document.querySelector("#refresh-meta"),
  errorMeta: document.querySelector("#error-meta"),
  kalshiBackoff: document.querySelector("#kalshi-backoff"),
  kalshiBackoffUntil: document.querySelector("#kalshi-backoff-until"),
  total429: document.querySelector("#total-429"),
  sourceCount: document.querySelector("#source-count"),
  configLine: document.querySelector("#config-line"),
  rows: document.querySelector("#rate-limit-rows")
};

let lastPayload = null;
let pollingTimer = null;

function setConnectionState(status) {
  elements.connectionState.textContent = status;
  elements.signalDot.dataset.state = status.toLowerCase();
}

function formatTimestamp(value) {
  if (!value) {
    return "--";
  }
  return new Date(value).toLocaleString();
}

function formatAge(value) {
  if (!value) {
    return "never";
  }
  const delta = Math.max(0, Date.now() - value);
  const seconds = Math.round(delta / 1000);
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours}h ago`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function statusSummary(statusCounts) {
  const pairs = Object.entries(statusCounts ?? {})
    .filter(([, count]) => Number.isFinite(count) && count > 0)
    .map(([code, count]) => [Number(code), count])
    .sort((left, right) => left[0] - right[0]);

  if (pairs.length === 0) {
    return "--";
  }
  return pairs.map(([code, count]) => `${code}:${count}`).join(" · ");
}

function renderSummary(payload) {
  const sources = Object.values(payload?.sources ?? {});
  const total429 = sources.reduce((sum, stats) => sum + (Number(stats?.rateLimitedCount) || 0), 0);

  const remaining = Number(payload?.kalshiBackoffRemainingMs) || 0;
  if (remaining > 0) {
    elements.kalshiBackoff.textContent = `${Math.ceil(remaining / 1000)}s remaining`;
    elements.kalshiBackoff.className = "summary-value negative";
  } else {
    elements.kalshiBackoff.textContent = "Not active";
    elements.kalshiBackoff.className = "summary-value positive";
  }

  elements.kalshiBackoffUntil.textContent = `Until: ${formatTimestamp(payload?.kalshiBackoffUntil)}`;
  elements.total429.textContent = String(total429);
  elements.sourceCount.textContent = String(sources.length);

  const cfg = payload?.config ?? {};
  elements.configLine.textContent =
    `Poll(ms): poly ${cfg.polymarketPollMs ?? "--"}, kalshi ${cfg.kalshiPollMs ?? "--"}, crypto ${cfg.cryptoPollMs ?? "--"}` +
    ` | Limits: poly ${cfg.polymarketLimit ?? "--"}, kalshi ${cfg.kalshiLimit ?? "--"}` +
    ` | Kalshi 429 backoff ${cfg.kalshi429BackoffMs ?? "--"}ms`;
}

function renderTable(payload) {
  const rows = Object.entries(payload?.sources ?? {}).sort((left, right) => {
    const leftStats = left[1] ?? {};
    const rightStats = right[1] ?? {};
    const leftScore = (Number(leftStats.rateLimitedCount) || 0) * 10 + (Number(leftStats.failures) || 0);
    const rightScore = (Number(rightStats.rateLimitedCount) || 0) * 10 + (Number(rightStats.failures) || 0);
    if (leftScore !== rightScore) {
      return rightScore - leftScore;
    }
    return String(left[0]).localeCompare(String(right[0]));
  });

  if (rows.length === 0) {
    elements.rows.innerHTML = '<tr><td colspan="10" class="empty">No source diagnostics available yet.</td></tr>';
    return;
  }

  elements.rows.innerHTML = rows
    .map(([source, stats]) => {
      const failures = Number(stats?.failures) || 0;
      const rate429 = Number(stats?.rateLimitedCount) || 0;
      const failureClass = failures > 0 ? "negative" : "neutral";
      const rateClass = rate429 > 0 ? "negative" : "neutral";
      const lastError = stats?.lastError ? escapeHtml(stats.lastError) : "--";
      return `
        <tr>
          <td><code>${escapeHtml(source)}</code></td>
          <td>${Number(stats?.requests) || 0}</td>
          <td class="positive">${Number(stats?.successes) || 0}</td>
          <td class="${failureClass}">${failures}</td>
          <td class="${rateClass}">${rate429}</td>
          <td>${escapeHtml(statusSummary(stats?.statusCounts))}</td>
          <td title="${escapeHtml(formatTimestamp(stats?.lastRequestAt))}">${escapeHtml(formatAge(stats?.lastRequestAt))}</td>
          <td title="${escapeHtml(formatTimestamp(stats?.lastSuccessAt))}">${escapeHtml(formatAge(stats?.lastSuccessAt))}</td>
          <td title="${escapeHtml(formatTimestamp(stats?.lastFailureAt))}">${escapeHtml(formatAge(stats?.lastFailureAt))}</td>
          <td class="rate-error-cell" title="${lastError}">${lastError}</td>
        </tr>
      `;
    })
    .join("");
}

function render(payload) {
  renderSummary(payload);
  renderTable(payload);

  const sourceErrorCount = Object.keys(payload?.errors ?? {}).length;
  elements.refreshMeta.textContent = `Last refresh: ${formatAge(payload?.timestamp)} (${formatTimestamp(payload?.timestamp)})`;
  elements.errorMeta.textContent =
    sourceErrorCount > 0 ? `${sourceErrorCount} source error(s) currently active` : "No source errors currently active";
}

async function poll() {
  try {
    const response = await fetch("/api/rate-limits", { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const payload = await response.json();
    lastPayload = payload;
    setConnectionState("Live");
    render(payload);
  } catch (error) {
    setConnectionState("Reconnecting");
    if (lastPayload) {
      elements.refreshMeta.textContent = `Last successful refresh: ${formatAge(lastPayload.timestamp)}`;
    } else {
      elements.refreshMeta.textContent = "No successful refresh yet";
    }
    elements.errorMeta.textContent = String(error?.message ?? error);
  }
}

function startPolling() {
  if (pollingTimer) {
    clearInterval(pollingTimer);
  }
  pollingTimer = setInterval(() => {
    void poll();
  }, 2000);
}

async function init() {
  setConnectionState("Connecting");
  await poll();
  startPolling();
}

void init();
