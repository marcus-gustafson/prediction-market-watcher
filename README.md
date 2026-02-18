# prediction-market-watcher

Real-time web app for monitoring and comparing prices across:
- Polymarket open markets
- Kalshi open markets
- BTC/ETH spot (Binance primary, Coinbase fallback)

This project is view-only (no trading API integration).

## Features

- Live updates via SSE (`/api/stream`)
- Combined market table across Polymarket + Kalshi
- Filters for venue, category, crypto-only, binary-only, upcoming-only, close datetime range, minimum volume
- Sorting by smart rank, close time, volume, 5m change, yes price, and title
- On-demand search that fetches additional matching markets from upstream APIs
- 5-minute change tracking for market probabilities and BTC/ETH spot
- Arbitrage lead table (heuristic only)
- Dedicated rate-limit dashboard at `/rate-limits.html`

## Requirements

- Node.js 18+

## Quick Start

```bash
cp .env.example .env
npm start
```

Open:
- Main dashboard: `http://127.0.0.1:3000/`
- Rate-limit dashboard: `http://127.0.0.1:3000/rate-limits.html`

## Configuration

`.env` is loaded automatically at server startup.

| Variable | Default | Purpose |
|---|---:|---|
| `HOST` | `127.0.0.1` | Bind address |
| `PORT` | `3000` | HTTP port |
| `POLYMARKET_LIMIT` | `2000` | Max Polymarket markets kept in memory |
| `POLYMARKET_PAGE_SIZE` | `500` | Polymarket page size |
| `KALSHI_LIMIT` | `2000` | Max Kalshi markets kept in memory |
| `POLYMARKET_POLL_MS` | `8000` | Polymarket refresh interval |
| `KALSHI_POLL_MS` | `30000` | Kalshi refresh interval |
| `CRYPTO_POLL_MS` | `3000` | BTC/ETH spot refresh interval |
| `MIN_ARB_EDGE` | `0.03` | Min cross-venue edge for arbitrage leads |
| `SEARCH_MAX_RESULTS` | `150` | Max results returned by search endpoint |
| `SEARCH_POLYMARKET_SCAN_LIMIT` | `6000` | Max Polymarket rows scanned for on-demand search |
| `SEARCH_KALSHI_SCAN_LIMIT` | `4000` | Max Kalshi rows scanned for on-demand search |
| `STALE_MARKET_GRACE_MS` | `7200000` | Hide stale ended markets in smart search |
| `KALSHI_EVENT_SCAN_LIMIT` | `200` | Max open Kalshi events scanned to discover series |
| `KALSHI_SERIES_PAGE_SIZE` | `120` | Max markets pulled per Kalshi series call |
| `KALSHI_SERIES_PER_REFRESH` | `4` | Number of Kalshi series refreshed per cycle |
| `KALSHI_EVENTS_CACHE_MS` | `600000` | Cache TTL for Kalshi discovered series |
| `SEARCH_KALSHI_SERIES_LIMIT` | `8` | Max Kalshi series scanned per search |
| `KALSHI_429_BACKOFF_MS` | `120000` | Backoff duration after Kalshi 429 |

## HTTP Endpoints

- `GET /health` - liveness check
- `GET /api/snapshot` - current dashboard state
- `GET /api/stream` - SSE stream of snapshots
- `GET /api/search-markets?q=<query>&limit=<n>` - on-demand search fetch
- `GET /api/rate-limits` - per-source request/failure/429 diagnostics

## Notes and Limitations

- Arbitrage rows are leads, not guarantees. Always verify market semantics, fees, and settlement rules.
- Kalshi contract deep links can be brittle; links currently route to stable series pages to avoid frequent 404/page-not-found outcomes.
- Very high `POLYMARKET_LIMIT`/`KALSHI_LIMIT` values increase warm-up time and upstream request volume.

## Troubleshooting

If startup shows `Port 3000 is already in use`:

PowerShell:
```powershell
Get-NetTCPConnection -LocalPort 3000 | Select-Object OwningProcess
Stop-Process -Id <PID> -Force
```

Or set a different port in `.env`:
```env
PORT=3001
```

If Kalshi or Polymarket starts returning rate-limit errors, lower polling pressure first:
- Increase `KALSHI_POLL_MS`
- Reduce `KALSHI_SERIES_PER_REFRESH`
- Reduce `POLYMARKET_LIMIT` / `KALSHI_LIMIT`

Then monitor `/rate-limits.html`.

## License

MIT. See `LICENSE`.
