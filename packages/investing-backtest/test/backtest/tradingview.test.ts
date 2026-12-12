import { describe, expect, it } from "vitest";
import {
  BACKTEST_CATALOG,
  DEFAULT_COSTS,
  TRADINGVIEW_PORT_IDS,
  atr,
  ema,
  keltnerActions,
  loadFixtureBars,
  rma,
  runBacktests,
  utBotActions,
  type Bar,
} from "investing-backtest";
import algoStrategies from "../../../investing-algo/src/algo-stategies/algo-strategies.json";

const bar = (i: number, close: number, spread = 1): Bar => ({
  date: `2024-01-${String(i + 1).padStart(2, "0")}`,
  open: close,
  high: close + spread,
  low: close - spread,
  close,
  volume: 1000,
});

describe("Pine indicator definitions", () => {
  it("seeds ta.ema with the simple average of the first `length` values", () => {
    const out = ema([1, 2, 3, 4], 2);
    expect(out[0]).toBeNaN();
    expect(out.slice(1)).toEqual([1.5, 2.5, 3.5]);
  });

  it("seeds ta.rma the same way and then smooths with 1/length", () => {
    const out = rma([1, 2, 3, 4], 2);
    expect(out[0]).toBeNaN();
    expect(out.slice(1)).toEqual([1.5, 2.25, 3.125]);
  });

  it("computes ta.atr from the true range, using high - low on the first bar", () => {
    const bars = [bar(0, 10), bar(1, 14), bar(2, 14)];
    // True ranges: 2, max(2, |15-10|, |13-10|) = 5, 2.
    expect(atr(bars, 2).slice(1)).toEqual([3.5, 2.75]);
  });
});

describe("UT Bot port", () => {
  // Decline (price under the stop), rally (crosses above it), then a sharp drop.
  // A flat start would never buy: the close must cross the stop from below.
  const rally = Array.from({ length: 40 }, (_, i) => {
    const close = i < 15 ? 130 - i * 2 : i < 28 ? 102 + (i - 14) * 3 : 141 - (i - 27) * 5;
    return bar(i, close);
  });

  it("emits nothing before the ATR warmup", () => {
    expect(utBotActions(rally, 1, 10).slice(0, 10).every((a) => a === 0)).toBe(true);
  });

  it("buys during the rally and exits once the drop crosses the trailing stop", () => {
    const actions = utBotActions(rally, 1, 10);
    const firstBuy = actions.indexOf(1);
    const exitAfter = actions.indexOf(-1, firstBuy);
    expect(firstBuy).toBeGreaterThanOrEqual(15);
    expect(firstBuy).toBeLessThan(28);
    expect(exitAfter).toBeGreaterThanOrEqual(28);
  });

  it("never looks ahead: each bar's action is the same with later bars removed", () => {
    const full = utBotActions(rally, 1, 10);
    for (let k = 1; k <= rally.length; k++) {
      expect(utBotActions(rally.slice(0, k), 1, 10)).toEqual(full.slice(0, k));
    }
  });
});

describe("Keltner Channels port", () => {
  const flat = Array.from({ length: 30 }, (_, i) => bar(i, 100));
  const bars = [...flat, bar(30, 110), bar(31, 80)];

  it("buys the close that breaks above the upper band and sells the close that breaks below the lower band", () => {
    const actions = keltnerActions(bars, 20, 2, 10);
    // Bar 30: EMA 100.95 + 2 x ATR 2.9 = 106.75 < 110. Bar 31: lower band 87.5 > 80.
    expect(actions.slice(0, 30).every((a) => a === 0)).toBe(true);
    expect(actions[30]).toBe(1);
    expect(actions[31]).toBe(-1);
  });

  it("never looks ahead", () => {
    const full = keltnerActions(bars, 20, 2, 10);
    for (let k = 1; k <= bars.length; k++) {
      expect(keltnerActions(bars.slice(0, k), 20, 2, 10)).toEqual(full.slice(0, k));
    }
  });
});

describe("TradingView ports in the catalog", () => {
  it("use the script's url as id, so each matches an entry in algo-strategies.json", () => {
    const urls = new Set((algoStrategies as { url: string }[]).map((s) => s.url));
    expect(TRADINGVIEW_PORT_IDS.length).toBe(2);
    for (const id of TRADINGVIEW_PORT_IDS) expect(urls.has(id)).toBe(true);
  });

  it("run on recorded SPY bars through the shared engine", () => {
    const bars = loadFixtureBars("SPY", "2023-01-01", "2024-12-31")!;
    const results = runBacktests({
      assetClass: "equity",
      bars,
      initialCapital: 100_000,
      costs: DEFAULT_COSTS,
      strategyIds: [...TRADINGVIEW_PORT_IDS],
    });
    expect(results.map((r) => r.status)).toEqual(["ok", "ok"]);
    for (const r of results) {
      if (r.status !== "ok") continue;
      expect(r.metrics.totalTrades).toBeGreaterThan(0);
      expect(r.metrics.roundTripReturns).toHaveLength(r.metrics.totalTrades);
    }
  });

  it("report the prediction-market check like any other equity strategy", () => {
    const ports = BACKTEST_CATALOG.filter((s) => TRADINGVIEW_PORT_IDS.includes(s.id));
    const results = runBacktests(
      { assetClass: "prediction-market", bars: [], initialCapital: 1000, costs: DEFAULT_COSTS, strategyIds: "all" },
      ports,
    );
    expect(results.every((r) => r.status === "unavailable" && r.reason === "unsupported-asset")).toBe(true);
  });
});
