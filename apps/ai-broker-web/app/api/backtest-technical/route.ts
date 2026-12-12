/**
 * POST /api/backtest-technical: per-stock backtest of one, several or all
 * strategies on the stock page.
 *
 * This route only validates the request, loads bars and shapes the response.
 * Every strategy (indicatorts, the investing-stocks strategies, and ports of
 * third-party bots) runs through `investing-backtest`'s `runBacktests`, so
 * fills, fees, slippage and position sizing are applied by one engine with one
 * cost model. Backtests never place orders and need no broker credentials.
 */
import { NextRequest, NextResponse } from 'next/server'
import { yahooFinance } from 'investing-stocks'
import {
  BACKTEST_CATALOG,
  COST_LIMITS,
  DEFAULT_COSTS,
  FIXTURE_SYMBOLS,
  describeCatalog,
  normalizeBars,
  runBacktests,
  type BacktestStrategy,
  type StrategyRunResult,
  type Trade,
} from 'investing-backtest'
import { computeForecasterTrustScore, type TrustScoreReason } from 'investing-prediction'
import { registeredSources, type RegisteredSource } from 'investing-strategy-signals'
import { validateBacktestRequest } from '@/lib/backtest-request'
import { loadBacktestBars, type DataSource, type LiveBarsFetcher } from '@/lib/backtest-data'
import { CUSTOM_BACKTEST_STRATEGIES } from '@/lib/custom-backtest-strategies'

interface TradeSignal {
  date: string
  time: number
  action: 'BUY' | 'SELL'
  price: number
}

interface StrategyResult {
  strategyName: string
  strategyId: string
  finalValue: number
  totalReturn: number
  totalReturnPercent: number
  totalTrades: number
  winningTrades: number
  losingTrades: number
  winRate: number
  sharpeRatio?: number
  maxDrawdown: number
  trustScore: number | null
  trustReliable: boolean
  trustReason: TrustScoreReason
  signals: TradeSignal[]
}

interface BacktestResponse {
  success: true
  symbol: string
  startDate: string
  endDate: string
  initialCapital: number
  feeBps: number
  slippageBps: number
  positionSizePercent: number
  demoMode: boolean
  /** Where the bars came from: Yahoo Finance, or recorded fixtures in demo mode. */
  dataSource: DataSource
  results: StrategyResult[]
  /** Selected ids that could not be backtested, each with the reason. */
  skipped?: { strategyId: string; reason: string }[]
}

/** Every strategy this route can run: the package catalog plus the investing-stocks strategies. */
const CATALOG: BacktestStrategy[] = [...BACKTEST_CATALOG, ...CUSTOM_BACKTEST_STRATEGIES]

/** Trust is unreliable below this many closed trades (the paper's N >= 25). */
const TRUST_MIN_TRADES = 25

/** Daily bars from Yahoo Finance, normalized to the engine's bar shape. */
const fetchYahooBars: LiveBarsFetcher = async (symbol, startDate, endDate) => {
  const historicalData = await yahooFinance.getHistorical(symbol, {
    period1: new Date(startDate),
    period2: new Date(endDate),
    interval: '1d',
  })
  if (!historicalData?.success || !historicalData.data) {
    throw new Error((historicalData as { error?: string })?.error || 'provider reported no data')
  }
  const rows: unknown[] = Array.isArray(historicalData.data)
    ? historicalData.data
    : (historicalData.data as { quotes?: unknown[] }).quotes || []
  return normalizeBars(rows)
}

const registeredById = new Map(registeredSources.map((entry) => [entry.source.id, entry]))

/**
 * Why an id outside the engine's catalog cannot be backtested on daily equity
 * bars: a registered strategy-signals source that only runs as a replay demo,
 * or a TradingView script that has not been ported.
 */
function getUnsupportedReason(entry?: RegisteredSource): string {
  if (entry?.source.id === 'red-flags') {
    return 'replay demo only: advisory only (debate red-flag filter vetoes risky ideas during multi-agent debate but does not generate directional trading signals for daily equity bars).'
  }
  if (entry?.venue && entry.venue !== 'equity') {
    return `replay demo only: unsupported asset type (strategy targets ${entry.venue} binary contracts, not equity OHLCV). Run \`bun run demo:strategy-signals\` in packages/investing-strategy-signals.`
  }
  if (entry) {
    return 'replay demo only: run `bun run demo:strategy-signals` in packages/investing-strategy-signals'
  }
  return 'not backtestable here: TradingView Pine scripts are only converted offline'
}

function displayName(
  strategy: Pick<BacktestStrategy, 'name' | 'provider' | 'source'> | undefined,
  fallback: string,
): string {
  if (!strategy) return fallback
  return strategy.provider === 'third-party' && strategy.source
    ? `${strategy.name} (${strategy.source.repo})`
    : strategy.name
}

function toSignal(trade: Trade): TradeSignal {
  const at = new Date(`${trade.date}T00:00:00.000Z`)
  return {
    date: at.toISOString(),
    time: Math.floor(at.getTime() / 1000),
    action: trade.side,
    price: trade.price,
  }
}

function toStrategyResult(run: Extract<StrategyRunResult, { status: 'ok' }>): StrategyResult {
  const { metrics } = run
  // Forecaster Trust Score: per-trade Sharpe scaled by sqrt(trade count), so a
  // long consistent record outranks a few lucky trades.
  const trust = computeForecasterTrustScore(metrics.roundTripReturns, { minSampleSize: TRUST_MIN_TRADES })
  return {
    strategyName: displayName(CATALOG.find((s) => s.id === run.strategyId), run.name),
    strategyId: run.strategyId,
    finalValue: metrics.finalValue,
    totalReturn: metrics.totalReturn,
    totalReturnPercent: metrics.totalReturnPercent,
    totalTrades: metrics.totalTrades,
    winningTrades: metrics.winningTrades,
    losingTrades: metrics.losingTrades,
    winRate: metrics.winRate,
    sharpeRatio: metrics.sharpeRatio ?? undefined,
    maxDrawdown: metrics.maxDrawdownPercent,
    trustScore: trust.score,
    trustReliable: trust.reliable,
    trustReason: trust.reason,
    signals: metrics.trades.map(toSignal),
  }
}

/**
 * GET /api/backtest-technical: the strategies this route can run, each with
 * its tunable parameters and whether it supports stocks (with the reason when
 * it does not), plus the cost defaults and limits and the demo-mode symbols.
 */
export async function GET() {
  const strategies = describeCatalog('equity', CATALOG).map((entry) => ({
    ...entry,
    name: displayName(entry, entry.name),
  }))
  return NextResponse.json({
    strategies,
    defaultCosts: DEFAULT_COSTS,
    costLimits: COST_LIMITS,
    fixtureSymbols: FIXTURE_SYMBOLS,
  })
}

export async function POST(request: NextRequest) {
  try {
    let rawBody: unknown
    try {
      rawBody = await request.json()
    } catch {
      return NextResponse.json(
        { success: false, error: 'Request body must be valid JSON' },
        { status: 400 }
      )
    }

    const validation = validateBacktestRequest(rawBody)
    if (!validation.ok) {
      return NextResponse.json(
        { success: false, error: validation.errors.join('; '), errors: validation.errors },
        { status: 400 }
      )
    }
    const { symbol, startDate, endDate, initialCapital, strategyIds, feeBps, slippageBps, positionSizePercent, demoMode, params } = validation.value

    console.log(`[Backtest] Request: ${symbol}, ${startDate} to ${endDate}, strategies: ${strategyIds.length > 0 ? strategyIds.join(', ') : 'ALL'}, demoMode: ${demoMode}, feeBps: ${feeBps}, slippageBps: ${slippageBps}`)

    const loaded = await loadBacktestBars(symbol, startDate, endDate, demoMode, fetchYahooBars)
    if (!loaded.ok) {
      console.warn(`[Backtest] ${loaded.error}`)
      return NextResponse.json(
        { success: false, error: loaded.error, fixtureSymbols: loaded.fixtureSymbols },
        { status: loaded.status }
      )
    }
    const { bars, dataSource } = loaded

    // "All" runs the whole catalog: strategies that do not support equities
    // come back as unavailable with their reason rather than being left out.
    const isAll = strategyIds.length === 0 || strategyIds.includes('all')
    const catalogIds = new Set(CATALOG.map((s) => s.id))
    const requested = isAll ? 'all' : strategyIds.filter((id) => catalogIds.has(id))
    const skipped: { strategyId: string; reason: string }[] = isAll
      ? []
      : strategyIds
          .filter((id) => !catalogIds.has(id))
          .map((id) => ({ strategyId: id, reason: getUnsupportedReason(registeredById.get(id)) }))

    const runs =
      requested === 'all' || requested.length > 0
        ? runBacktests(
            {
              assetClass: 'equity',
              bars,
              initialCapital,
              costs: { feeBps, slippageBps, positionSizePct: positionSizePercent },
              strategyIds: requested,
              params,
            },
            CATALOG,
          )
        : []

    // The engine isolates each strategy: one that throws is reported here and
    // the rest still complete.
    const results: StrategyResult[] = []
    for (const run of runs) {
      if (run.status === 'ok') results.push(toStrategyResult(run))
      else if (run.status === 'unavailable') skipped.push({ strategyId: run.strategyId, reason: run.message })
      else {
        console.error(`[Backtest] ${run.name} failed: ${run.error}`)
        skipped.push({ strategyId: run.strategyId, reason: `failed: ${run.error}` })
      }
    }

    const response: BacktestResponse = {
      success: true,
      symbol,
      startDate,
      endDate,
      initialCapital,
      feeBps,
      slippageBps,
      positionSizePercent,
      demoMode,
      dataSource,
      results,
      ...(skipped.length ? { skipped } : {}),
    }

    console.log(`[Backtest] ${symbol}: ${results.length} strategies ran, ${skipped.length} not run`)

    return NextResponse.json(response)
  } catch (error: any) {
    console.error('Technical backtest error:', error)
    return NextResponse.json(
      { success: false, error: error.message || 'Technical backtest failed' },
      { status: 500 }
    )
  }
}
