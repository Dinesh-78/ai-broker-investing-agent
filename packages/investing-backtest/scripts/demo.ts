/**
 * Offline backtest demo: runs every strategy in the catalog over recorded
 * daily bars, with the default cost model, and prints the comparison plus
 * each third-party port's latest call as an agent TradeSignal.
 *
 * No network, no API keys, no broker. Deterministic: same input, same output.
 *
 *   bun run demo                          # SPY, 2022-01-03 to 2024-12-31
 *   bun run demo AAPL 2023-01-01 2024-12-31
 */
import {
  BACKTEST_CATALOG,
  DEFAULT_COSTS,
  FIXTURE_SYMBOLS,
  loadFixtureBars,
  runBacktests,
  toAgentTradeSignal,
} from "../src/index";

const [symbol = "SPY", startDate = "2022-01-01", endDate = "2024-12-31"] = process.argv.slice(2);

const bars = loadFixtureBars(symbol, startDate, endDate);
if (!bars || bars.length === 0) {
  console.error(`No recorded bars for ${symbol} between ${startDate} and ${endDate}. Recorded: ${FIXTURE_SYMBOLS.join(", ")}.`);
  process.exit(1);
}

const initialCapital = 100_000;
const results = runBacktests({
  assetClass: "equity",
  bars,
  initialCapital,
  costs: DEFAULT_COSTS,
  strategyIds: "all",
});

const asOf = bars[bars.length - 1].date;
console.log(
  `${symbol}: ${bars.length} recorded daily bars, ${bars[0].date} to ${asOf}. ` +
    `Capital $${initialCapital.toLocaleString()}, fee ${DEFAULT_COSTS.feeBps} bps, ` +
    `slippage ${DEFAULT_COSTS.slippageBps} bps, position size ${DEFAULT_COSTS.positionSizePct}%.\n`,
);

const pad = (value: string | number, width: number) => String(value).padStart(width);
console.log(`${"Strategy".padEnd(48)}${pad("Return %", 10)}${pad("Trades", 8)}${pad("Won %", 8)}${pad("Max DD %", 10)}`);
for (const r of results) {
  if (r.status !== "ok") continue;
  const m = r.metrics;
  console.log(
    `${r.name.slice(0, 47).padEnd(48)}${pad(m.totalReturnPercent.toFixed(2), 10)}${pad(m.totalTrades, 8)}` +
      `${pad(m.winRate.toFixed(1), 8)}${pad(m.maxDrawdownPercent.toFixed(2), 10)}`,
  );
}

const notRun = results.filter((r) => r.status !== "ok");
if (notRun.length > 0) {
  console.log("\nNot run:");
  for (const r of notRun) {
    console.log(`  ${r.name}: ${r.status === "failed" ? `failed: ${r.error}` : r.message}`);
  }
}

console.log("\nThird-party ports as agent TradeSignals (investing-core):");
const thirdParty = new Set(BACKTEST_CATALOG.filter((s) => s.provider === "third-party").map((s) => s.id));
for (const r of results) {
  if (r.status !== "ok" || !thirdParty.has(r.strategyId)) continue;
  const signal = toAgentTradeSignal(r, asOf);
  console.log(
    `  ${signal.action.padEnd(4)} confidence ${signal.confidence.toFixed(2)}  ${signal.timestamp.toISOString().slice(0, 10)}  ${signal.reasoning}`,
  );
}
