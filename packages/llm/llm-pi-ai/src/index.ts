/**
 * Generic pi-ai-backed LLM adapter plugin. One plugin instance owns a dict of
 * provider routes; a route naming an installed pi-ai provider inherits that
 * provider's endpoint, protocol, and model catalog as defaults, and a route
 * pi-ai does not ship is declared outright. Profile facts resolve per request
 * over the optional `llm-pi-ai` user-settings section and the optional
 * credential seam, so a changed key, endpoint, model, or knob reaches the next
 * request without a restart; a changed *route set* (or a route's
 * registration-captured retry policy) re-registers the same adapter instance
 * in place.
 *
 * ```yaml
 * - id: llm
 *   name: '@deepseek-ai/dsh-llm-pi-ai'
 *   config:
 *     providers:
 *       # Catalog route: everything but the credential comes from pi-ai.
 *       openai:
 *         apiKeyEnv: OPENAI_API_KEY
 *         retryPolicy:
 *           mode: normal
 *           maxRetries: 2
 *       # Catalog route with the catalog narrowed and one capacity corrected.
 *       anthropic:
 *         apiKeyEnv: ANTHROPIC_API_KEY
 *         models:
 *           - id: claude-sonnet-4-5
 *             contextWindow: 200000
 *       # Hand-declared route: pi-ai ships nothing under this key.
 *       acme-gateway:
 *         displayName: Acme Gateway
 *         apiKeyEnv: ACME_GATEWAY_API_KEY
 *         api: openai-completions
 *         baseURL: https://gateway.acme.example/v1
 *         # Reasoning dialect for a URL pi-ai cannot recognize.
 *         compat:
 *           thinkingFormat: deepseek
 *         models:
 *           - id: acme-large
 *             name: Acme Large
 *             contextWindow: 65536
 *             maxTokens: 4096
 *           - id: acme-think
 *             name: Acme Think
 *             contextWindow: 262144
 *             maxTokens: 32768
 *             # key = selectable level, value = wire spelling; only off may
 *             # leave the value empty (supported, send nothing).
 *             reasoningEfforts:
 *               off:
 *               high: high
 *               max: ultra
 * ```
 *
 * A composition layer that adds a route without restating this dict writes a
 * row of `@deepseek-ai/dsh-llm-pi-ai/provider` instead: its config is the route
 * key in `provider` and the profile fields beside it. This plugin serves the
 * routes of those rows together with the dict's. Of the declarations that name
 * one route, the one that comes last in the composed entry list is in effect,
 * and the dict takes the position of this plugin's row, so a row that a home
 * patch adds replaces the dict entry of the same route.
 *
 * ```yaml
 * - id: llm-pi-ai-team-gateway
 *   name: '@deepseek-ai/dsh-llm-pi-ai/provider'
 *   config:
 *     provider: team-gateway
 *     displayName: Team Gateway
 *     apiKeyEnv: TEAM_GATEWAY_API_KEY
 *     api: openai-completions
 *     baseURL: https://gateway.team.example/v1
 *     models:
 *       - id: team-large
 * ```
 *
 * @module @deepseek-ai/dsh-llm-pi-ai
 */
import type {} from '@deepseek-ai/dsh-settings'

import type {} from '@deepseek-ai/cordis-plugin-loader'

import type { Context } from '@deepseek-ai/cordis'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import type { ApiKeyRejection } from '@deepseek-ai/dsh-credentials'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import { INVALID_CREDENTIAL_CODE, LlmError, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import type { AdapterRegistrationHandle, DirectoryRegistrationHandle, LlmConfigurableProvider, LlmKeyStateInfo } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-fs'
import { deepEqualJson } from '@deepseek-ai/dsh-util-values'
import { homedir } from 'node:os'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join as joinPath, dirname } from 'node:path'
import { PiAiAdapter } from './adapter.ts'
import { authContextFrom, credentialStoreFrom } from './auth.ts'
import { catalogProvider, catalogProviderIds } from './catalog.ts'
import { assertServiceable, Config, resolveProfiles } from './config.ts'
import type { ResolvedPiAiProviderProfile } from './config.ts'
import { discoverModels } from './discovery.ts'
import type { StoredModelDiscoveryProfile } from './discovery.ts'
import { registerPiAiFlows } from './login.ts'
import { providerDefaultsOf } from './provider-data.ts'
import { PiAiProviderRegistry, routesInEffect } from './registry.ts'
import type { PiAiRowRoutes } from './registry.ts'
import type { PiAiRequestHeaderContext } from './types.ts'

export { PiAiAdapter } from './adapter.ts'
export type { PiAiAdapterOptions } from './adapter.ts'
export type { PiAiRequestHeaderContext } from './types.ts'
export { Config } from './config.ts'
export type {
  Options,
  PiAiCompatProfile,
  PiAiModality,
  PiAiModelOverride,
  PiAiModelProfile,
  PiAiProviderProfile,
  PiAiReasoningEfforts,
  PiAiThinkingFormat,
  ProviderRowConfig,
  ResolvedPiAiProviderProfile,
} from './config.ts'
export type { PiAiProviderRegistration, PiAiProviders } from './registry.ts'
export { supportedProtocols } from './provider.ts'

export const name = 'llm-pi-ai'
export const inject = ['llm']

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Prepare headers for one pi-ai inference call, excluding model discovery.
     * Listeners run synchronously and must call next(); they may edit only the
     * request-owned headers and must not retain them. Throws fail the call with
     * REQUEST_HEADERS before inference I/O. Harness attribution wins afterward.
     * Non-TypeError messages are user-visible and must exclude secrets. TypeError
     * details and non-Error values are replaced with safe guidance.
     * @mode waterfall
     * @param request - immutable routing metadata from the exact prepared call.
     * @param headers - fresh profile headers, shared only within this dispatch.
     * @param next - continue header preparation through the remaining listeners.
     * @returns headers passed to pi-ai after Harness attribution is applied.
     */
    'llm-pi-ai/request-headers'(request: PiAiRequestHeaderContext, headers: Headers, next: () => Headers): Headers
  }
}

const NS = 'llm-pi-ai'

/**
 * The registry captures these per route; a change here must re-register.
 * Sorted by provider so a settings document that merely reorders its keys is
 * not mistaken for a route change.
 */
function registrationFacts(profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile>): unknown {
  return [...profiles.entries()]
    // `displayName` rides along because the registry hands it to every selector
    // through `providerInfo()`: a rename that did not re-register would leave
    // the old label showing until some unrelated fact happened to change.
    .map(([provider, profile]) => ({
      provider,
      displayName: profile.displayName,
      retryPolicy: profile.retryPolicy,
    }))
    .sort((left, right) => left.provider.localeCompare(right.provider))
}

/**
 * The configurable-provider directory: every installed catalog route, plus
 * every route the current profiles declare. A hand-declared route has no
 * catalog entry, so without this union it would have no settings address and
 * configuration surfaces could neither show nor edit it. A route that a
 * provider row serves is addressed by that row, whose whole config section is
 * the profile; every other route by its entry of this plugin's dict, where a
 * configuration surface adds a catalog route. A catalog route also
 * carries its catalog endpoint and native authentication, which a settings
 * editor shows while the profile leaves the endpoint or the credential
 * reference unset.
 * @param profiles - the currently resolved provider profiles.
 * @param rows - entry id of the provider row in effect for each route that one serves.
 * @param settingsNs - entry id of this plugin's row.
 * @returns the directory entries in catalog order, declared routes last.
 */
function directoryEntries(
  profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile>,
  rows: ReadonlyMap<string, string>,
  settingsNs: string,
): LlmConfigurableProvider[] {
  const entries = new Map<string, LlmConfigurableProvider>()
  const declare = (provider: string, displayName: string, error?: string): void => {
    const installed = catalogProvider(provider)
    const row = rows.get(provider)
    entries.set(provider, {
      provider,
      displayName,
      ...row === undefined ? { settingsNs, settingsPath: ['providers', provider] } : { settingsNs: row, settingsPath: [] },
      // Membership of the installed catalog, not of the settings document:
      // narrowing a shipped provider's models stores a profile too, and that
      // route is still one pi-ai knows.
      declared: installed === undefined,
      ...installed === undefined ? {} : providerDefaultsOf(installed),
      ...error === undefined ? {} : { error },
    })
  }
  for (const provider of catalogProviderIds()) declare(provider, provider)
  for (const [provider, profile] of profiles) declare(provider, profile.displayName, profile.catalogError)
  return [...entries.values()]
}

/** Register one generic pi-ai adapter for the routes of its dict and of the provider rows. */
export function apply(ctx: Context, config: Config): void {
  // Resume the persisted rotation state (cooldowns, exclusions, fuse) from
  // disk so a restart does not immediately re-try a recently-cooled key.
  void loadKeyState()
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  const settingsNs = ctx.fiber.entry?.options.id ?? NS
  let lastRaw: ReturnType<Config['providers']['get']> | undefined
  let memoized: ReadonlyMap<string, ResolvedPiAiProviderProfile> | undefined
  /**
   * The resolved profiles of this row's own dict, memoized by the raw
   * snapshot's identity.
   *
   * Catalog diagnostics stay in the snapshot beside serviceable models, so
   * stored configuration remains visible after an installed catalog changes.
   * Scalar configuration errors still reject resolution.
   */
  const own = (): ReadonlyMap<string, ResolvedPiAiProviderProfile> => {
    const raw = config.providers.get()
    if (raw === lastRaw && memoized !== undefined) return memoized
    const next = resolveProfiles(structuredClone(raw) as import('./config.ts').Options['providers'], 'deferred')
    lastRaw = raw
    memoized = next
    return next
  }
  own()
  /** Routes of the provider rows, replaced as one value whenever a row registers, changes, moves, or is withdrawn. */
  let rows: PiAiRowRoutes = { before: new Map(), after: new Map() }
  let laid: { own: ReturnType<typeof own>; rows: PiAiRowRoutes; routes: ReturnType<typeof routesInEffect> } | undefined
  /**
   * The routes in effect over the dict and the provider rows, memoized by the
   * identities of both — which is also what makes the adapter's own snapshot
   * stable across operations that observe no change.
   */
  const routes = (): ReturnType<typeof routesInEffect> => {
    const dict = own()
    if (laid?.own !== dict || laid.rows !== rows) laid = { own: dict, rows, routes: routesInEffect(dict, rows) }
    return laid.routes
  }
  const profiles = (): ReadonlyMap<string, ResolvedPiAiProviderProfile> => routes().profiles
  ctx.on('internal/config', (fiber, next) => {
    const raw: unknown = next()
    if (fiber !== ctx.fiber) return raw
    const candidate = Config(raw as import('./config.ts').Options)
    assertServiceable(
      { providers: structuredClone(candidate.providers.get()) } as import('./config.ts').Options,
      { providers: structuredClone(config.providers.get()) } as import('./config.ts').Options,
    )
    return raw
  })

    const resolveApiKey = async (
      provider: string,
      profile: ResolvedPiAiProviderProfile,
    ): Promise<KeySelection> => {
    // A profile that names no credential at all defers to pi-ai's
    // provider-native discovery: only its fallback pool is rotated. Once it
    // names one, the primary reference joins the rotation and a miss must
    // fail loud — handing pi-ai `undefined` would let it pick up an
    // unrelated ambient key (OPENAI_API_KEY and friends), billing another
    // tenant for a request the deployment meant to authenticate differently.
    const refs = profile.apiKeyEnv === undefined
      ? [...(profile.fallbackApiKeys ?? [])]
      : rotationRefs(profile)
    if (refs.length === 0) return { hit: false }
    const credentials = ctx.get('credentials')
    const now = Date.now()
    // Auth-failed references are excluded for the whole session; a cooled one
    // is skipped until its window expires. Neither is re-tried this request.
    const state = keyStates.get(provider)
    const usable = (ref: string): boolean => {
      if (state?.excluded.get(ref) === true) return false
      const until = state?.cooled.get(ref)
      return until === undefined || until <= now
    }
    // Fair rotation: the next candidate is the least-recently-used usable
    // reference (never-used references rank above every used one), not a
    // round-robin pointer that a cooled reference would still advance.
    const lastUsed = (ref: string): number => state?.lastUsed.get(ref) ?? 0
    const order = refs.filter(usable).sort((a, b) => lastUsed(a) - lastUsed(b))
    // When every reference is cooled (or the endpoint fuse is tripped), a
    // fresh request cannot wait out a minute-scale window: the retry owner
    // already owns the backoff, and the settle path cooled the key after the
    // request it served. Fall back to the strict reference order so the
    // request still goes out under the shortest remaining cooldown.
    const tried = order.length > 0 ? order : refs.filter(ref => state?.excluded.get(ref) !== true)
    for (const ref of tried) {
      const resolved = credentials !== undefined
        ? (await credentials.resolve(ref))?.value
        // Without the seam the environment is the whole credential plane.
        : launchEnvironmentOf(ctx).get(ref)?.value
      if (resolved === undefined || resolved.length === 0) continue
      // A stored key picks up surrounding whitespace, which is trimmed. Any other defect fails here, where the
      // reference to fix can be named, instead of inside `fetch`.
      const checked = normalizeApiKey(resolved)
      if (!checked.ok) {
        // The key never enters the text. The Models page is named as its usual writer; a hand-edited `.env` or a shell
        // export can supply the same value.
        const defect: Record<ApiKeyRejection, string> = {
          empty: `is blank; set ${ref} to the raw key (the web Models page writes it) or export it in the launching environment`,
          illegalCharacters: 'contains characters no HTTP header can carry;'
            + ` set ${ref} to the raw key alone (the web Models page writes it)`,
        }
        throw new LlmError(`llm-pi-ai: the API key resolved from ${ref} ${defect[checked.reason]}`, INVALID_CREDENTIAL_CODE)
      }
      return { hit: true, ref, value: checked.value }
    }
    // A miss with at least one reference fails loud: no ambient fallback,
    // and the references are named so the fix is where to store them.
    const joined = refs.join(' or ')
    throw new LlmError(
      `llm-pi-ai: no credential for provider route "${provider}"; its profile resolves ${joined}, none of`
      + ` which is set — store one of them through the credentials service (the web Models page writes it) or`
      + ' export it, and remove apiKeyEnv and fallbackApiKeys only if this provider should authenticate from'
      + ' pi-ai\'s own environment discovery',
      'MISSING_CREDENTIAL',
    )
  }

  // One store and one ambient context for the whole plugin instance: both read
  // through `ctx` per call, so they stay correct across the collection rebuilds
  // a configuration change causes, and a sign-in survives one.
  const auth = { credentials: credentialStoreFrom(ctx), authContext: authContextFrom(ctx) }
  const adapter = new PiAiAdapter({
    profiles,
    resolveApiKey,
    auth,
    prepareHeaders: (request, headers) => ctx.waterfall('llm-pi-ai/request-headers', request, headers, () => headers),
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(
      attachments,
      hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath),
      ref,
    ),
    onReplayDegrade: ({ provider, model, reason }) => {
      ctx.logger.warn(
        `llm-pi-ai: unusable replay state on assistant history for route "${provider}/${model}";`
        + ` sending that message as provider-neutral content (${reason})`,
      )
    },
    onKeyRateLimited: (provider, ref, retryAfterMs) => {
      coolProviderKey(provider, ref, retryAfterMs)
    },
    onKeyAuthFailed: (provider, ref) => {
      excludeProviderKey(provider, ref)
    },
    onServerFailure: (provider) => {
      tripEndpointFuse(provider)
    },
    onKeySucceeded: (provider, ref) => {
      markKeyUsed(provider, ref)
    },
    onThinkingOmitted: ({ provider, model, count }) => {
      ctx.logger.debug(`llm-pi-ai: omitted stale thinking from ${count} assistant message(s) for route "${provider}/${model}"`)
    },
  })
  // Independent of the route set: signing in is what makes a route worth
  // adding, so the flows are offered before any profile names their provider.
  // Scoped to the authorization seam rather than injected outright, because a
  // composition without it (headless, ACP) simply has no surface to sign in
  // from, while everything else this plugin does still works.
  ctx.inject(['authorization'], (authorized) => { registerPiAiFlows(authorized, auth) })
  // The full installed catalog is configurable from the moment the plugin
  // mounts — dormant or not — so configuration surfaces can offer every
  // pi-ai provider before any route exists. Hand-declared routes join it as
  // profiles appear, and leave with them.
  let directory: DirectoryRegistrationHandle | undefined
  let directoryFacts: unknown
  const ensureDirectory = (): void => {
    const entries = directoryEntries(profiles(), routes().rows, settingsNs)
    if (deepEqualJson(entries, directoryFacts)) return
    // Atomic replace, never dispose-then-register: a route another adapter
    // family already declares (a profile keyed `deepseek-official`) would
    // otherwise leave this plugin's whole directory withdrawn and the Models
    // page empty. The candidate set is validated first, so a collision keeps
    // the previous entries serving and only costs a diagnostic.
    if (directory === undefined) {
      directory = ctx.llm.registerConfigurableProviders(entries)
    } else {
      directory.replace(entries)
    }
    directoryFacts = entries
  }
  ensureDirectory()
  /** Host-owned request inputs for discovery of one configured route. */
  const storedDiscoveryProfile = (
    provider: string | undefined,
  ): StoredModelDiscoveryProfile | undefined => {
    if (provider === undefined) return undefined
    const profile = profiles().get(provider)
    if (profile === undefined) return undefined
    return {
      headers: profile.headers,
      resolveApiKey: async () => (await resolveApiKey(provider, profile)).value,
    }
  }
  // Interrogating an endpoint is a configuration-time action over a draft, so
  // it is offered for the whole namespace rather than per route: the provider
  // a surface is adding does not exist yet. The draft is the whole request
  // except the stored credential and deployment-owned headers: the curated UI
  // accepts neither, so an already-configured route supplies both inside the
  // Host rather than widening the discovery request.
  ctx.llm.registerModelDiscovery(settingsNs, (request, signal) => discoverModels(
    { ...request, ...signal === undefined ? {} : { signal } },
    () => storedDiscoveryProfile(request.provider),
  ))
  // Route effects bind to this apply fiber via the stable `ctx` reference,
  // even when a provider row's registration causes the swap. A bare
  // mount (zero routes) is the dormant posture: nothing registers until a
  // settings section or a provider row supplies a profile, and routes drop
  // when both are empty.
  let registration: AdapterRegistrationHandle | undefined
  let registeredFacts: unknown
  const ensureRegistrationFacts = (): void => {
    const facts = registrationFacts(profiles())
    if (deepEqualJson(facts, registeredFacts)) return
    // The registry captures the route set and each route's retry policy at
    // registration, so a change to either must re-register. The swap is
    // atomic (same adapter instance, validated before anything moves): a
    // conflicting route leaves the previous routes serving requests, and
    // `registeredFacts` only advances once the registry actually holds the
    // new set — so returning to a working configuration always re-applies.
    const routes = [...profiles().keys()]
    if (registration === undefined) {
      // Dormant bare mount: nothing is registered until a section or a
      // provider row supplies a profile, and without either it stays that way.
      if (routes.length === 0) {
        registeredFacts = facts
        return
      }
      registration = ctx.llm.registerAdapter(routes, adapter)
    } else {
      registration.replace(routes)
    }
    registeredFacts = facts
  }
  ensureRegistrationFacts()
  /**
   * The credential references a provider route rotates over: the primary key
   * (its named `apiKeyEnv`, or the derived conventional reference the Models
   * page stores under when the profile leaves `apiKeyEnv` unset) first, then
   * the fallback pool. A profile naming no reference at all defers to
   * provider-native discovery and carries no rotation pool.
   */
  const rotationRefs = (profile: ResolvedPiAiProviderProfile): readonly CredentialRef[] => {
    return [profile.apiKeyEnv!, ...(profile.fallbackApiKeys ?? [])]
  }

  /**
   * The references a provider's key-state reader reports: the same set the
   * rotation engine walks. A profile naming no credential defers to
   * provider-native discovery and carries only its fallback pool; one that
   * names a reference rotates primary plus fallback.
   */
  const keyStateRefs = (profile: ResolvedPiAiProviderProfile): readonly CredentialRef[] =>
    profile.apiKeyEnv === undefined
      ? [...(profile.fallbackApiKeys ?? [])]
      : rotationRefs(profile)

  /** Live key-state readers, keyed by provider; kept in sync with the route set. */
  const keyStateDisposers = new Map<string, () => void>()
  const ensureKeyStateProviders = (): void => {
    for (const [provider, profile] of profiles()) {
      if (keyStateDisposers.has(provider)) continue
      const refs = keyStateRefs(profile)
      if (refs.length === 0) continue
      // The reader re-computes refs on every call so a profile whose fallback
      // pool changed after registration (a new key stored through the Models
      // page) is reported without a re-registration.
      const dispose = ctx.llm.registerKeyStateProvider(provider, () => {
        const current = profiles().get(provider)
        const freshRefs = current !== undefined ? keyStateRefs(current) : refs
        return keyStatesOf(provider, freshRefs)
      })
      keyStateDisposers.set(provider, dispose)
    }
    for (const [provider, dispose] of keyStateDisposers) {
      if (!profiles().has(provider)) {
        dispose()
        keyStateDisposers.delete(provider)
      }
    }
  }
  ensureKeyStateProviders()

  ctx.on('loader/volatile-update', () => {
    try { ensureRegistrationFacts(); ensureDirectory() }
    catch (error) {
      ctx.logger.error('llm-pi-ai: configuration conflicts with an existing provider route')
      ctx.logger.error(error)
    }
  })

  // Provides `ctx.piAiProviders` for as long as this row runs.
  new PiAiProviderRegistry(ctx, (next) => {
    const previous = rows
    rows = next
    try {
      ensureRegistrationFacts()
      ensureDirectory()
    } catch (error) {
      // The row whose change conflicts with another adapter's route fails alone; every other route keeps serving.
      rows = previous
      ensureRegistrationFacts()
      ensureDirectory()
      throw error
    }
  })
}
/** Default cooling window for one credential after it is rate-limited, before the provider's own hint. */
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000

/**
 * The fallback key rotation and cooling state of one provider route, kept
 * process-wide. Per reference: the epoch when it entered cooldown, how many
 * consecutive 429s have accumulated (exponential backoff), the epoch of its
 * last successful use (least-recently-used rotation), and whether an auth
 * failure (401/403) has permanently excluded it for this session.
 */
const keyStates = new Map<string, {
  cooled: Map<string, number>
  consecutive429: Map<string, number>
  lastUsed: Map<string, number>
  excluded: Map<string, boolean>
} | undefined>()

/**
 * The per-provider cooldown state persisted to disk. Written after every
 * mutation so a restart resumes the same rotation state; read at boot so a
 * recently-cooled key is not immediately re-tried.
 */
interface PersistedKeyState {
  version: 1
  /** provider route name → ref → epoch ms */
  cooled: Record<string, Record<string, number>>
  /** provider route name → ref → count */
  consecutive429: Record<string, Record<string, number>>
  /** provider route name → ref → epoch ms of last successful use */
  lastUsed: Record<string, Record<string, number>>
  /** provider route name → ref → true when permanently excluded */
  excluded: Record<string, Record<string, boolean>>
  /** provider route name → epoch ms when the endpoint fuse was tripped */
  endpointFuses: Record<string, number>
  updatedAt: number
}

/** The disk location of the persisted key-state file. */
function keyStatePath(): string {
  return joinPath(homedir(), '.dsh', 'llm-pi-ai-key-state.json')
}

/**
 * Load the persisted key state from disk into the process-wide maps. Called
 * once at plugin mount so a restart resumes the rotation state; a missing or
 * corrupt file is treated as empty state (first boot).
 */
async function loadKeyState(): Promise<void> {
  try {
    const raw = await readFile(keyStatePath(), 'utf8')
    const parsed = JSON.parse(raw) as PersistedKeyState
    if (parsed.version !== 1) return
    for (const [provider, refs] of Object.entries(parsed.cooled ?? {})) {
      let state = keyStates.get(provider)
      if (state === undefined) {
        state = { cooled: new Map(), consecutive429: new Map(), lastUsed: new Map(), excluded: new Map() }
        keyStates.set(provider, state)
      }
      for (const [ref, until] of Object.entries(refs)) {
        state.cooled.set(ref, until)
      }
    }
    for (const [provider, refs] of Object.entries(parsed.consecutive429 ?? {})) {
      let state = keyStates.get(provider)
      if (state === undefined) {
        state = { cooled: new Map(), consecutive429: new Map(), lastUsed: new Map(), excluded: new Map() }
        keyStates.set(provider, state)
      }
      for (const [ref, count] of Object.entries(refs)) {
        state.consecutive429.set(ref, count)
      }
    }
    for (const [provider, refs] of Object.entries(parsed.lastUsed ?? {})) {
      let state = keyStates.get(provider)
      if (state === undefined) {
        state = { cooled: new Map(), consecutive429: new Map(), lastUsed: new Map(), excluded: new Map() }
        keyStates.set(provider, state)
      }
      for (const [ref, epoch] of Object.entries(refs)) {
        state.lastUsed.set(ref, epoch)
      }
    }
    for (const [provider, refs] of Object.entries(parsed.excluded ?? {})) {
      let state = keyStates.get(provider)
      if (state === undefined) {
        state = { cooled: new Map(), consecutive429: new Map(), lastUsed: new Map(), excluded: new Map() }
        keyStates.set(provider, state)
      }
      for (const [ref, flag] of Object.entries(refs)) {
        if (flag) state.excluded.set(ref, true)
      }
    }
    for (const [provider, until] of Object.entries(parsed.endpointFuses ?? {})) {
      if (until > Date.now()) endpointFuses.set(provider, until)
    }
  } catch {
    // First boot or corrupt file: start with empty state.
  }
}

/**
 * Persist the current process-wide key state to disk. Called after every
 * mutation (cool, markUsed, exclude, tripFuse) so a restart resumes.
 * Fire-and-forget: a disk failure must not block the request path.
 */
function persistKeyState(): void {
  const snapshot: PersistedKeyState = {
    version: 1,
    cooled: {},
    consecutive429: {},
    lastUsed: {},
    excluded: {},
    endpointFuses: {},
    updatedAt: Date.now(),
  }
  for (const [provider, state] of keyStates) {
    if (state === undefined) continue
    if (state.cooled.size > 0) {
      snapshot.cooled[provider] = Object.fromEntries(state.cooled)
    }
    if (state.consecutive429.size > 0) {
      snapshot.consecutive429[provider] = Object.fromEntries(state.consecutive429)
    }
    if (state.lastUsed.size > 0) {
      snapshot.lastUsed[provider] = Object.fromEntries(state.lastUsed)
    }
    if (state.excluded.size > 0) {
      snapshot.excluded[provider] = Object.fromEntries(state.excluded)
    }
  }
  for (const [provider, until] of endpointFuses) {
    if (until > Date.now()) snapshot.endpointFuses[provider] = until
  }
  const dir = dirname(keyStatePath())
  void mkdir(dir, { recursive: true })
    .then(() => writeFile(keyStatePath(), JSON.stringify(snapshot, null, 2), 'utf8'))
    .catch(() => { /* disk failure is non-fatal */ })
}

/** Export the current in-memory state as a plain JSON object (for diagnostics). */
export function getKeyStateSnapshot(): PersistedKeyState {
  const snapshot: PersistedKeyState = {
    version: 1,
    cooled: {},
    consecutive429: {},
    lastUsed: {},
    excluded: {},
    endpointFuses: {},
    updatedAt: Date.now(),
  }
  for (const [provider, state] of keyStates) {
    if (state === undefined) continue
    if (state.cooled.size > 0) {
      snapshot.cooled[provider] = Object.fromEntries(
        [...state.cooled].filter(([, until]) => until > Date.now()),
      )
    }
    if (state.consecutive429.size > 0) {
      snapshot.consecutive429[provider] = Object.fromEntries(state.consecutive429)
    }
    if (state.lastUsed.size > 0) {
      snapshot.lastUsed[provider] = Object.fromEntries(state.lastUsed)
    }
    if (state.excluded.size > 0) {
      snapshot.excluded[provider] = Object.fromEntries(state.excluded)
    }
  }
  for (const [provider, until] of endpointFuses) {
    if (until > Date.now()) snapshot.endpointFuses[provider] = until
  }
  return snapshot
}

/** The disk location of the persisted key-state file (exported for tests). */
export function keyStateFilePath(): string {
  return keyStatePath()
}

/** Load the persisted key state; exported for tests. */
export async function loadPersistedKeyState(): Promise<void> {
  await loadKeyState()
}

/** Persist the current state; exported for tests. */
export function persistCurrentKeyState(): void {
  persistKeyState()
}

/** Per-provider endpoint fuse: after a 5xx the whole route cools this long. */
const endpointFuses = new Map<string, number>()

/** Per-request outcome of a key resolution: which reference carried the value. */
export interface KeySelection {
  /** True when a reference's stored value was found and used; false when the reference is absent. */
  hit: boolean
  /** The reference whose value the request carries; undefined only when every reference is absent. */
  ref?: string
  /** The resolved credential value; undefined when no reference stored a value. */
  value?: string
}

/**
 * Mark one credential reference of a route as rate-limited. The cooldown
 * window is the provider's retry hint (when carried) or the default, floored
 * at the default so a hint shorter than it cannot flap; each consecutive 429
 * doubles the window and adds jitter so a persistently limited key is not
 * re-tried in a tight loop. A successful hit resets the counter. The retry
 * owner (`dsh-llm-retry`) waits out the backoff; when it resumes, the cooled
 * reference is simply skipped. Exposed for tests of the cooldown bookkeeping.
 */
export function coolProviderKey(
  provider: string,
  ref: string,
  retryAfterMs?: number,
): void {
  let state = keyStates.get(provider)
  if (state === undefined) {
    state = { cooled: new Map(), consecutive429: new Map(), lastUsed: new Map(), excluded: new Map() }
    keyStates.set(provider, state)
  }
  const consecutive = state.consecutive429.get(ref) ?? 0
  const base = Math.max(retryAfterMs ?? 0, DEFAULT_RATE_LIMIT_COOLDOWN_MS)
  const window = base * 2 ** consecutive
  const jitter = Math.floor(Math.random() * 5_000)
  const until = Date.now() + window + jitter
  state.cooled.set(ref, until)
  state.consecutive429.set(ref, consecutive + 1)
  persistKeyState()
}

/**
 * Record a successful request with one reference: it leaves cooldown, its
 * consecutive-429 counter resets (the next rate limit starts from the base
 * window again), and its last-use epoch moves to now so the least-recently-
 * used rotation walks to a different key next.
 */
export function markKeyUsed(provider: string, ref: string): void {
  const state = keyStates.get(provider)
  if (state === undefined) return
  state.cooled.delete(ref)
  state.consecutive429.delete(ref)
  state.lastUsed.set(ref, Date.now())
  persistKeyState()
}

/**
 * Permanently exclude one credential reference for the current session after
 * an auth failure (401/403): rotation skips it for the life of the process,
 * unlike a rate-limit cooldown which expires. Exposed for tests.
 */
export function excludeProviderKey(provider: string, ref: string): void {
  let state = keyStates.get(provider)
  if (state === undefined) {
    state = { cooled: new Map(), consecutive429: new Map(), lastUsed: new Map(), excluded: new Map() }
    keyStates.set(provider, state)
  }
  state.excluded.set(ref, true)
  persistKeyState()
}

/**
 * Trip the per-provider endpoint fuse after a 5xx: for 30s the whole route's
 * requests wait out the fuse instead of rotating keys (a different key on the
 * same down endpoint cannot succeed). Exposed for tests.
 */
export function tripEndpointFuse(provider: string): void {
  endpointFuses.set(provider, Date.now() + 30_000)
  persistKeyState()
}

/** The cooldown of one reference, when it is still cooling; undefined otherwise. */
export function providerKeyCooldownUntil(provider: string, ref: string): number | undefined {
  const until = keyStates.get(provider)?.cooled.get(ref)
  return until !== undefined && until > Date.now() ? until : undefined
}

/** Whether one reference is permanently excluded for this session. */
export function providerKeyExcluded(provider: string, ref: string): boolean {
  return keyStates.get(provider)?.excluded.get(ref) === true
}

/**
 * The live rotation state of one provider's credential references, in the
 * profile's rotation order, for a configuration surface to render a per-key
 * 🟢/🟡/🔴 badge. A reference with no cooldown and no exclusion is active;
 * an excluded one is permanent for the session; a cooled one carries its
 * remaining window so the surface can count it down.
 */
export function keyStatesOf(provider: string, refs: readonly string[]): LlmKeyStateInfo[] {
  const now = Date.now()
  const state = keyStates.get(provider)
  const out: LlmKeyStateInfo[] = []
  for (const ref of refs) {
    if (state?.excluded.get(ref) === true) {
      out.push({ ref, status: 'excluded' })
      continue
    }
    const until = state?.cooled.get(ref)
    if (until !== undefined && until > now) {
      out.push({ ref, status: 'cooling', cooldownRemainingMs: until - now })
      continue
    }
    out.push({ ref, status: 'active' })
  }
  return out
}
