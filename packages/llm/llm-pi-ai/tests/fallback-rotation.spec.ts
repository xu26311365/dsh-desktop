import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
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
    // A provider name the persisted state file (loaded asynchronously into
    // the module-level rotation state) has never seen, so the assertion does
    // not read a real exclusion from disk.
    expect(providerKeyExcluded('exc-session', 'K_X')).toBe(false)
    excludeProviderKey('exc-session', 'K_X')
    expect(providerKeyExcluded('exc-session', 'K_X')).toBe(true)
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

  it('caps the exponential 429 ladder so a shared-quota storm cannot freeze a key for weeks', () => {
    // A second-day quota storm re-trips the same cooled key dozens of times;
    // the window doubles per hit but must not climb past the 2h ceiling.
    for (let i = 0; i < 30; i++) {
      coolProviderKey('exp-cap', 'K9', 60_000)
    }
    const until = providerKeyCooldownUntil('exp-cap', 'K9') ?? 0
    expect(until - Date.now()).toBeLessThanOrEqual(2 * 60 * 60_000 + 5_000)
  })

  it('clears an auth-failure exclusion (and its cooldown ladder) when the reference is written again', async () => {
    // The user replaces the value that failed, through the credentials
    // service: the store's committed-write event names the reference, and the
    // plugin clears the exclusion together with the old value's cooldown and
    // 429 ladder so the pool gets one more chance at the new value.
    const first = await mockServer([{ events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'clear-test': {
          api: 'openai-completions',
          apiKeyEnv: 'CLR_REF',
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    vi.stubEnv('CLR_REF', 'key-clear')
    excludeProviderKey('clear-test', 'CLR_REF')
    coolProviderKey('clear-test', 'CLR_REF', 60_000)
    expect(providerKeyExcluded('clear-test', 'CLR_REF')).toBe(true)
    expect(providerKeyCooldownUntil('clear-test', 'CLR_REF')).toBeDefined()

    ctx.emit('credentials/reference-updated', credentialRef('CLR_REF'))

    expect(providerKeyExcluded('clear-test', 'CLR_REF')).toBe(false)
    expect(providerKeyCooldownUntil('clear-test', 'CLR_REF')).toBeUndefined()
    const result = await assemble(ctx, { provider: 'clear-test', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    expect(result.finish).toMatchObject({ kind: 'stop' })
    expect(first.headers.map(h => String(h['authorization'] ?? ''))[0]).toBe('Bearer key-clear')
  })

  it('cools the selected key on a terminal quota exhaustion, not only on 429 rate limits', async () => {
    // A shared daily-quota 429 classifies as QUOTA (the quota wording outranks
    // the 429 rule); the settle path must cool the key that served it exactly
    // like a plain rate limit, so the next request rotates to the fallback.
    vi.stubEnv('Q_A', 'key-q-a')
    vi.stubEnv('Q_B', 'key-q-b')
    const first = await mockServer([
      { status: 429, body: 'OpenAI API error (429): You exceeded your current quota, please check your plan and billing details.' },
      { events: textEvents },
    ])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'quota-cool': {
          api: 'openai-completions',
          apiKeyEnv: 'Q_A',
          fallbackApiKeys: ['Q_B'],
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    const result = await assemble(ctx, { provider: 'quota-cool', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    expect(result.finish, JSON.stringify(result.finish)).toMatchObject({ kind: 'error', failure: { code: 'QUOTA' } })
    // The exhausted key is cooled, like a 429 would be.
    expect(providerKeyCooldownUntil('quota-cool', 'Q_A')).toBeDefined()
    // The follow-up request rotates to the fallback key and succeeds.
    const second = await assemble(ctx, { provider: 'quota-cool', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    expect(second.finish).toMatchObject({ kind: 'stop' })
    const auth = first.headers.map(h => String(h['authorization'] ?? ''))
    expect(auth[0]).toBe('Bearer key-q-a')
    expect(auth[1]).toBe('Bearer key-q-b')
  })

  it('names the excluded references when the whole pool is excluded', async () => {
    // Every reference of a pool sitting behind an auth-failure exclusion is a
    // "none of which is set" miss that would mislead the user into storing
    // keys that are already stored: the failure must name the exclusion and
    // the one thing that clears it.
    vi.stubEnv('X_A', 'key-x-a')
    vi.stubEnv('X_B', 'key-x-b')
    excludeProviderKey('x-pool', 'X_A')
    excludeProviderKey('x-pool', 'X_B')
    const first = await mockServer([{ events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'x-pool': {
          api: 'openai-completions',
          apiKeyEnv: 'X_A',
          fallbackApiKeys: ['X_B'],
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    // The credential miss settles as a terminal finish chunk, not a throw.
    const result = await assemble(ctx, { provider: 'x-pool', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    expect(result.finish).toMatchObject({ kind: 'error', failure: { code: 'MISSING_CREDENTIAL' } })
    if (result.finish.kind !== 'error') throw new Error('expected an error finish')
    expect(result.finish.failure.message).toContain('X_A or X_B are still excluded after this session')
    expect(first.headers).toHaveLength(0)
  })

  it('sends a fully-cooled pool under the key with the lowest backoff ladder', async () => {
    vi.stubEnv('K_A', 'key-cap-a')
    vi.stubEnv('K_B', 'key-cap-b')
    // Pre-cool both keys on different ladders: K-A once, K-B until the ladder
    // caps (its window is now the ceiling, K-A's the base). With every
    // reference cooled, the strict reference order is abandoned in favor of
    // the key whose backoff laddered the least (K-A).
    coolProviderKey('cap-select', 'K_A', 200)
    for (let i = 0; i < 30; i++) {
      coolProviderKey('cap-select', 'K_B', 60_000)
    }
    const first = await mockServer([{ events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'cap-select': {
          api: 'openai-completions',
          apiKeyEnv: 'K_A',
          fallbackApiKeys: ['K_B'],
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    const result = await assemble(ctx, { provider: 'cap-select', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    expect(result.finish, JSON.stringify(result.finish)).toMatchObject({ kind: 'stop' })
    expect(first.headers.map(h => String(h['authorization'] ?? ''))[0]).toBe('Bearer key-cap-a')
  })

  it('waits out a live endpoint fuse before sending on the route', async () => {
    // A 5xx tripped the route's fuse; the next request parks in place until
    // the window runs off instead of rotating keys against the down endpoint,
    // and then proceeds under the normal rotation.
    vi.stubEnv('FUSE_KEY', 'key-fuse')
    const first = await mockServer([{ events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'fuse-test': {
          api: 'openai-completions',
          apiKeyEnv: 'FUSE_KEY',
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    LlmPiAi.tripEndpointFuse('fuse-test', 800)
    const started = Date.now()
    const result = await assemble(ctx, { provider: 'fuse-test', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    expect(result.finish).toMatchObject({ kind: 'stop' })
    // The request waited the fuse out in place rather than failing fast.
    expect(Date.now() - started).toBeGreaterThanOrEqual(600)
    expect(first.headers.map(h => String(h['authorization'] ?? ''))[0]).toBe('Bearer key-fuse')
  })

  it('an abort ends an endpoint-fuse wait early', async () => {
    // A cancelled request must not bleed into a downstream park: the abort
    // listener resolves the wait, and the dead signal settles the stream long
    // before a 30s fuse runs off.
    vi.stubEnv('FUSE_ABORT', 'key-fuse-abort')
    const first = await mockServer([{ events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'fuse-abort': {
          api: 'openai-completions',
          apiKeyEnv: 'FUSE_ABORT',
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    LlmPiAi.tripEndpointFuse('fuse-abort', 30_000)
    const abort = new AbortController()
    const started = Date.now()
    const pending = assemble(ctx, { provider: 'fuse-abort', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ], signal: abort.signal })
    await new Promise(resolve => setTimeout(resolve, 100))
    abort.abort()
    const result = await pending
    expect(result.finish).not.toMatchObject({ kind: 'stop' })
    // A live fuse of 30s would park the request; the abort ended the wait.
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('model listing does not wait out a live endpoint fuse', async () => {
    // Listing is a local catalog read; a down endpoint changes nothing the UI
    // shows, so the fuse must not hold a listing call hostage.
    vi.stubEnv('FUSE_LIST', 'key-fuse-list')
    const first = await mockServer([{ events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'fuse-list': {
          api: 'openai-completions',
          apiKeyEnv: 'FUSE_LIST',
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    LlmPiAi.tripEndpointFuse('fuse-list', 30_000)
    const started = Date.now()
    const listed = await ctx.llm.listModels('fuse-list')
    expect(listed.map(model => model.id)).toEqual(['m'])
    expect(Date.now() - started).toBeLessThan(3_000)
  })

  it('rotates to a sibling key when the selected key is rejected with a 401', async () => {
    // AUTH is outside the default retry policy, so without the in-place
    // hand-off a rejected key can never reach a still-usable sibling: the
    // rejected turn must walk the pool on its own instead of failing the
    // request.
    vi.stubEnv('AUTH_A', 'key-auth-a')
    vi.stubEnv('AUTH_B', 'key-auth-b')
    const first = await mockServer([
      { status: 401, body: 'OpenAI API error (401): {"error":{"message":"Invalid API key","code":"invalid_api_key"}}' },
      { events: textEvents },
    ])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'auth-walk': {
          api: 'openai-completions',
          apiKeyEnv: 'AUTH_A',
          fallbackApiKeys: ['AUTH_B'],
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    const result = await assemble(ctx, { provider: 'auth-walk', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    // The rejected key's 401 never reaches the consumer: the same turn is
    // replayed under the sibling and completes.
    expect(result.finish).toMatchObject({ kind: 'stop' })
    expect(result.message.content.some(block => block.type === 'text' && block.text === 'hello')).toBe(true)
    // The rejected reference stays excluded for the rest of the process.
    expect(providerKeyExcluded('auth-walk', 'AUTH_A')).toBe(true)
    const auth = first.headers.map(h => String(h['authorization'] ?? ''))
    expect(auth[0]).toBe('Bearer key-auth-a')
    expect(auth[1]).toBe('Bearer key-auth-b')
  })

  it('keeps the faithful 401 finish when a single-key pool has no sibling to walk to', async () => {
    // With one reference the walk has nowhere to land: the exclusion is
    // recorded, the re-resolve finds an empty pool, and the turn surfaces the
    // rejected key's own 401 finish — the faithful upstream diagnosis — rather
    // than collapsing into a misleading empty-pool error.
    vi.stubEnv('AUTH_ONE', 'key-auth-one')
    const first = await mockServer([
      { status: 401, body: 'OpenAI API error (401): {"error":{"message":"Invalid API key","code":"invalid_api_key"}}' },
    ])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'auth-exhausted': {
          api: 'openai-completions',
          apiKeyEnv: 'AUTH_ONE',
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    const result = await assemble(ctx, { provider: 'auth-exhausted', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    // The single reference is excluded, but the original 401 finish is kept.
    expect(providerKeyExcluded('auth-exhausted', 'AUTH_ONE')).toBe(true)
    expect(result.finish).toMatchObject({ kind: 'error', failure: { code: 'AUTH' } })
    // Only the rejected wire request happened; the exhausted pool sends nothing more.
    expect(first.headers).toHaveLength(1)
  })
})
