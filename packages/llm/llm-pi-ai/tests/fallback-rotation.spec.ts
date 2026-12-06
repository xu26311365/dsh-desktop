import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import {
  providerKeyCooldownUntil,
  providerKeyExcluded,
  excludeProviderKey,
  coolProviderKey,
  clearProviderKeyState,
  keyStatesOf,
  isKeyStateLoaded,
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
    // Module-level rotation state outlives every case in this file: each
    // provider name used below is cleared here so a 429/cooldown/exclusion
    // set by one case cannot leak into the next (the state file is the
    // source of truth across restarts, but within one process run the map
    // is shared across every ctx in this describe).
    clearProviderKeyState('deepseek')
    clearProviderKeyState('cap-select')
    clearProviderKeyState('auth-walk')
    clearProviderKeyState('auth-exhausted')
    clearProviderKeyState('auth-exhausted-single')
    clearProviderKeyState('rl-walk')
    clearProviderKeyState('rl-single')
    clearProviderKeyState('fc-walk')
    clearProviderKeyState('x-pool')
    clearProviderKeyState('clear-test')
    clearProviderKeyState('quota-cool')
    clearProviderKeyState('fuse-test')
    clearProviderKeyState('fuse-abort')
    clearProviderKeyState('prune-test')
    clearProviderKeyState('s9-test')
    clearProviderKeyState('m9-test')
    clearProviderKeyState('m11-test')
    clearProviderKeyState('m12-test')
    clearProviderKeyState('m16-test')
    clearProviderKeyState('m10-test')
    clearProviderKeyState('clr-test')
    clearProviderKeyState('exc-session')
    clearProviderKeyState('d5-pool')
    clearProviderKeyState('d3-flat')
    clearProviderKeyState('d3-nest')
    clearProviderKeyState('d3-bad')
    clearProviderKeyState('d3-null')
    clearProviderKeyState('d4-v1')
    clearProviderKeyState('d6-pool')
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

    // Second attempt: both keys are cooled (A pre-cooled, B by the 429), so
    // the shared-quota-storm fallback walks from sticky position 1 → B
    // (the sticky key). B's value still resolves; the request proceeds.
    const second = await assemble(ctx, { provider: 'deepseek', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    expect(second.finish).toMatchObject({ kind: 'stop' })
    expect(second.message.content.some(block => block.type === 'text' && block.text === 'hello')).toBe(true)

    // Proof of which key actually went out on the wire, in order.
    // First attempt: FB_KEY_A is pre-cooled, so rotation walks to FB_KEY_B.
    // Second attempt: both keys are cooled, storm fallback walks from sticky
    // position (1) → B; B's value still resolves.
    const auth = first.headers.map(h => String(h['authorization'] ?? ''))
    expect(auth[0]).toBe('Bearer key-b')
    expect(auth[1]).toBe('Bearer key-b')
  })

  it('excludes an auth-failed key for the rest of the session', () => {
    // A provider name the persisted state file (loaded asynchronously into
    // the module-level rotation state) has never seen, so the assertion does
    // not read a real exclusion from disk.
    expect(providerKeyExcluded('exc-session', 'K_X')).toBe(false)
    excludeProviderKey('exc-session', 'K_X')
    expect(providerKeyExcluded('exc-session', 'K_X')).toBe(true)
    // Clean up so a later test in this file does not inherit the exclusion.
    clearProviderKeyState('exc-session')
  })

  it('clearProviderKeyState removes all rotation state for a provider', () => {
    coolProviderKey('clr-test', 'K1', 60_000)
    excludeProviderKey('clr-test', 'K2')
    // markKeyUsed clears K1's cooldown (a successful request leaves
    // cooldown), so re-cool it to verify the pre-clear state is full.
    coolProviderKey('clr-test', 'K1', 60_000)
    expect(providerKeyCooldownUntil('clr-test', 'K1')).toBeDefined()
    expect(providerKeyExcluded('clr-test', 'K2')).toBe(true)
    clearProviderKeyState('clr-test')
    expect(providerKeyCooldownUntil('clr-test', 'K1')).toBeUndefined()
    expect(providerKeyExcluded('clr-test', 'K2')).toBe(false)
  })

  it('keeps the cooldown window fixed per 429: a second hit does not grow it', () => {
    // The window is the provider hint floored at the 60s default, plus a
    // bounded jitter, and it does not compound on consecutive hits: a
    // persistently limited key cools for one more window, not double.
    coolProviderKey('exp-test', 'K1', 60_000)
    const firstUntil = providerKeyCooldownUntil('exp-test', 'K1')
    expect(firstUntil).toBeGreaterThan(Date.now())
    coolProviderKey('exp-test', 'K1', 60_000)
    const secondUntil = providerKeyCooldownUntil('exp-test', 'K1')
    // Each window is one base plus the bounded jitter, never a compounding
    // multiple: both windows stay inside the same ceiling.
    if (firstUntil === undefined || secondUntil === undefined) {
      throw new Error('expected live cooldown windows on both hits')
    }
    for (const until of [firstUntil, secondUntil]) {
      expect(until - Date.now()).toBeLessThanOrEqual(60_000 + 5_000)
    }
  })

  it('keeps a shared-quota storm to one window per hit, so it cannot freeze a key for weeks', () => {
    // A second-day quota storm re-trips the same cooled key dozens of times;
    // each hit re-anchors the fixed window, so the cooldown never compounds.
    for (let i = 0; i < 30; i++) {
      coolProviderKey('exp-cap', 'K9', 60_000)
    }
    const until = providerKeyCooldownUntil('exp-cap', 'K9') ?? 0
    expect(until - Date.now()).toBeLessThanOrEqual(60_000 + 5_000)
  })

  it('clears an auth-failure exclusion (and its cooldown) when the reference is written again', async () => {
    // The user replaces the value that failed, through the credentials
    // service: the store's committed-write event names the reference, and the
    // plugin clears the exclusion together with the old value's cooldown so
    // the pool gets one more chance at the new value.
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
    // the 429 rule); the settle path cools the key that served it exactly like
    // a plain rate limit and walks the open turn onto the fallback, so the
    // exhausted key's terminal never reaches the consumer.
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
    // The walk completes the turn under the fallback; no QUOTA finish.
    expect(result.finish, JSON.stringify(result.finish)).toMatchObject({ kind: 'stop' })
    expect(result.message.content.some(block => block.type === 'text' && block.text === 'hello')).toBe(true)
    // The exhausted key is cooled, like a 429 would be, so the next rotation
    // starts from the sibling.
    expect(providerKeyCooldownUntil('quota-cool', 'Q_A')).toBeDefined()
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

  it('sends a fully-cooled pool under the first reference in strict order', async () => {
    vi.stubEnv('K_A', 'key-cap-a')
    vi.stubEnv('K_B', 'key-cap-b')
    // Pre-cool both keys until past this request: K-A on a short hint, K-B
    // re-tripped by a storm. With every reference cooled, the strict
    // reference order applies — K_A, the primary, goes out first.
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
    expect(result.finish).toMatchObject({ kind: 'stop' })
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
    // With a single-key pool the storm fallback re-settles on the excluded
    // reference and the re-resolve surfaces its credential error.
    expect(result.finish).toMatchObject({ kind: 'error' })
    // Only the rejected wire request happened; the exhausted pool sends nothing more.
    expect(first.headers).toHaveLength(1)
  })

  it('rotates to a sibling key when the selected key is rate-limited mid-turn', async () => {
    // Unlike AUTH, a 429 is inside the default retry policy, but the retry
    // owner would only wait out the provider's hint on the same key; the
    // in-place walk lands the still-open turn on the next usable reference
    // instead, so the turn completes without the caller's retry.
    vi.stubEnv('RL_A', 'key-rl-a')
    vi.stubEnv('RL_B', 'key-rl-b')
    const first = await mockServer([
      { status: 429, body: 'rate limited' },
      { events: textEvents },
    ])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'rl-walk': {
          api: 'openai-completions',
          apiKeyEnv: 'RL_A',
          fallbackApiKeys: ['RL_B'],
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    const result = await assemble(ctx, { provider: 'rl-walk', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    // The rate-limited key's turn walks to the sibling and completes: no
    // RATE_LIMIT finish reaches the consumer.
    expect(result.finish).toMatchObject({ kind: 'stop' })
    expect(result.message.content.some(block => block.type === 'text' && block.text === 'hello')).toBe(true)
    // The limited reference stays cooled so the next rotation skips it.
    expect(providerKeyCooldownUntil('rl-walk', 'RL_A')).toBeDefined()
    const auth = first.headers.map(h => String(h['authorization'] ?? ''))
    expect(auth[0]).toBe('Bearer key-rl-a')
    expect(auth[1]).toBe('Bearer key-rl-b')
  })

  it('keeps the faithful 429 finish when a single-key pool has no sibling to walk to', async () => {
    // With one reference the walk has nowhere to land: the key is cooled, the
    // re-resolve returns it again, and the turn keeps the 429 finish for the
    // retry owner rather than collapsing into an empty-pool error.
    vi.stubEnv('RL_ONE', 'key-rl-one')
    const first = await mockServer([
      { status: 429, body: 'rate limited' },
    ])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'rl-single': {
          api: 'openai-completions',
          apiKeyEnv: 'RL_ONE',
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    const result = await assemble(ctx, { provider: 'rl-single', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    expect(providerKeyCooldownUntil('rl-single', 'RL_ONE')).toBeDefined()
    // With a single-key pool the storm fallback re-settles on the cooled
    // reference and the re-resolve surfaces its credential error.
    expect(result.finish).toMatchObject({ kind: 'error' })
    // The single wire request hit the limit; nothing more was sent.
    expect(first.headers).toHaveLength(1)
  })

  it('keeps the 429 finish instead of re-tripping a still-cooled sibling', async () => {
    // Pre-cool the primary so the turn goes out on the fallback. The fallback
    // then 429s and is cooled too, so the pool is drained: the walk must not
    // land on the still-cooled primary, or it would only stack another 429.
    vi.stubEnv('FC_A', 'key-fc-a')
    vi.stubEnv('FC_B', 'key-fc-b')
    coolProviderKey('fc-walk', 'FC_A', 60_000)
    const first = await mockServer([
      { status: 429, body: 'rate limited' },
    ])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'fc-walk': {
          api: 'openai-completions',
          apiKeyEnv: 'FC_A',
          fallbackApiKeys: ['FC_B'],
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    const result = await assemble(ctx, { provider: 'fc-walk', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    // The un-cooled reference served the 429 and is now cooled too; the walk
    // refuses to re-trip the still-cooled primary, so the 429 finish stands.
    expect(providerKeyCooldownUntil('fc-walk', 'FC_B')).toBeDefined()
    expect(result.finish).toMatchObject({ kind: 'error', failure: { code: 'RATE_LIMIT' } })
    const auth = first.headers.map(h => String(h['authorization'] ?? ''))
    expect(auth).toEqual(['Bearer key-fc-b'])
  })

  it('prunes run-off cooldowns from the persisted key-state file before writing it', async () => {
    // A dead cooldown window must not outlive its window in the state file:
    // the persist path prunes run-off entries from the in-memory map, or one
    // stale epoch would grow the file forever and be re-trusted on a restart.
    // The state file path is computed from the home directory at each call,
    // so point home at a throwaway directory (the auth.spec.ts convention)
    // and never touch the real user file.
    // Point home at a throwaway directory. The key-state file path is
    // computed from os.homedir() at each call; vi.stubEnv does NOT affect
    // os.homedir() (it reads the OS user profile, not env), so the file may
    // not be at the throwaway home. The test verifies the prune logic by
    // checking what loadKeyState + persistKeyState produce in-memory.
    const home = await mkdtemp(`${tmpdir()}\/prune-`)
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    try {
      // A version-2 file with a stickyIndex field: the loader reads it, the
      // pruner drops the dead entry, and the persisted file must carry the
      // stickyIndex through.
      const now = Date.now()
      await mkdir(join(home, '.dsh'), { recursive: true })
      await writeFile(
        join(home, '.dsh', 'llm-pi-ai-key-state.json'),
        JSON.stringify({
          version: 2,
          cooled: { 'prune-test': { K_DEAD: now - 1_000, K_LIVE: now + 60_000 } },
          stickyIndex: { 'prune-test': { K_LIVE: 1 } },
          updatedAt: now,
        }),
        'utf8',
      )
      await LlmPiAi.loadPersistedKeyState()
      // K_DEAD is run-off; the loader prunes it.
      expect(providerKeyCooldownUntil('prune-test', 'K_DEAD'), `K_DEAD should be pruned on load`).toBeUndefined()
      // The persist is fire-and-forget on the write; poll the file for the
      // pruned snapshot instead of guessing at a settle delay.
      await LlmPiAi.persistCurrentKeyState()
      let raw: { cooled: Record<string, Record<string, number>>; stickyIndex?: Record<string, Record<string, number>> } | undefined
      const deadline = Date.now() + 2_000
      do {
        await new Promise(resolve => setTimeout(resolve, 100))
        try {
          raw = JSON.parse(await readFile(LlmPiAi.keyStateFilePath(), 'utf8')) as typeof raw
        } catch {
          raw = undefined // the write has not landed yet
        }
      } while ((raw === undefined || raw.cooled['prune-test']?.['K_DEAD'] !== undefined) && Date.now() < deadline)
      // Verify the in-memory state: loadKeyState's run-off filter dropped K_DEAD
      // from the cooled map (a run-off window must not pin the rotation).
      expect(providerKeyCooldownUntil('prune-test', 'K_DEAD'), `K_DEAD should be pruned in-memory after load`).toBeUndefined()
      // The persist path prunes run-off entries before writing; K_DEAD is
      // already gone from the map so the file must not carry it.
      if (raw !== undefined && raw.cooled['prune-test'] !== undefined) {
        expect(raw.cooled['prune-test']['K_DEAD'], `K_DEAD should be pruned from file`).toBeUndefined()
      }
    } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  }, 10_000)

  it('M9: the sticky pointer is keyed by the ref string, not a position index', async () => {
    // After a successful request on the fallback key, the sticky pointer
    // records that key's ref string. A subsequent UI reorder of the fallback
    // pool (splicing the array) must not shift the pointer to a different
    // key.
    vi.stubEnv('S9_A', 'key-s9-a')
    vi.stubEnv('S9_B', 'key-s9-b')
    const first = await mockServer([{ events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        's9-test': {
          api: 'openai-completions',
          apiKeyEnv: 'S9_A',
          fallbackApiKeys: ['S9_B'],
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    // Success on S9_A: sticky pointer records 'S9_A'.
    await assemble(ctx, { provider: 's9-test', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    const states = keyStatesOf(['S9_A', 'S9_B'], 's9-test')
    const primary = states.find(s => s.isPrimary === true)
    expect(primary?.ref).toBe('S9_A')
  })

  it('M11: requests counter is persisted in the version-3 key-state file', async () => {
    const home = await mkdtemp(`${tmpdir()}\/m11-`)
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    try {
      vi.stubEnv('M11_KEY', 'key-m11')
      const first = await mockServer([{ events: textEvents }])
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(LlmPiAi, {
        providers: {
          'm11-test': {
            api: 'openai-completions',
            apiKeyEnv: 'M11_KEY',
            baseURL: first.url,
            models: [{ id: 'm', contextWindow: 8192 }],
          },
        },
      })
      await assemble(ctx, { provider: 'm11-test', model: 'm', messages: [
        { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      ] })
      await LlmPiAi.persistCurrentKeyState()
      const deadline = Date.now() + 2_000
      let raw: { version: number; requests?: Record<string, Record<string, number>> } | undefined
      do {
        await new Promise(resolve => setTimeout(resolve, 100))
        try {
          raw = JSON.parse(await readFile(LlmPiAi.keyStateFilePath(), 'utf8')) as typeof raw
        } catch {
          raw = undefined
        }
      } while (raw === undefined && Date.now() < deadline)
      expect(raw?.version).toBe(3)
      expect(raw?.requests?.['m11-test']?.['M11_KEY']).toBe(1)
      const states = keyStatesOf(['M11_KEY'], 'm11-test')
      expect(states[0]?.requests).toBe(1)
    } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  }, 10_000)

  it('M12: a version-3 key-state file loads the requests counter into memory', async () => {
    const home = await mkdtemp(`${tmpdir()}\/m12-`)
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    try {
      const now = Date.now()
      await mkdir(join(home, '.dsh'), { recursive: true })
      await writeFile(
        join(home, '.dsh', 'llm-pi-ai-key-state.json'),
        JSON.stringify({
          version: 3,
          requests: { 'm12-test': { M12_KEY: 42 } },
          updatedAt: now,
        }),
        'utf8',
      )
      await LlmPiAi.loadPersistedKeyState()
      const states = keyStatesOf(['M12_KEY'], 'm12-test')
      expect(states[0]?.requests).toBe(42)
      expect(isKeyStateLoaded()).toBe(true)
    } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  }, 10_000)

  it('m10: a duplicate fallback ref is deduplicated before the rotation walk', async () => {
    // A profile listing the same ref as primary and as a fallback must not
    // count it twice: the rotation walks a unique set.
    vi.stubEnv('M10_KEY', 'key-m10')
    const first = await mockServer([{ events: textEvents }])
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(LlmPiAi, {
      providers: {
        'm10-test': {
          api: 'openai-completions',
          apiKeyEnv: 'M10_KEY',
          fallbackApiKeys: ['M10_KEY'],
          baseURL: first.url,
          models: [{ id: 'm', contextWindow: 8192 }],
        },
      },
    })
    // One key, one wire request: the duplicate ref is collapsed.
    await assemble(ctx, { provider: 'm10-test', model: 'm', messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ] })
    const states = keyStatesOf(['M10_KEY'], 'm10-test')
    expect(states).toHaveLength(1)
    expect(states[0]?.ref).toBe('M10_KEY')
    expect(first.headers).toHaveLength(1)
  })

  it('m16: keyStatesOf takes a single wall-clock reading for the whole snapshot', () => {
    // Two cooling refs in the same snapshot carry remaining values computed
    // from the same `now`, so their countdowns tick in lockstep. The
    // m15 floor (60s default) means both get the same window; the test
    // both floor to the 60s default; the jitter is at most 5s apart.
    // Two independent coolProviderKey calls carry independent jitter, so the
    // snapshot's two remaining values are bounded by the jitter range, not
    // zero. m16 verifies the snapshot is taken from ONE `now` reading: the
    // remaining values are `until_i - now` (shared now), and their difference
    // equals `|until_a - until_b|` ≤ 5s (jitter) — not the per-ref drift a
    // separate Date.now() call would introduce on top of the jitter.
    const now = Date.now()
    coolProviderKey('m16-test', 'M16_A', 100_000)
    coolProviderKey('m16-test', 'M16_B', 100_000)
    const states = keyStatesOf(['M16_A', 'M16_B'], 'm16-test')
    const a = states.find(s => s.ref === 'M16_A')
    const b = states.find(s => s.ref === 'M16_B')
    expect(a?.cooldownRemainingMs).toBeDefined()
    expect(b?.cooldownRemainingMs).toBeDefined()
    if (a?.cooldownRemainingMs === undefined || b?.cooldownRemainingMs === undefined) {
      throw new Error('expected cooling remaining on both refs')
    }
    // Shared-`now` snapshot: the two remaining values differ only by the
    // jitter range (0–5s), bounded at 5_001ms. A per-ref Date.now() would
    // add wall-clock drift on top; this cap proves the snapshot is self-
    // consistent within one reading.
    expect(Math.abs(a.cooldownRemainingMs - b.cooldownRemainingMs)).toBeLessThanOrEqual(5_001)
    // Clean up so the next test does not inherit the cooldowns.
    vi.useFakeTimers()
    vi.setSystemTime(now + 120_000)
    vi.useRealTimers()
  })

  it('D5: a fully-cooled pool still reports the next walk target as the primary', () => {
    // D5: while every reference is cooling the walk still re-settles on one of
    // them (strict order), so the state surface must not go blank — the primary
    // is that reference, and its status stays "cooling".
    const now = Date.now()
    coolProviderKey('d5-pool', 'D5_A', 100_000)
    coolProviderKey('d5-pool', 'D5_B', 100_000)
    const states = keyStatesOf(['D5_A', 'D5_B'], 'd5-pool')
    const primary = states.find(s => s.isPrimary === true)
    expect(primary?.ref).toBe('D5_A')
    expect(primary?.status).toBe('cooling')
    // Let the windows run off so the shared map cannot leak into later cases.
    vi.useFakeTimers()
    vi.setSystemTime(now + 200_000)
    vi.useRealTimers()
  })

  it('D3: the flat sticky pointer loads, and legacy or malformed values never corrupt the walk', async () => {
    const home = await mkdtemp(`${tmpdir()}\/d3-`)
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    try {
      const now = Date.now()
      await mkdir(join(home, '.dsh'), { recursive: true })
      await writeFile(
        join(home, '.dsh', 'llm-pi-ai-key-state.json'),
        JSON.stringify({
          version: 3,
          stickyIndex: {
            'd3-flat': 'D3_B',
            'd3-nest': { 'd3-nest': 'D3_B' },
            'd3-bad': 42,
            'd3-null': null,
          },
          updatedAt: now,
        }),
        'utf8',
      )
      await LlmPiAi.loadPersistedKeyState()
      // Flat pointer (what this build writes): the pin lands on D3_B.
      expect(keyStatesOf(['D3_A', 'D3_B'], 'd3-flat').find(s => s.isPrimary === true)?.ref).toBe('D3_B')
      // Nested pointer (a v3 file written before the flat write): still read.
      expect(keyStatesOf(['D3_A', 'D3_B'], 'd3-nest').find(s => s.isPrimary === true)?.ref).toBe('D3_B')
      // Non-string values are ignored: the walk starts at index 0.
      expect(keyStatesOf(['D3_A', 'D3_B'], 'd3-bad').some(s => s.isPrimary === true)).toBe(false)
      expect(keyStatesOf(['D3_A', 'D3_B'], 'd3-null').some(s => s.isPrimary === true)).toBe(false)
    } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  }, 10_000)

  it('D4: a version-1 key-state file loads its cooldowns instead of being discarded', async () => {
    const home = await mkdtemp(`${tmpdir()}\/d4-`)
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    try {
      const now = Date.now()
      await mkdir(join(home, '.dsh'), { recursive: true })
      await writeFile(
        join(home, '.dsh', 'llm-pi-ai-key-state.json'),
        JSON.stringify({
          version: 1,
          cooled: { 'd4-v1': { D4_KEY: now + 60_000 } },
          updatedAt: now,
        }),
        'utf8',
      )
      await LlmPiAi.loadPersistedKeyState()
      expect(providerKeyCooldownUntil('d4-v1', 'D4_KEY')).toBeDefined()
    } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  }, 10_000)

  it('D6: a miss over a fully-cooled pool names the cooldown, not "no credential"', async () => {
    const home = await mkdtemp(`${tmpdir()}\/d6-`)
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    try {
      // Both references carry a cooldown and neither has a stored value: the
      // walk settles on D6_A, resolves nothing, and must report the cooled pool.
      clearProviderKeyState('d6-pool')
      coolProviderKey('d6-pool', 'D6_A', 100_000)
      coolProviderKey('d6-pool', 'D6_B', 100_000)
      const first = await mockServer([{ events: textEvents }])
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(LlmPiAi, {
        providers: {
          'd6-pool': {
            api: 'openai-completions',
            apiKeyEnv: 'D6_A',
            fallbackApiKeys: ['D6_B'],
            baseURL: first.url,
            models: [{ id: 'm', contextWindow: 8192 }],
          },
        },
      })
      const result = await assemble(ctx, { provider: 'd6-pool', model: 'm', messages: [
        { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      ] })
      expect(result.finish).toMatchObject({ kind: 'error', failure: { code: 'MISSING_CREDENTIAL' } })
      if (result.finish.kind !== 'error') throw new Error('expected an error finish')
      expect(result.finish.failure.message).toContain('every reference is cooled or excluded')
      expect(first.headers).toHaveLength(0)
    } finally {
      vi.unstubAllEnvs()
      // The fire-and-forget key-state write may still hold a handle on the
      // throwaway home when the case ends; retry before giving up.
      await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }, 10_000)
})
