/**
 * Price-history loading for /api/backtest-technical.
 *
 * Every successful result says where its bars came from (`dataSource`), and
 * nothing is ever generated. Demo mode reads the daily bars recorded in
 * `investing-backtest`. Live mode reads Yahoo Finance. When either has no data
 * for the request, the caller gets an error that explains why, never
 * substitute prices.
 */
import { FIXTURE_SYMBOLS, loadFixtureBars, type Bar } from 'investing-backtest'

export type DataSource = 'live' | 'fixture'

export type LoadBarsResult =
  | { ok: true; bars: Bar[]; dataSource: DataSource }
  | { ok: false; status: 422 | 502; error: string; fixtureSymbols: string[] }

/** Fetches live daily bars. Returns [] when the provider has nothing. */
export type LiveBarsFetcher = (symbol: string, startDate: string, endDate: string) => Promise<Bar[]>

export async function loadBacktestBars(
  symbol: string,
  startDate: string,
  endDate: string,
  demoMode: boolean,
  fetchLive: LiveBarsFetcher,
): Promise<LoadBarsResult> {
  if (demoMode) {
    const bars = loadFixtureBars(symbol, startDate, endDate)
    if (bars === null) {
      return {
        ok: false,
        status: 422,
        error: `Demo mode has no recorded data for ${symbol}. Recorded symbols: ${FIXTURE_SYMBOLS.join(', ')}.`,
        fixtureSymbols: FIXTURE_SYMBOLS,
      }
    }
    if (bars.length === 0) {
      return {
        ok: false,
        status: 422,
        error: `Demo mode has no recorded ${symbol} bars between ${startDate} and ${endDate}. Choose dates within the recorded range.`,
        fixtureSymbols: FIXTURE_SYMBOLS,
      }
    }
    return { ok: true, bars, dataSource: 'fixture' }
  }

  let bars: Bar[] = []
  let failure = 'returned no bars'
  try {
    bars = await fetchLive(symbol, startDate, endDate)
  } catch (err) {
    failure = `failed (${(err as Error).message})`
  }
  if (bars.length === 0) {
    return {
      ok: false,
      status: 502,
      error: `Live historical data for ${symbol} ${failure}. Try again, or turn on demo mode to use recorded data for ${FIXTURE_SYMBOLS.join(', ')}.`,
      fixtureSymbols: FIXTURE_SYMBOLS,
    }
  }
  return { ok: true, bars, dataSource: 'live' }
}
