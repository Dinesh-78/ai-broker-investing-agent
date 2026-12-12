import { describe, expect, it, vi } from 'vitest'
import { loadBacktestBars } from '../backtest-data'

const liveBar = { date: '2024-01-02', open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }

describe('loadBacktestBars', () => {
  it('serves recorded bars in demo mode without touching the live fetcher', async () => {
    const fetchLive = vi.fn()
    const result = await loadBacktestBars('aapl', '2024-01-01', '2024-01-31', true, fetchLive)

    expect(fetchLive).not.toHaveBeenCalled()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.dataSource).toBe('fixture')
    expect(result.bars.length).toBeGreaterThan(15)
    expect(result.bars[0].date).toBe('2024-01-02')
    expect(result.bars.every((b) => b.date >= '2024-01-01' && b.date <= '2024-01-31')).toBe(true)
  })

  it('rejects a demo symbol that was never recorded', async () => {
    const result = await loadBacktestBars('NVDA', '2024-01-01', '2024-01-31', true, vi.fn())

    expect(result).toMatchObject({ ok: false, status: 422, fixtureSymbols: ['AAPL', 'MSFT', 'SPY'] })
  })

  it('rejects a demo range with no recorded bars', async () => {
    const result = await loadBacktestBars('SPY', '2030-01-01', '2030-02-01', true, vi.fn())

    expect(result).toMatchObject({ ok: false, status: 422 })
  })

  it('labels live bars as live', async () => {
    const result = await loadBacktestBars('NVDA', '2024-01-01', '2024-01-31', false, async () => [liveBar])

    expect(result).toEqual({ ok: true, bars: [liveBar], dataSource: 'live' })
  })

  it('reports a live failure with the cause and does not fall back to any data', async () => {
    const thrown = await loadBacktestBars('AAPL', '2024-01-01', '2024-01-31', false, async () => {
      throw new Error('timeout')
    })
    const empty = await loadBacktestBars('AAPL', '2024-01-01', '2024-01-31', false, async () => [])

    expect(thrown).toMatchObject({ ok: false, status: 502 })
    expect(!thrown.ok && thrown.error).toContain('failed (timeout)')
    expect(empty).toMatchObject({ ok: false, status: 502 })
    expect(!empty.ok && empty.error).toContain('returned no bars')
  })
})
