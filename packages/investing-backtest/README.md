# investing-backtest

The per-stock backtest engine. Every strategy the stock page can backtest runs through this package, whether it is a built-in indicator, an `investing-stocks` strategy, a port of a bot from `third-party-trading-bots/`, or a port of a TradingView script. All of them use one simulator and one cost model, so their results can be compared side by side.

Backtests never place orders and need no broker credentials or API keys.

## Request path

```
stock page (StrategiesTab)
  └─ GET  /api/backtest-technical   → describeCatalog("equity"): strategies, params, availability
  └─ POST /api/backtest-technical   → bars (live Yahoo or recorded fixtures)
                                       → runBacktests(request, catalog)
                                           → strategy.signals(bars, params)   one action per bar
                                           → simulate(bars, actions, capital, costs)
```

The route in `apps/ai-broker-web` only validates the request, loads bars and shapes the response. It holds no trading logic.

## Public API

| Export | What it does |
|---|---|
| `runBacktests(request, catalog?)` | Runs the requested strategy ids (or `"all"`) over the same bars and costs. Every id gets exactly one result: `ok` with metrics, `unavailable` with a reason, or `failed` with the error. One strategy throwing never affects another. |
| `simulate(bars, actions, capital, costs)` | Long-only simulator. Fills at the bar's close, moved against the trader by `slippageBps`, and pays `feeBps` of each fill's value. Each entry commits `positionSizePct` of available cash. A position still open on the last bar is closed there. |
| `BACKTEST_CATALOG`, `describeCatalog(assetClass)` | The strategies, and each one's availability for an asset class (without its signal function). |
| `checkAvailability`, `resolveParams` | Asset-class and history checks; parameter overrides clamped to each param's range. |
| `DEFAULT_COSTS`, `COST_LIMITS`, `validateCosts` | Fee 5 bps, slippage 5 bps, position size 100%. Limits: fee and slippage 0–500 bps, size 1–100%. |
| `loadFixtureBars`, `FIXTURE_SYMBOLS` | Recorded Yahoo daily bars for AAPL, MSFT and SPY, 2022-01-03 to 2024-12-31, bundled as JSON so they work on Cloudflare Workers. Returns `null` for an unrecorded symbol, never generated data. |
| `normalizeBars(rows)` | Provider rows to clean, sorted, one-per-day bars. |
| `toAgentTradeSignal(result, asOf)` | A backtest result as the trading agents' `TradeSignal` (`investing-core`). |
| `TRADINGVIEW_PORT_IDS` | Ids of TradingView scripts in `investing-algo` that have a port here. |

Metrics per strategy: final value, total return, round trips, wins and losses, win rate, max drawdown, annualized Sharpe, every fill, and `roundTripReturns` (net return of each round trip, which the web app turns into a forecaster trust score).

## The catalog

| Strategies | Source | Assets |
|---|---|---|
| 24 indicatorts strategies (`buy-hold`, `macd`, …) | `strategies/indicatorts.ts` | equity |
| Hedge-fund technicals | Port of `ai-hedge-fund/src/agents/technicals.py`; daily actions match the Python agent on recorded fixtures | equity |
| Kalshi momentum | Port from `kalshi-bot-api` | prediction-market only. On a stock it is reported as unavailable with the reason. |
| UT Bot, Keltner Channels breakout | Ports of TradingView scripts, see below | equity |

The web app adds three strategies from `investing-stocks` (EMA crossover, BB + RSI breakout, AEVCI) in `apps/ai-broker-web/lib/custom-backtest-strategies.ts`. They are not added here because `investing-stocks` depends on `investing-db`.

### TradingView ports

`strategies/tradingview.ts` reimplements two of the 23 strategy scripts in `investing-algo/src/algo-stategies/algo-strategies.json`. Indicators follow Pine's definitions (`ta.ema` and `ta.rma` seeded with a simple average, `ta.atr` as the RMA of true range). Two differences from TradingView apply to both ports:

- Pine fills a market order at the next bar's open; here fills happen at the signal bar's close.
- Where the script reverses into a short, the port exits the long and stays flat.

| Port | Fidelity |
|---|---|
| UT Bot (`yn4Tqapn-N1E-UTBOAT`) | Same trailing stop and crossover rules. Leaves out the optional Heikin Ashi source. |
| Keltner Channels (`SYuloc1g-Keltner-Channels-Strategy-New`) | Approximation. The script enters with a stop order above the breakout bar's high and cancels it if price falls back under the average. The port enters at the breakout bar's close and exits when the close breaks the lower band. |

The other 21 strategy scripts and 217 indicator scripts are listed on the stock page as not backtestable, each with that reason.

## Adding a strategy

1. Implement `BacktestStrategy`: `signals(bars, params)` returns one action per bar (`1` buy, `-1` sell, `0` hold), and bar `i` may only read bars `0..i`.
2. Set `assetClasses`, `minBars` (the warmup, so too short a range is reported as unavailable instead of producing an empty result) and any `params` users may tune.
3. Add it to `BACKTEST_CATALOG` in `src/catalog.ts`, with a test that includes a look-ahead check (each bar's action unchanged when later bars are removed; see `test/backtest/tradingview.test.ts`).

The stock page and `/api/backtest-technical` pick it up with no further changes.

## Commands

```bash
bun run demo                              # every strategy on recorded SPY bars, offline
bun run demo AAPL 2023-01-01 2024-12-31   # another recorded symbol or range
bun run test
bun run build                             # dist/, consumed by other workspaces
```

To re-record the fixtures (needs network): `bun packages/investing/scripts/record-backtest-fixtures.ts`.
