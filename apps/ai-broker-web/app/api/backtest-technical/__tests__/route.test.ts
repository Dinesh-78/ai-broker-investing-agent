import { beforeEach, describe, expect, it, vi } from "vitest";

// Stand-in strategies for the engine's catalog. Each returns one action per
// bar whatever the history length, so the same stubs work on the three-bar
// series below and on recorded fixtures.
const { stubs } = vi.hoisted(() => {
  const stub = (
    id: string,
    name: string,
    pattern: (n: number) => number[],
    params: { id: string; label: string; default: number; min: number; max: number }[] = [],
  ) => ({
    id,
    name,
    description: `${name} (test stub)`,
    provider: "builtin" as const,
    assetClasses: ["equity" as const],
    minBars: 1,
    params,
    signals: vi.fn((bars: unknown[], _params?: Record<string, number>) => pattern(bars.length)),
  });
  const series = (n: number, at: Record<number, number>) =>
    Array.from({ length: n }, (_, i) => at[i] ?? 0);

  return {
    stubs: {
      buyHold: stub("buy-hold", "Buy Hold", (n) => series(n, { 0: 1, [n - 1]: -1 })),
      macd: stub("macd", "MACD Strategy", (n) => series(n, { 1: 1, [n - 1]: -1 }), [
        { id: "fast", label: "Fast EMA", default: 12, min: 2, max: 50 },
      ]),
      bollinger: stub("bollinger-bands", "Bollinger Bands", (n) => series(n, { 0: 1, 1: -1 })),
      broken: stub("broken", "Broken strategy", () => {
        throw new Error("indicator blew up");
      }),
    },
  };
});

// Keep the real engine, fixtures and third-party ports; replace only the
// indicatorts catalog entries with the stubs above.
vi.mock("investing-backtest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("investing-backtest")>();
  return {
    ...actual,
    BACKTEST_CATALOG: [
      stubs.buyHold,
      stubs.macd,
      stubs.bollinger,
      stubs.broken,
      actual.hedgeFundTechnicals,
      actual.kalshiMomentum,
    ],
  };
});

vi.mock("investing-stocks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("investing-stocks")>()),
  yahooFinance: {
    getHistorical: vi.fn(),
  },
}));

import { yahooFinance } from "investing-stocks";
import { GET, POST } from "../route";
// The package exports only its entry point, so read the test-only golden file
// through the `@/packages/` alias in vitest.config.ts.
import reference from "@/packages/investing-strategy-signals/test/strategy-signals/golden/hedge-fund-technicals-reference.json";

const mockGetHistorical = yahooFinance.getHistorical as unknown as ReturnType<
  typeof vi.fn
>;

const prices = [
  { date: "2024-01-02", open: 10, high: 11, low: 9, close: 10, volume: 100 },
  { date: "2024-01-03", open: 11, high: 12, low: 10, close: 11, volume: 110 },
  { date: "2024-01-04", open: 12, high: 13, low: 11, close: 12, volume: 120 },
];

const request = (strategyIds: string[]) =>
  new Request("http://localhost/api/backtest-technical", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      symbol: "AAPL",
      startDate: "2024-01-01",
      endDate: "2024-01-05",
      strategyIds,
    }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockGetHistorical.mockResolvedValue({ success: true, data: prices });
});

describe("POST /api/backtest-technical strategy selection", () => {
  it("runs only the selected strategies, by their short IDs", async () => {
    const response = await POST(request(["macd", "bollinger-bands"]) as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(stubs.buyHold.signals).not.toHaveBeenCalled();
    expect(stubs.macd.signals).toHaveBeenCalledTimes(1);
    expect(stubs.bollinger.signals).toHaveBeenCalledTimes(1);
    expect(
      body.results
        .map((result: { strategyId: string }) => result.strategyId)
        .sort(),
    ).toEqual(["bollinger-bands", "macd"]);
  });

  it("reports unknown catalog IDs as skipped without changing selection behavior", async () => {
    const response = await POST(request(["tradingview-id", "macd"]) as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(stubs.macd.signals).toHaveBeenCalledTimes(1);
    expect(stubs.bollinger.signals).not.toHaveBeenCalled();
    expect(body.results).toHaveLength(1);
    expect(body.results[0]).toMatchObject({
      strategyId: "macd",
      strategyName: "MACD Strategy",
    });
    expect(body.skipped).toEqual([
      { strategyId: "tradingview-id", reason: expect.stringContaining("TradingView") },
    ]);
  });

  it("omits skipped when every selected strategy ran", async () => {
    const body = await (await POST(request(["macd"]) as never)).json();
    expect(body).not.toHaveProperty("skipped");
  });

  it("marks prediction-market sources as replay-demo only", async () => {
    const body = await (await POST(request(["kalshi-vibe"]) as never)).json();
    expect(body.results).toEqual([]);
    expect(body.skipped).toEqual([
      { strategyId: "kalshi-vibe", reason: expect.stringContaining("replay demo only") },
    ]);
  });

  it("explains why a prediction-market strategy in the catalog cannot run on a stock", async () => {
    const body = await (await POST(request(["kalshi-momentum", "macd"]) as never)).json();
    expect(body.results.map((r: { strategyId: string }) => r.strategyId)).toEqual(["macd"]);
    expect(body.skipped).toEqual([
      { strategyId: "kalshi-momentum", reason: expect.stringMatching(/prediction-market|binary/i) },
    ]);
  });

  it("runs hedge-fund technicals walk-forward over the fetched daily bars", async () => {
    const up = reference.cases.find((c) => c.name === "up")!.bars;
    mockGetHistorical.mockResolvedValue({ success: true, data: up });
    const body = await (await POST(request(["hedge-fund-technicals"]) as never)).json();

    expect(body.skipped).toBeUndefined();
    expect(body.results).toHaveLength(1);
    const [result] = body.results;
    expect(result).toMatchObject({
      strategyId: "hedge-fund-technicals",
      strategyName: "Hedge-fund technicals (ai-hedge-fund)",
      totalTrades: 1,
    });
    // No trade before the 127-bar warmup; the uptrend's first decision is a BUY.
    expect(result.signals[0].action).toBe("BUY");
    expect(Date.parse(result.signals[0].date)).toBeGreaterThanOrEqual(Date.parse(up[126].date));
  });

  it("reports too short a history as unavailable instead of a zero-trade result", async () => {
    const body = await (await POST(request(["hedge-fund-technicals"]) as never)).json();
    expect(body.results).toEqual([]);
    expect(body.skipped).toEqual([
      { strategyId: "hedge-fund-technicals", reason: "Needs at least 127 daily bars; the selected range has 3." },
    ]);
  });

  it("reports a strategy that throws as failed while the others complete", async () => {
    const response = await POST(request(["broken", "macd", "buy-hold"]) as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.results.map((r: { strategyId: string }) => r.strategyId).sort()).toEqual(["buy-hold", "macd"]);
    expect(body.skipped).toEqual([{ strategyId: "broken", reason: "failed: indicator blew up" }]);
  });

  it("runs every catalog strategy once when no IDs are supplied, and explains the rest", async () => {
    const response = await POST(request([]) as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    for (const stub of [stubs.buyHold, stubs.macd, stubs.bollinger, stubs.broken]) {
      expect(stub.signals).toHaveBeenCalledTimes(1);
    }
    const skippedIds = body.skipped.map((s: { strategyId: string }) => s.strategyId);
    // Unsupported, too-short and failed strategies are listed, never dropped.
    expect(skippedIds).toEqual(
      expect.arrayContaining(["broken", "kalshi-momentum", "hedge-fund-technicals", "ema-crossover"]),
    );
  });
});

describe("GET /api/backtest-technical", () => {
  it("lists every catalog strategy with its stock availability, params, costs and demo symbols", async () => {
    const body = await (await GET()).json();

    const byId = Object.fromEntries(body.strategies.map((s: { id: string }) => [s.id, s]));
    expect(byId.macd).toMatchObject({
      name: "MACD Strategy",
      params: [{ id: "fast", default: 12, min: 2, max: 50 }],
      availability: { available: true },
    });
    expect(byId["hedge-fund-technicals"].name).toBe("Hedge-fund technicals (ai-hedge-fund)");
    expect(byId["kalshi-momentum"].availability).toMatchObject({ available: false, reason: "unsupported-asset" });
    expect(byId["ema-crossover"]).toMatchObject({ minBars: 201, availability: { available: true } });
    // Signal functions are not serialised.
    expect(byId.macd).not.toHaveProperty("signals");
    expect(body.defaultCosts).toEqual({ feeBps: 5, slippageBps: 5, positionSizePct: 100 });
    expect(body.costLimits.feeBps).toEqual({ min: 0, max: 500 });
    expect(body.fixtureSymbols).toEqual(["AAPL", "MSFT", "SPY"]);
  });
});

describe("POST /api/backtest-technical strategy parameters", () => {
  it("passes overrides to the strategy, clamped to its declared range", async () => {
    const response = await POST(
      new Request("http://localhost/api/backtest-technical", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          symbol: "AAPL",
          startDate: "2024-01-01",
          endDate: "2024-01-05",
          strategyIds: ["macd", "buy-hold"],
          params: { macd: { fast: 99, unknown: 3 } },
        }),
      }) as never,
    );

    expect(response.status).toBe(200);
    expect(stubs.macd.signals).toHaveBeenCalledWith(expect.any(Array), { fast: 50 });
    expect(stubs.buyHold.signals).toHaveBeenCalledWith(expect.any(Array), {});
  });

  it("uses each param's default when no override is sent", async () => {
    await POST(request(["macd"]) as never);
    expect(stubs.macd.signals).toHaveBeenCalledWith(expect.any(Array), { fast: 12 });
  });
});

describe("POST /api/backtest-technical request validation", () => {
  const post = (body: string) =>
    POST(
      new Request("http://localhost/api/backtest-technical", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }) as never,
    );
  const base = { symbol: "AAPL", startDate: "2024-01-01", endDate: "2024-01-05" };

  it("returns 400 for a body that is not JSON, without fetching data", async () => {
    const response = await post("{not json");
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("Request body must be valid JSON");
    expect(mockGetHistorical).not.toHaveBeenCalled();
  });

  it("returns 400 with every problem listed, without fetching data", async () => {
    const response = await post(
      JSON.stringify({ ...base, startDate: "2024-02-01", initialCapital: -5 }),
    );
    const body = await response.json();
    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.errors).toEqual([
      "startDate must be before endDate",
      "initialCapital must be a positive number",
    ]);
    expect(mockGetHistorical).not.toHaveBeenCalled();
  });

  it("rejects the null capital the UI sends after parseInt('') is NaN", async () => {
    const response = await post(
      JSON.stringify({ ...base, initialCapital: Number.NaN, strategyIds: ["macd"] }),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("initialCapital must be a positive number");
  });

  it("still runs when optional fields are omitted", async () => {
    const response = await post(JSON.stringify(base));
    expect(response.status).toBe(200);
    expect((await response.json()).initialCapital).toBe(100000);
  });
});

describe("POST /api/backtest-technical enhanced capabilities", () => {
  const postJson = (payload: Record<string, unknown>) =>
    POST(
      new Request("http://localhost/api/backtest-technical", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          symbol: "AAPL",
          startDate: "2024-01-01",
          endDate: "2024-01-05",
          ...payload,
        }),
      }) as never,
    );

  it("reduces finalValue and totalReturn when feeBps and slippageBps are non-zero", async () => {
    const zeroCostRes = await postJson({ strategyIds: ["buy-hold"], feeBps: 0, slippageBps: 0 });
    const withCostsRes = await postJson({ strategyIds: ["buy-hold"], feeBps: 50, slippageBps: 50 });

    expect(zeroCostRes.status).toBe(200);
    expect(withCostsRes.status).toBe(200);

    const zeroCost = await zeroCostRes.json();
    const withCosts = await withCostsRes.json();

    expect(withCosts.feeBps).toBe(50);
    expect(withCosts.slippageBps).toBe(50);
    expect(withCosts.results[0].finalValue).toBeLessThan(zeroCost.results[0].finalValue);
    expect(withCosts.results[0].totalReturn).toBeLessThan(zeroCost.results[0].totalReturn);
  });

  it("limits capital deployed per trade when positionSizePercent is below 100", async () => {
    // Zero costs, so the expected values are exact multiples of the price move.
    const noCosts = { feeBps: 0, slippageBps: 0 };
    const fullRes = await postJson({ strategyIds: ["buy-hold"], positionSizePercent: 100, ...noCosts });
    const halfRes = await postJson({ strategyIds: ["buy-hold"], positionSizePercent: 50, ...noCosts });

    expect(fullRes.status).toBe(200);
    expect(halfRes.status).toBe(200);

    const full = await fullRes.json();
    const half = await halfRes.json();

    expect(half.positionSizePercent).toBe(50);
    expect(full.results[0].finalValue).toBe(120000);
    expect(half.results[0].finalValue).toBe(110000);
    expect(half.results[0].totalReturn).toBeLessThan(full.results[0].totalReturn);
  });

  it("runs demoMode on recorded fixture bars, deterministically and offline", async () => {
    const payload = {
      symbol: "AAPL",
      startDate: "2024-01-01",
      endDate: "2024-03-01",
      strategyIds: ["macd"],
      demoMode: true,
    };

    const res1 = await postJson(payload);
    const res2 = await postJson(payload);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(mockGetHistorical).not.toHaveBeenCalled();

    const body1 = await res1.json();
    const body2 = await res2.json();

    expect(body1.demoMode).toBe(true);
    expect(body1.dataSource).toBe("fixture");
    expect(body1.results).toHaveLength(1);
    expect(body1.results).toEqual(body2.results);
    // Signals land on real recorded trading days, not generated calendar days.
    const days = body1.results[0].signals.map((s: { date: string }) => s.date.slice(0, 10));
    expect(days.length).toBeGreaterThan(0);
    for (const day of days) {
      expect(day >= "2024-01-02" && day <= "2024-03-01").toBe(true);
    }
  });

  it("refuses demoMode for a symbol with no recording instead of inventing bars", async () => {
    const res = await postJson({ symbol: "NVDA", strategyIds: ["macd"], demoMode: true });

    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toContain("no recorded data for NVDA");
    expect(body.fixtureSymbols).toEqual(["AAPL", "MSFT", "SPY"]);
    expect(body.results).toBeUndefined();
    expect(mockGetHistorical).not.toHaveBeenCalled();
  });

  it("refuses demoMode outside the recorded date range", async () => {
    const res = await postJson({ startDate: "2019-01-01", endDate: "2019-06-01", strategyIds: ["macd"], demoMode: true });

    expect(res.status).toBe(422);
    expect((await res.json()).error).toContain("between 2019-01-01 and 2019-06-01");
  });

  it("returns an error, never substitute prices, when live data rejects or fails", async () => {
    mockGetHistorical.mockRejectedValueOnce(new Error("network down"));
    const rejectedRes = await postJson({ strategyIds: ["macd"] });
    expect(rejectedRes.status).toBe(502);
    const rejectedBody = await rejectedRes.json();
    expect(rejectedBody.success).toBe(false);
    expect(rejectedBody.error).toContain("network down");
    expect(rejectedBody.error).toContain("demo mode");
    expect(rejectedBody.results).toBeUndefined();

    mockGetHistorical.mockResolvedValueOnce({ success: false });
    const failedRes = await postJson({ strategyIds: ["macd"] });
    expect(failedRes.status).toBe(502);
    expect((await failedRes.json()).results).toBeUndefined();

    mockGetHistorical.mockResolvedValueOnce({ success: true, data: [] });
    const emptyRes = await postJson({ strategyIds: ["macd"] });
    expect(emptyRes.status).toBe(502);
    expect((await emptyRes.json()).error).toContain("returned no bars");
  });

  it("labels live results with dataSource 'live'", async () => {
    const res = await postJson({ strategyIds: ["buy-hold"] });

    expect(res.status).toBe(200);
    expect((await res.json()).dataSource).toBe("live");
  });

  it("reports explicit unsupported/advisory reasons for non-equity bots while completing valid equity strategies", async () => {
    const res = await postJson({
      strategyIds: ["macd", "kalshi-vibe", "gabagool", "btc15m-fusion", "red-flags"],
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.results.map((r: { strategyId: string }) => r.strategyId)).toEqual(["macd"]);
    expect(body.skipped).toEqual([
      {
        strategyId: "kalshi-vibe",
        reason: expect.stringContaining("unsupported asset type"),
      },
      {
        strategyId: "gabagool",
        reason: expect.stringContaining("unsupported asset type"),
      },
      {
        strategyId: "btc15m-fusion",
        reason: expect.stringContaining("unsupported asset type"),
      },
      {
        strategyId: "red-flags",
        reason: expect.stringContaining("advisory only"),
      },
    ]);
  });
});
