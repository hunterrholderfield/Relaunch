import { describe, expect, it } from 'vitest'
import type { LogEntry, Stage } from '../src/shared/types'
import { apexOf, duration, errorText, nameFromUrl, parseAddress, safeHex, viewStatus } from '../src/renderer/src/lib'

describe('renderer helpers', () => {
  it('accepts plain domains and refuses other input', () => {
    expect(parseAddress(' example.com ').url).toBe('https://example.com/')
    expect(parseAddress('http://example.com/a').url).toBe('http://example.com/a')
    for (const bad of ['', 'hello', 'not a site', 'javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com']) expect(parseAddress(bad).url, bad).toBeUndefined()
  })
  it('reads names and domains from an address', () => {
    expect(nameFromUrl('https://www.brackley-cycles.co.uk/shop')).toBe('Brackley Cycles')
    expect(apexOf('https://shop.brackley-cycles.co.uk')).toBe('brackley-cycles.co.uk')
  })
  it('removes the channel name from errors', () => {
    expect(errorText(new Error("Error invoking remote method 'run.start': Error: Add a key first."))).toBe('Add a key first.')
  })
  it('only lets hex colours through', () => {
    expect(safeHex('#AbC')).toBe('#AbC')
    expect(safeHex('url(https://example.com)')).toBe('#888888')
  })
  it('tells stopped apart from never started', () => {
    const idle = { status: 'idle' } as const, p = { stages: { capture: idle, review: idle, plan: idle, build: idle, publish: idle, golive: idle } }
    const line = (stage: Stage, message: string): LogEntry => ({ at: '', stage, level: 'info', message })
    expect(viewStatus(p, 'plan', [])).toBe('idle')
    expect(viewStatus(p, 'plan', [line('plan', 'Plan stopped.')])).toBe('stopped')
    expect(viewStatus(p, 'plan', [line('plan', 'Plan stopped.'), line('review', 'Review finished.')])).toBe('idle')
  })
  it('writes durations', () => { expect(duration(65_000)).toBe('1 min 05 s'); expect(duration(3_720_000)).toBe('1 h 2 min') })
})
