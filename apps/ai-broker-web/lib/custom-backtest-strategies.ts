/**
 * Catalog entries for the strategies in `investing-stocks/src/strategies`, so
 * the backtest route runs them through the same `investing-backtest` engine
 * and cost model as every other strategy.
 *
 * Each entry only turns OHLC bars into per-bar actions: `1` = buy, `-1` =
 * sell, `0` = hold. Fills, fees, slippage and sizing happen in
 * `investing-backtest`'s `simulate`. The engine is long-only, so only long
 * entries and long exits become actions.
 *
 * They are composed here rather than added to `BACKTEST_CATALOG` because
 * `investing-stocks` depends on `investing-db` and the data providers, which
 * the backtest package should not pull in.
 */
import { evaluateAevciStrategy, evaluateBbRsiBreakout, evaluateEmaCrossover } from 'investing-stocks'
import type { Action, Bar, BacktestStrategy } from 'investing-backtest'
import { CUSTOM_TECHNICAL_STRATEGIES } from '@/lib/technical-strategies'

/** The bar shape the investing-stocks evaluators read. */
function toStockBars(bars: Bar[]) {
  return bars.map((bar) => ({
    date: `${bar.date}T00:00:00.000Z`,
    close: bar.close,
    high: bar.high,
    low: bar.low,
  }))
}

const fromSignal = (action: string): Action => (action === 'BUY' ? 1 : action === 'SELL' ? -1 : 0)

/** EMA 9/20 crossover with a 200 EMA trend filter. Already long-only. */
function emaCrossoverActions(bars: Bar[]): Action[] {
  return evaluateEmaCrossover(toStockBars(bars)).map((signal) => fromSignal(signal.action))
}

/**
 * BB + RSI breakout. The strategy is bidirectional and emits at most one
 * position change per bar, so walking its signals with the same position state
 * tells a long entry or exit apart from a short entry or cover. Only the long
 * leg is kept; short entries and covers become holds.
 */
function bbRsiBreakoutActions(bars: Bar[]): Action[] {
  let position: 'none' | 'long' | 'short' = 'none'
  return evaluateBbRsiBreakout(toStockBars(bars)).map((signal): Action => {
    if (signal.action === 'BUY') {
      if (position === 'none') {
        position = 'long'
        return 1
      }
      position = 'none' // cover short
      return 0
    }
    if (signal.action === 'SELL') {
      if (position === 'long') {
        position = 'none'
        return -1
      }
      position = 'short' // short entry
      return 0
    }
    return 0
  })
}

/** Adaptive Efficiency & Volatility-Normalized Conviction Index (AEVCI). Long-only. */
function aevciActions(bars: Bar[]): Action[] {
  return evaluateAevciStrategy(toStockBars(bars)).map((signal) => fromSignal(signal.action))
}

/** Signal function and warmup per strategy. Warmup is the longest lookback plus one bar. */
const RUNNERS: Record<string, { signals: (bars: Bar[]) => Action[]; minBars: number }> = {
  'ema-crossover': { signals: emaCrossoverActions, minBars: 201 },
  'bb-rsi-breakout': { signals: bbRsiBreakoutActions, minBars: 31 },
  'adaptive-efficiency-conviction': { signals: aevciActions, minBars: 15 },
}

export const CUSTOM_BACKTEST_STRATEGIES: readonly BacktestStrategy[] = CUSTOM_TECHNICAL_STRATEGIES.map(
  ({ id, name, description }) => {
    const runner = RUNNERS[id]
    if (!runner) throw new Error(`No backtest runner for custom strategy "${id}"`)
    return {
      id,
      name,
      description,
      provider: 'builtin',
      assetClasses: ['equity'],
      minBars: runner.minBars,
      params: [],
      signals: (bars) => runner.signals(bars),
    }
  },
)
