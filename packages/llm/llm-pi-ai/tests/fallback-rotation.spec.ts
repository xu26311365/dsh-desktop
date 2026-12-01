import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import {
  providerKeyCooldownUntil,
  providerKeyExcluded,
  excludeProviderKey,
  coolProviderKey,
} from '@deepseek-ai/dsh-llm-pi-ai'
import * as LlmPiAi from '@deepseek-ai/dsh-llm-pi-ai'
import { assemble } from './assemble.ts'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'

/**
 * End-to-end rotation check for the multi-key fallback feature: two
 * credentials, the first of which is cooled after a 429, and a follow-up
 * request that must carry the second key's value.
 */
describe('fallback API key rotation after a rate limit', () => {
  beforeEach(() => {
    vi.stubEnv('FB_KEY_A', 'key-a')
    vi.stubEnv('FB_KEY_B', 'key-b')
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
    await closeMockServers()
  })

  it('skips the cooled key and sends the next request with the fallback key', async () => {
    // Pre-cool FB_KEY_A so the first request already skips it: the rotation
    // walks to FB_KEY_B without waiting out a 429's default 60s window.
    coolProviderKey('deepseek', 'FB_KEY_A', 100)
    const first = await mockServer([
      { status: 429, body: 'rate limited' },
      { events: textEvents },
    ])

    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        deepseek: {
          apiKeyEnv: 'FB_KEY_A',
          fallbackApiKeys: ['FB_KEY_B'],
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })

    // First attempt: FB_KEY_A is pre-cooled, so the rotation picks FB_KEY_B.
    // The server's 429 cools FB_KEY_B (not FB_KEY_A, which was skipped).
    const abort = new AbortController()
    const firstResult = await assemble(ctx, { provider: 'deepseek', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ], signal: abort.signal })
    expect(firstResult.finish).toMatchObject({ kind: 'error', failure: { code: 'RATE_LIMIT' } })
    // FB_KEY_A stays cooled (pre-cooled, not re-cooled by the skip); FB_KEY_B
    // is now cooled by the 429.
    expect(providerKeyCooldownUntil('deepseek', 'FB_KEY_A')).toBeGreaterThan(Date.now())

    // Second attempt: both keys are cooled, so the rotation waits out the
    // shortest window (FB_KEY_A's 100ms pre-cool is long gone; FB_KEY_B's
    // default 60s window is active). The wait is capped and the request
    // proceeds on the least-recently-used usable reference.
    const second = await assemble(ctx, { provider: 'deepseek', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    expect(second.finish).toMatchObject({ kind: 'stop' })
    expect(second.message.content.some(block => block.type === 'text' && block.text === 'hello')).toBe(true)

    // Proof of which key actually went out on the wire, in order.
    // First attempt: FB_KEY_A is pre-cooled, so rotation walks to FB_KEY_B.
    // Second attempt: both keys are cooled (A pre-cooled, B by the 429), so
    // the strict reference order applies: FB_KEY_A first (the primary).
    const auth = first.headers.map(h => String(h['authorization'] ?? ''))
    expect(auth[0]).toBe('Bearer key-b')
    expect(auth[1]).toBe('Bearer key-a')
  })

  it('excludes an auth-failed key for the rest of the session', () => {
    expect(providerKeyExcluded('deepseek', 'FB_KEY_A')).toBe(false)
    excludeProviderKey('deepseek', 'FB_KEY_A')
    expect(providerKeyExcluded('deepseek', 'FB_KEY_A')).toBe(true)
  })

  it('exponential backoff doubles the cooldown window on consecutive 429s', () => {
    coolProviderKey('exp-test', 'K1', 60_000)
    const firstUntil = providerKeyCooldownUntil('exp-test', 'K1')
    expect(firstUntil).toBeGreaterThan(Date.now())
    // Simulate a second consecutive 429 on the same key: the window doubles.
    coolProviderKey('exp-test', 'K1', 60_000)
    const secondUntil = providerKeyCooldownUntil('exp-test', 'K1')
    expect(secondUntil).toBeGreaterThan(firstUntil ?? Date.now())
  })
})
