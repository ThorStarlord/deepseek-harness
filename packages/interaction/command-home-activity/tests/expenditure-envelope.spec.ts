import { describe, expect, it } from 'vitest'
import { ExpenditureEnvelope, ExpenditureEnvelopeError, usageTokens } from '../src/expenditure-envelope.ts'

describe('ExpenditureEnvelope', () => {
  it('admits a request below the limit and blocks the next one after settlement', () => {
    const envelope = new ExpenditureEnvelope(100)
    const reservation = envelope.reserve(40, 30)
    expect(reservation).toBe(70)
    expect(envelope.reserved).toBe(70)
    envelope.settle(reservation, { inputTokens: 50, outputTokens: 25 })
    expect(envelope.consumed).toBe(75)
    expect(envelope.reserved).toBe(0)
    expect(() => envelope.reserve(26)).toThrow(ExpenditureEnvelopeError)
    expect(envelope.reserve(25)).toBe(25)
  })

  it('refuses a first request whose estimate exceeds the envelope', () => {
    const envelope = new ExpenditureEnvelope(100)
    expect(() => envelope.reserve(101)).toThrow(/cannot admit/)
    expect(envelope.reserved).toBe(0)
  })

  it('counts concurrent reservations against the same envelope', () => {
    const envelope = new ExpenditureEnvelope(100)
    const first = envelope.reserve(60)
    expect(() => envelope.reserve(50)).toThrow(/cannot admit/)
    expect(envelope.reserved).toBe(first)
    envelope.release(first)
    expect(envelope.reserve(100)).toBe(100)
  })

  it('blocks future requests when a provider reports no usage', () => {
    const envelope = new ExpenditureEnvelope(100)
    const reservation = envelope.reserve(40)
    envelope.settle(reservation, undefined)
    expect(envelope.usageUnknown).toBe(true)
    expect(envelope.blocked).toBe(true)
    expect(() => envelope.reserve(1)).toThrow(/already blocked/)
  })

  it('blocks after a single request settles above the limit', () => {
    const envelope = new ExpenditureEnvelope(100)
    const reservation = envelope.reserve(10)
    envelope.settle(reservation, { inputTokens: 70, outputTokens: 40 })
    expect(envelope.consumed).toBe(110)
    expect(envelope.blocked).toBe(true)
    expect(() => envelope.reserve(1)).toThrow(/already blocked/)
  })

  it('sums disjoint cache buckets without double-counting output', () => {
    expect(usageTokens({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, cacheWriteTokens: 2 })).toBe(20)
  })

  it('rejects invalid limits and reservations', () => {
    expect(() => new ExpenditureEnvelope(0)).toThrow(TypeError)
    const envelope = new ExpenditureEnvelope(10)
    expect(() => envelope.reserve(-1)).toThrow(TypeError)
    expect(() => envelope.release(1)).toThrow(TypeError)
  })
})

describe('ExpenditureEnvelope.restore', () => {
  it('restores consumed and unknown state so a restart cannot reset the envelope', () => {
    const restored = ExpenditureEnvelope.restore(100, 80, false, false)
    expect(restored.consumed).toBe(80)
    expect(() => restored.reserve(21)).toThrow(/cannot admit/)
  })

  it('restores an exhausted envelope as blocked', () => {
    const restored = ExpenditureEnvelope.restore(100, 101, false, false)
    expect(restored.blocked).toBe(true)
  })

  it('restores unknown usage as blocked', () => {
    const restored = ExpenditureEnvelope.restore(100, 10, true, false)
    expect(restored.blocked).toBe(true)
  })
})

describe('ExpenditureEnvelope invalid state', () => {
  it('rejects invalid restored consumed tokens', () => {
    expect(() => ExpenditureEnvelope.restore(100, -1, false, false)).toThrow(/non-negative/)
  })

  it('rejects invalid estimated or output reservations', () => {
    const envelope = new ExpenditureEnvelope(100)
    expect(() => envelope.reserve(-1)).toThrow(/non-negative/)
    expect(() => envelope.reserve(1, -1)).toThrow(/non-negative/)
  })

  it('rejects releasing more than is reserved', () => {
    const envelope = new ExpenditureEnvelope(100)
    expect(() => envelope.release(1)).toThrow(/more tokens/)
  })
})
it('rejects an unsafe reservation and a non-finite release', () => {
  const envelope = new ExpenditureEnvelope(100)
  expect(() => envelope.reserve(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)).toThrow(/safe integer/)
  expect(() => envelope.release(Number.NaN)).toThrow(/non-negative/)
})
