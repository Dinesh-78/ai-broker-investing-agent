/**
 * TypeScript ports of TradingView Pine strategies listed in
 * `investing-algo/src/algo-stategies/algo-strategies.json`.
 *
 * Each strategy's `id` is the script's `url` in that file, so the stock page's
 * strategy list (which shows every TradingView script) can mark exactly these
 * entries as backtestable.
 *
 * The ports reimplement the published logic. They are not translations of the
 * Pine source. Indicators follow Pine's definitions: `ta.ema` and `ta.rma` are
 * seeded with the simple average of their first `length` values, and
 * `ta.atr(n)` is `ta.rma` of the true range, whose first value is high - low.
 *
 * Two differences from TradingView apply to every port, because this engine
 * is long-only and fills at the close of the signal bar:
 * - Pine fills a market order at the next bar's open. Here it fills at the
 *   close of the bar that produced the signal.
 * - Where the script reverses into a short, the port exits the long and stays
 *   flat.
 */
import type { BacktestStrategy } from "../strategy";
import type { Action, Bar } from "../types";

/** `ta.sma`-seeded exponential average with weight `alpha`. NaN until `length` values exist. */
function seededAverage(values: number[], length: number, alpha: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  let prev = NaN;
  for (let i = 0; i < values.length; i++) {
    if (i < length - 1) continue;
    if (Number.isNaN(prev)) {
      let sum = 0;
      for (let j = i - length + 1; j <= i; j++) sum += values[j];
      prev = sum / length;
    } else {
      prev = alpha * values[i] + (1 - alpha) * prev;
    }
    out[i] = prev;
  }
  return out;
}

/** Pine `ta.ema(source, length)`. */
export function ema(values: number[], length: number): number[] {
  return seededAverage(values, length, 2 / (length + 1));
}

/** Pine `ta.rma(source, length)` (Wilder's smoothing). */
export function rma(values: number[], length: number): number[] {
  return seededAverage(values, length, 1 / length);
}

/** Pine `ta.atr(length)`: Wilder-smoothed true range. */
export function atr(bars: Bar[], length: number): number[] {
  const trueRange = bars.map((bar, i) =>
    i === 0
      ? bar.high - bar.low
      : Math.max(
          bar.high - bar.low,
          Math.abs(bar.high - bars[i - 1].close),
          Math.abs(bar.low - bars[i - 1].close),
        ),
  );
  return rma(trueRange, length);
}

/** Pine `ta.crossover(a, b)` at bar `i`. False while either side is NaN. */
function crossover(a: number[], b: number[], i: number): boolean {
  return i > 0 && a[i] > b[i] && a[i - 1] <= b[i - 1];
}

const ALGO_STRATEGIES_FILE = "packages/investing-algo/src/algo-stategies/algo-strategies.json";

/**
 * UT Bot: an ATR trailing stop that ratchets with the trend. Buys when the
 * close crosses above the stop, exits when it crosses below.
 */
export function utBotActions(bars: Bar[], sensitivity: number, atrPeriod: number): Action[] {
  const close = bars.map((b) => b.close);
  const nLoss = atr(bars, atrPeriod).map((v) => sensitivity * v);
  const stop = new Array<number>(bars.length).fill(NaN);

  for (let i = 0; i < bars.length; i++) {
    const prevStop = i > 0 && !Number.isNaN(stop[i - 1]) ? stop[i - 1] : 0; // nz(xStop[1], 0)
    const src = close[i];
    const prevSrc = i > 0 ? close[i - 1] : NaN;
    if (Number.isNaN(nLoss[i])) continue;
    if (src > prevStop && prevSrc > prevStop) stop[i] = Math.max(prevStop, src - nLoss[i]);
    else if (src < prevStop && prevSrc < prevStop) stop[i] = Math.min(prevStop, src + nLoss[i]);
    else stop[i] = src > prevStop ? src - nLoss[i] : src + nLoss[i];
  }

  // ema(src, 1) is src itself.
  return bars.map((_, i): Action => {
    if (close[i] > stop[i] && crossover(close, stop, i)) return 1;
    if (close[i] < stop[i] && crossover(stop, close, i)) return -1;
    return 0;
  });
}

export const utBot: BacktestStrategy = {
  id: "yn4Tqapn-N1E-UTBOAT",
  name: "UT Bot (TradingView port)",
  description:
    "ATR trailing stop that ratchets with the trend: buys when the close crosses above the stop and " +
    "exits when it crosses below. Port of the TradingView script \"N1E_UTBOAT\" (UT Bot Strategy v5) by " +
    "swma4444, without the optional Heikin Ashi source. Long side only; fills at the signal bar's close.",
  provider: "third-party",
  source: { repo: "TradingView: swma4444/N1E_UTBOAT", file: ALGO_STRATEGIES_FILE, license: "published TradingView script; logic reimplemented" },
  assetClasses: ["equity"],
  minBars: 11,
  params: [
    { id: "sensitivity", label: "Key value (sensitivity)", default: 1, min: 0.1, max: 10, step: 0.1 },
    { id: "atrPeriod", label: "ATR period", default: 10, min: 2, max: 100, step: 1 },
  ],
  signals: (bars, params) => utBotActions(bars, params.sensitivity, Math.round(params.atrPeriod)),
};

/**
 * Keltner Channels breakout: EMA of the close with bands at a multiple of ATR.
 * Buys when the close crosses above the upper band and exits when it crosses
 * below the lower band.
 */
export function keltnerActions(bars: Bar[], length: number, multiplier: number, atrLength: number): Action[] {
  const close = bars.map((b) => b.close);
  const mid = ema(close, length);
  const range = atr(bars, atrLength);
  const upper = mid.map((m, i) => m + range[i] * multiplier);
  const lower = mid.map((m, i) => m - range[i] * multiplier);
  return bars.map((_, i): Action => {
    if (crossover(close, upper, i)) return 1;
    if (crossover(lower, close, i)) return -1; // ta.crossunder(close, lower)
    return 0;
  });
}

export const keltnerChannels: BacktestStrategy = {
  id: "SYuloc1g-Keltner-Channels-Strategy-New",
  name: "Keltner Channels breakout (TradingView port)",
  description:
    "EMA(20) with bands at 2 x ATR(10): buys when the close crosses above the upper band, exits when it " +
    "crosses below the lower band. Approximates the TradingView script \"Keltner Channels Strategy New\" " +
    "by agodovanik, which enters with a stop order above the breakout bar's high; here entry is at the " +
    "breakout bar's close. Long side only.",
  provider: "third-party",
  source: { repo: "TradingView: agodovanik/Keltner Channels Strategy New", file: ALGO_STRATEGIES_FILE, license: "published TradingView script; logic reimplemented" },
  assetClasses: ["equity"],
  minBars: 21,
  params: [
    { id: "length", label: "EMA length", default: 20, min: 2, max: 200, step: 1 },
    { id: "multiplier", label: "Band multiplier", default: 2, min: 0.5, max: 5, step: 0.1 },
    { id: "atrLength", label: "ATR length", default: 10, min: 2, max: 100, step: 1 },
  ],
  signals: (bars, params) =>
    keltnerActions(bars, Math.round(params.length), params.multiplier, Math.round(params.atrLength)),
};

/** Every ported TradingView strategy, for the catalog. */
export const tradingViewStrategies: BacktestStrategy[] = [utBot, keltnerChannels];
