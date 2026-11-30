import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { providerKeyCooldownUntil } from '@deepseek-ai/dsh-llm-pi-ai'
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

    // First attempt: the mock's 429 becomes an in-band RATE_LIMIT error. The
    // settle path only runs when the stream completes a terminal finish
    // chunk (the consumer aborts a failed stream), so drive the request with
    // an explicit abort to guarantee the settle path sees the RATE_LIMIT chunk
    // and cools FB_KEY_A.
    const abort = new AbortController()
    const firstResult = await assemble(ctx, { provider: 'deepseek', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ], signal: abort.signal })
    expect(firstResult.finish).toMatchObject({ kind: 'error', failure: { code: 'RATE_LIMIT' } })
    expect(providerKeyCooldownUntil('deepseek', 'FB_KEY_A')).toBeGreaterThan(Date.now())

    // Second attempt, same request: the cooled reference is skipped and the
    // rotation pointer walks to FB_KEY_B, whose value the server now sees.
    const second = await assemble(ctx, { provider: 'deepseek', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    expect(second.finish).toMatchObject({ kind: 'stop' })
    expect(second.message.content.some(block => block.type === 'text' && block.text === 'hello')).toBe(true)

    // Proof of which key actually went out on the wire, in order.
    const auth = first.headers.map(h => String(h['authorization'] ?? ''))
    expect(auth[0]).toBe('Bearer key-a')
    expect(auth[1]).toBe('Bearer key-b')
  })
})
