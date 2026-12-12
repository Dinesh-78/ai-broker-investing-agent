# Backtest integration audit (master @ 2880dd4, 2026-12-11)

This audit covers steps 1 and 2 of the third-party bots assessment. Earlier submissions merged into `master` already inventory all ten bots ([ASSESSMENT_SUBMISSION.md](ASSESSMENT_SUBMISSION.md), [third-party-trading-bots-overview.md](third-party-trading-bots-overview.md)). This document does not repeat that inventory. It checks the merged work against the brief and against the code as it stands after the package split in #236, then lists the gaps the follow-up work will close.

## 1. Local setup

| Step | Result |
|---|---|
| Toolchain | bun 1.3.11 (pinned), Node 24, Windows 11. The README still shows `npm`; AGENTS.md is correct that bun is required. |
| `bun install` | Exit 0. 6,095 packages in about 32 minutes on a cold cache. Warnings are peer-dependency only (React 19, `@opentelemetry/api`). Writes `bun.lock`, which `.gitignore` already excludes. |
| `turbo run test --filter=investing-backtest --filter=investing-strategy-signals --filter=investing` | All pass: 51, 326 and 119 tests. |
| `apps/ai-broker-web` `lib/__tests__/backtest-{request,metrics}.test.ts` | 48 of 48 pass. |
| `apps/ai-broker-web` `app/api/backtest-technical/__tests__` | **Fails on master.** See section 3, items 1 and 2. |

No API key is needed to run the backtest path locally. Every key in `apps/ai-broker-web/.env.example` (Google OAuth, Stripe, Groq/OpenAI/Google models, Cloudflare D1 and Turnstile) belongs to a feature outside backtesting.

### Running the vendored bots natively

None of these bots is needed for the integration, because the TypeScript ports in `investing-strategy-signals` replace them. This table records what running each original would take.

| Bot | Toolchain | Credentials or services | Blocker found |
|---|---|---|---|
| ai-hedge-fund | Python 3.11+, Poetry | `FINANCIAL_DATASETS_API_KEY` plus one LLM key (Groq has a free tier) | The backtester prompts for a model interactively. |
| debate-agents | Python | `GOOGLE_API_KEY` or `OPENAI_API_KEY`; optional Finnhub, FMP, EODHD, Alpha Vantage and Tavily keys | Some imports expect a `src.*` package layout that is not present. |
| Kalshi-Vibe-Bot | Python (FastAPI) plus a Vite frontend | Kalshi keys, `GEMINI_API_KEY`, `XAI_API_KEY` | Paper mode still needs live market data. |
| Polymarket-BTC-15-Minute | Python, `nautilus_trader==1.222.0`, Redis | `POLYMARKET_PK`/`API_KEY`/`SECRET`/`PASSPHRASE`, `REDIS_HOST` | `requirements.txt` is UTF-16 encoded, which `pip install -r` cannot read. It also pins the Windows-only `pywin32`. |
| Prediction-Markets-Toolkits | Rust (cargo, Tokio) | Polymarket keys and Polygon RPC | cargo is not installed. The mock CLI still connects to Polygon. |
| poly-bot-gabagool | Node with ts-node | `PRIVATE_KEY` (Polygon wallet), `CLOB_API_URL` | Has no mode that runs without credentials. |
| poly-bot-openclaw | Node 22 | `EVM_PRIVATE_KEY`, `SIDEX_TOKEN`, Ollama | `npm test` is a placeholder that exits 1. |
| polymarket-exec-api (pmxt) | Node 18+ / Python | Per-venue keys | The generated `pmxt_internal` module is missing from the Python SDK. |
| kalshi-bot-api | Python 3.9+ | Kalshi key ID and private key | None. It is an SDK, not a bot. |
| fin-data-api-python | Python 3.11 (OpenBB) | Per provider; yfinance needs no key | Per-provider dependencies are not declared in the root manifest. |

## 2. How backtesting is wired today

```
stock/[symbol] page
  └─ StrategiesTab (components/investing/tabs/strategies-tab.tsx)
       ├─ GET  /api/strategies          → indicatorts + registeredSources + Pine list
       └─ POST /api/backtest-technical  → bars, then signals, then calculateMetrics() in the route

packages/investing-backtest   (BACKTEST_CATALOG, CostModel, simulate, runBacktests, fixtures)
  └─ imported by nothing in apps/ (only listed in package.json and the vite and tsconfig aliases)
```

## 3. Findings

Findings are ordered by how directly they break a requirement in the brief.

1. **When live data fails, the route silently invents prices.** With `demoMode: false`, if the Yahoo fetch throws or returns nothing, the route substitutes `generateDeterministicBars()` output, which is a sine wave seeded from the ticker ([route.ts:314-318](../apps/ai-broker-web/app/api/backtest-technical/route.ts#L314-L318)). The response still says `demoMode: false` and has no field marking the data as synthetic, so the UI presents invented returns as real AAPL results. The brief says: "Do not … return fabricated results."
2. **The route test suite does not load on master.** [route.test.ts](../apps/ai-broker-web/app/api/backtest-technical/__tests__/route.test.ts) imports `investing-strategy-signals/test/strategy-signals/golden/hedge-fund-technicals-reference.json`, a path the package no longer exports after #236. All 17 route tests are skipped.
3. **`all-strategies.test.ts` fails 2 of 3.** Its stand-in for `investing-stocks` lacks `evaluateEmaCrossover`, `evaluateBbRsiBreakout` and `evaluateAevciStrategy`. Those strategies throw, and the route's per-strategy isolation reports them as failures. The isolation is working as intended; the test setup is what is broken.
4. **Trading logic is duplicated in the app.** The route fills trades, applies fees and slippage, and sizes positions in its own `calculateMetrics` ([route.ts:122](../apps/ai-broker-web/app/api/backtest-technical/route.ts#L122)) and in `lib/backtest-metrics.ts`. `packages/investing-backtest` already provides the same thing (`CostModel`, `simulate`, `runBacktests`) and is never called. The two cost models also disagree: the app accepts `feeBps` up to 1000 while the package caps it at 500, and they use different sizing semantics. The brief says: "Route backtest requests through packages/investing … Do not duplicate trading logic."
5. **Demo mode is generated, not fixture-backed.** `demoMode` uses the same sine-wave generator. Recorded fixtures for AAPL, MSFT and SPY already exist in `packages/investing-backtest/src/fixtures` (with a recorder script, `packages/investing/scripts/record-backtest-fixtures.ts`) but are unused.
6. **Dead component.** [backtest-panel.tsx](../apps/ai-broker-web/components/investing/backtest-panel.tsx) (486 lines) is not imported anywhere.
7. **Some assessment docs are out of date.** 4 of the 11 source paths cited in `ASSESSMENT_SUBMISSION.md` no longer exist after #236 (`packages/investing/src/strategy-signals/…` now lives in `packages/investing-strategy-signals/src/…`).
8. **240 TradingView strategies are listed but cannot run.** `investing-algo/…/algo-strategies.json` holds Pine Script source. `/api/strategies` lists these strategies as `backtestable: false`, which is honest, but none of them has been ported.

Confirmed working as the brief requires:
- One failing strategy does not stop the others (try/catch per strategy).
- Prediction-market bots appear in the selector with an explicit unsupported reason; they are neither hidden nor given invented results.
- The backtest path never calls a broker or needs live credentials.

## 4. Proposed scope for steps 3 to 6

| # | Change | Closes |
|---|---|---|
| A | Restore the route tests: fix the golden JSON import and complete the `investing-stocks` stand-in. | 2, 3 |
| B | Never substitute data silently. When live data fails, return a per-request error, or fall back only to a recorded fixture and say so in a `dataSource: "live" \| "fixture"` field that the UI shows as a badge. | 1 |
| C | Make demo mode load the recorded fixtures from `investing-backtest`. When a symbol has no fixture, report it as unavailable rather than generating data. | 5 |
| D | Route execution through `investing-backtest`: the app validates the request and maps results, and `simulate` / `runBacktests` do the fills, fees and sizing. Align the cost limits. | 4 |
| E | Port 2 or 3 Pine strategies from `algo-strategies.json` into `BACKTEST_CATALOG`, with tests against fixtures. | 8 |
| F | Remove `backtest-panel.tsx` and fix the stale paths. | 6, 7 |

## 5. Status

All six items (A to F) are done on branch `fix/backtest-data-honesty`.

| # | Change | Where |
|---|---|---|
| A | The route test suites load and pass again. The golden file is read through the `@/packages/` alias, and the `investing-stocks` stand-in keeps the real strategy exports. | `app/api/backtest-technical/__tests__/` |
| B | No data is ever substituted. A live-data failure returns `502` with the cause and a hint to use demo mode. Every successful response carries `dataSource: "live" \| "fixture"`, and the stock page shows it as a badge. | [lib/backtest-data.ts](../apps/ai-broker-web/lib/backtest-data.ts) |
| C | Demo mode reads the recorded AAPL, MSFT and SPY bars from `investing-backtest`. Any other symbol or range returns `422` and lists what is recorded. The stock page has a "Demo data" checkbox, which it lacked before. | same |
| D | The route holds no trading logic. Every strategy runs through `runBacktests` and `simulate` in `investing-backtest`. The route's own `calculateMetrics` and `lib/backtest-metrics.ts` are deleted. Cost limits and defaults come from the package (`COST_LIMITS`, `DEFAULT_COSTS`). The engine now reports `roundTripReturns`, which feed the trust score. | [route.ts](../apps/ai-broker-web/app/api/backtest-technical/route.ts) |
| E | Two TradingView scripts are ported and run by their script ids: UT Bot (same rules) and Keltner Channels (approximation, documented). `/api/strategies` marks exactly these as backtestable and gives every other script a "not ported yet" reason. | [tradingview.ts](../packages/investing-backtest/src/strategies/tradingview.ts) |
| F | The unused `backtest-panel.tsx` is deleted, and the moved paths in `ASSESSMENT_SUBMISSION.md` are fixed. | |

Further gaps against the brief, found while doing the above, are also closed:

- **Cost and position-size inputs on the stock page.** The API accepted them, but the page always sent the defaults.
- **Strategy parameters.** `POST` accepts `params` (overrides per strategy, clamped to each declared range). The page shows inputs for every selected strategy that has settings.
- **`GET /api/backtest-technical`.** The OpenAPI spec documented this catalog endpoint, but it did not exist. It now returns each strategy's availability for stocks, its params, the cost defaults and limits, and the demo symbols. The spec's `POST` section now describes the real request and the 400, 422, 500 and 502 responses (both spec copies).
- **Too-short history.** A strategy whose warmup is longer than the range is now reported as unavailable ("Needs at least 127 daily bars…") instead of returning a 0-trade result.
- **Stale results.** Results clear when a new run starts. The results header shows the settings the server used, not the current form values.

### Running it

Offline, from the command line:

```bash
cd packages/investing-backtest
bun run demo                              # every strategy on recorded SPY 2022–2024
bun run demo AAPL 2023-01-01 2024-12-31
```

This prints the comparison table, the strategies that could not run and why, and each third-party port's latest call as an agent `TradeSignal`.

In the app: `bun run dev`, open `/stock/AAPL`, go to the Algo Strategies tab and tick "Demo data". Choose dates within 2022-01-03 to 2024-12-31, select strategies (or Select All), optionally set fees, slippage, size and per-strategy parameters, then run.

### Verification

| Suite | Result |
|---|---|
| `investing-backtest` | 64 passed |
| `investing-strategy-signals` | 326 passed |
| `investing` | 119 passed |
| `investing-stocks` | 62 passed |
| `apps/ai-broker-web` | 1,007 passed, 9 failed. All 9 failures are in `lib/admin/__tests__/public-markets.test.ts`, `app/api/admin/markets/__tests__/route.test.ts` and `app/api/stocks/__tests__/search-routes.test.ts`; they fail identically on unmodified master and are unrelated. |
| `tsc --noEmit`, web app | 213 diagnostic lines, down from 215 on master; none in changed files |
| `tsc --noEmit`, `investing-backtest` | clean |

The stock page changes were checked by the type checker and through the API tests only; they have not been exercised in a browser.

### Not done

- `packages/ai-broker-api-client` is generated from the production spec (`openapi-ts` against `autoinvestment.broker/api`), so it picks up the new `/backtest-technical` schema after deploy, not locally. The MCP server's `post_backtest_technical` tool passes the body through unchanged and needs no edit.
- The other 21 TradingView strategy scripts are not ported. `pinets`, already a dependency of this package, could run Pine directly, but it is not used yet.
- The native third-party bots stay as vendored reference (AGENTS.md rule 5). Their logic runs through the TypeScript ports; the bots themselves are documented in section 1.
