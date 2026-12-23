/**
 * Estimated-hard expenditure envelope for one admitted responsibility target.
 *
 * The envelope reserves estimated request pressure before a provider call and
 * settles provider-reported usage after it. It is deliberately not an exact
 * ceiling: the input estimate is heuristic and a single request can settle
 * above its reservation. Once the envelope is exhausted or its usage becomes
 * unknown, later requests are refused rather than treating the unknown as zero.
 */

/** Provider usage buckets summed without double-counting reasoning output. */
export interface EnvelopeUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
}

/** Thrown before a provider request when the envelope cannot admit it. */
export class ExpenditureEnvelopeError extends Error {
  /** Stable code for callers that distinguish envelope refusal from transport failure. */
  readonly code = 'EXPENDITURE_ENVELOPE_EXCEEDED'

  constructor(message: string) {
    super(message)
    this.name = 'ExpenditureEnvelopeError'
  }
}

/** One responsibility's estimated-hard token envelope. */
export class ExpenditureEnvelope {
  private consumedTokens = 0
  private reservedTokens = 0
  private unknownUsage = false
  private exhausted = false

  constructor(readonly limitTokens: number) {
    if (!Number.isSafeInteger(limitTokens) || limitTokens <= 0) throw new TypeError('An expenditure envelope needs a positive integer token limit.')
  }

  /**
   * Rebuild an envelope from durable authorization and settlement state.
   * @param limitTokens - authorized limit.
   * @param consumedTokens - already settled usage.
   * @param unknownUsage - whether a prior request lacked provider usage.
   * @param exhausted - whether settled usage already exceeded the limit.
   * @returns the reconstructed envelope.
   */
  static restore(limitTokens: number, consumedTokens: number, unknownUsage: boolean, exhausted: boolean): ExpenditureEnvelope {
    if (!Number.isSafeInteger(consumedTokens) || consumedTokens < 0) throw new TypeError('Consumed tokens must be a non-negative safe integer.')
    const envelope = new ExpenditureEnvelope(limitTokens)
    envelope.consumedTokens = consumedTokens
    envelope.unknownUsage = unknownUsage
    envelope.exhausted = exhausted || consumedTokens > limitTokens
    return envelope
  }

  /** Tokens already settled from provider usage. */
  get consumed(): number {
    return this.consumedTokens
  }

  /** Estimated tokens currently reserved by in-flight provider requests. */
  get reserved(): number {
    return this.reservedTokens
  }

  /** Whether a request was seen without provider usage and future requests are blocked. */
  get usageUnknown(): boolean {
    return this.unknownUsage
  }

  /** Whether settled usage already exceeded the limit. */
  get isExhausted(): boolean {
    return this.exhausted
  }

  /** Whether the envelope can no longer admit a provider request. */
  get blocked(): boolean {
    return this.exhausted || this.unknownUsage
  }

  /**
   * Reserve estimated request pressure atomically.
   * @param estimatedInput - heuristic input pressure, including context and tools.
   * @param outputReserve - provider-declared output allowance, when available.
   * @returns the reservation to settle or release.
   */
  reserve(estimatedInput: number, outputReserve = 0): number {
    if (this.blocked) throw this.refusal('is already blocked')
    if (!Number.isSafeInteger(estimatedInput) || estimatedInput < 0) throw new TypeError('Estimated input tokens must be a non-negative safe integer.')
    if (!Number.isSafeInteger(outputReserve) || outputReserve < 0) throw new TypeError('Output reserve tokens must be a non-negative safe integer.')
    const reservation = estimatedInput + outputReserve
    if (!Number.isSafeInteger(reservation)) throw new TypeError('The expenditure reservation is not a safe integer.')
    if (this.consumedTokens + this.reservedTokens + reservation > this.limitTokens) {
      throw this.refusal(`cannot admit a ${reservation.toLocaleString('en-US')}-token reservation`)
    }
    this.reservedTokens += reservation
    return reservation
  }

  /**
   * Settle one reservation from provider usage.
   * @param reservation - exact value returned by {@link reserve}.
   * @param usage - provider usage for the request, or undefined when none was reported.
   */
  settle(reservation: number, usage: EnvelopeUsage | undefined): void {
    this.release(reservation)
    if (usage === undefined) {
      this.unknownUsage = true
      return
    }
    this.consumedTokens += usageTokens(usage)
    if (this.consumedTokens > this.limitTokens) this.exhausted = true
  }

  /**
   * Release a reservation that never reached a provider response.
   * @param reservation - exact value returned by {@link reserve}.
   */
  release(reservation: number): void {
    if (!Number.isSafeInteger(reservation) || reservation < 0) throw new TypeError('A reservation must be a non-negative safe integer.')
    if (reservation > this.reservedTokens) throw new TypeError('Cannot release more tokens than are reserved.')
    this.reservedTokens -= reservation
  }

  private refusal(why: string): ExpenditureEnvelopeError {
    return new ExpenditureEnvelopeError(`The ${this.limitTokens.toLocaleString('en-US')}-token estimated-hard envelope ${why}; consumed ${this.consumedTokens.toLocaleString('en-US')}, reserved ${this.reservedTokens.toLocaleString('en-US')}.`)
  }
}

/**
 * Sum disjoint provider usage buckets.
 * @param usage - provider usage buckets for one settled request.
 * @returns the sum of input, output, cache-read, and cache-write tokens.
 */
export function usageTokens(usage: EnvelopeUsage): number {
  return usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
}
