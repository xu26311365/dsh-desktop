/**
 * Generic pi-ai-backed implementation of the Harness LLM seam.
 *
 * Each resolution produces one **immutable** snapshot — the profiles plus a
 * `Models` collection holding the `Provider` each route built — and an
 * operation captures a whole snapshot before its first `await`. A
 * configuration change builds a *new* collection rather than mutating the one
 * in use, because `Models.streamSimple()` is lazy: it resolves the provider
 * when the stream is first consumed, which is after the credential await, so a
 * mutated collection would let a request that started under one configuration
 * finish under another — or fail with a provider that no longer exists. This is
 * what makes the seam's per-step call freeze (`llm.prepareCall()`) hold all the
 * way down: switching models mid-reply takes effect on the next step, never
 * inside the one in flight.
 *
 * A route naming a credential reference still resolves it through the harness
 * seam and passes it as the request's `apiKey` option, which pi-ai treats as
 * the highest-priority auth override — that is what keeps the fail-loud
 * reference semantics. Everything that override does not cover reaches pi-ai
 * through the collection's own auth: the credential store holds the records a
 * login wrote and a refresh rotates, and the auth context answers the ambient
 * questions a provider asks while resolving. Both are stable across snapshots,
 * so a configuration change rebuilds the collection without forgetting who is
 * signed in.
 *
 * @module dsh-llm-pi-ai/adapter
 */

import type {
  Api,
  AuthContext,
  CredentialStore,
  Model,
  Models,
  ModelThinkingLevel,
  MutableModels,
  SimpleStreamOptions,
  ThinkingLevel,
} from '@earendil-works/pi-ai'
import {
  attributionHeaders,
  contentHasImage,
  LlmAdapter,
  LlmError,
} from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions,
  ImageAttachmentAccess,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
  ReasoningEffortId as ReasoningEffortIdType,
  ResolvedRetryPolicy,
  StreamChunk,
  ToolSchema,
} from '@deepseek-ai/dsh-llm'
import type { AttachmentStore, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { idleWatchdog, timeoutOf } from '@deepseek-ai/dsh-timeout'
import type { ResolvedPiAiProviderProfile } from './config.ts'
import type { KeySelection } from './index.ts'
import { requestImageTarget, toPiContext } from './context.ts'
import { resolveImageRequestBudget } from './image-policy.ts'
import { conversationUpdates, createModels, getSupportedThinkingLevels } from './models.ts'
import { toStreamChunks } from './stream.ts'
import { bindThinkingToPrefix } from './prefix-binding.ts'
import type { PrefixDigests } from './prefix-binding.ts'
import type { PiAiRequestHeaderContext } from './types.ts'

/**
 * Initially active declaration added to an Anthropic request whose projected
 * tools are all deferred, because Anthropic rejects a tool list without one.
 */
const ANTHROPIC_TOOL_UPDATE_PLACEHOLDER: ToolSchema = {
  name: 'DeferredToolPlaceholder',
  description: 'Reserved placeholder that keeps deferred tool loading active; never call this tool.',
  parameters: { type: 'object', properties: {} },
}

/** One resolution's frozen view: the profiles and the collection built from them. */
interface PiAiSnapshot {
  /** The resolved profiles this collection was built from, used as its identity. */
  profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile>
  /** Providers for exactly those profiles; never mutated once published. */
  models: Models
}

/** Constructor options for {@link PiAiAdapter}: the two resolution hooks the plugin owns. */
export interface PiAiAdapterOptions {
  /** Current validated profiles by provider route; called once per operation. */
  profiles: () => ReadonlyMap<string, ResolvedPiAiProviderProfile>
  /**
   * Resolve the credential for one already-resolved profile; called once per
   * stream call and frozen for that call, and by `listModels`, which offers no
   * models while it throws `MISSING_CREDENTIAL`. `undefined` defers to the route's own
   * pi-ai auth, which for an installed catalog route is its provider-native
   * ambient discovery; the plugin allows that only for a profile naming no
   * credential at all, because a named reference that misses throws `LlmError`
   * `MISSING_CREDENTIAL` rather than falling back.
   */
  /**
   * Resolve the credential for one already-resolved profile; called once per
   * stream call and frozen for that call, and by `listModels`, which offers no
   * models while it throws `MISSING_CREDENTIAL`. `ref === undefined` defers to
   * the route's own pi-ai auth, which for an installed catalog route is its
   * provider-native ambient discovery; the plugin allows that only for a
   * profile naming no credential at all, because a named reference that misses
   * throws `LlmError` `MISSING_CREDENTIAL` rather than falling back.
   */
  resolveApiKey: (provider: string, profile: ResolvedPiAiProviderProfile) => Promise<KeySelection>
  /**
   * How every collection this adapter builds resolves auth the request-level
   * `apiKey` override does not cover. Required rather than optional: a
   * collection built without them gets pi-ai's in-memory default store, which
   * is empty at every boot and discarded on every configuration change, so a
   * route whose only method is a login would report itself unconfigured on
   * every request no matter how often the human signed in.
   */
  auth: PiAiAuthInjection
  /**
   * Synchronously prepare this call's headers before SDK dispatch. The input
   * contains a fresh copy of profile headers; attribution is enforced afterward.
   * Omission preserves profile headers. Throws fail the call with REQUEST_HEADERS
   * before inference I/O. Do not retain or mutate headers after returning.
   * Non-TypeError messages become public diagnostics and must exclude secrets;
   * TypeError details and non-Error values are replaced with safe guidance.
   * @param request - immutable routing metadata from the prepared call.
   * @param headers - request-owned headers initialized from the profile.
   * @returns headers to pass to pi-ai after applying Harness attribution.
   */
  prepareHeaders?: (request: PiAiRequestHeaderContext, headers: Headers) => Headers
  /**
   * Observe the credential reference a request was authenticated with when it
   * hit a rate limit. The plugin cools that reference for the provider's
   * retry hint (or the default) so the next request's rotation skips it; the
   * retry owner waits out the backoff.
   * @param provider - the route that hit the limit.
   * @param ref - the credential reference that carried the failed request.
   * @param retryAfterMs - the provider's own hint, when the failure carried one.
   */
  onKeyRateLimited?: (provider: string, ref: string, retryAfterMs?: number) => void
  /**
   * Observe the credential reference a request was authenticated with when
   * it failed on an auth error (401/403). The plugin excludes that reference
   * for the rest of the process so rotation never re-tries a dead credential.
   * @param provider - the route that was rejected.
   * @param ref - the credential reference that carried the rejected request.
   */
  onKeyAuthFailed?: (provider: string, ref: string) => void
  /**
   * Observe a server-side failure (5xx) on a route: the plugin trips the
   * endpoint fuse so the next request waits out the route's cooldown rather
   * than rotating keys against a down endpoint.
   * @param provider - the route whose server failed.
   */
  onServerFailure?: (provider: string) => void
  /**
   * Wait out a live per-route endpoint fuse before sending on the route. The
   * plugin parks the request for the remaining fuse window (an abort ends the
   * wait early) instead of throwing: a retry-owner delay longer than the
   * route's own backoff cap would make the executor give up before the fuse
   * runs off. Called on the request path only, never for model listing.
   * @param provider - the route about to be used.
   * @param signal - aborts the wait early when the owning request dies.
   */
  waitEndpointFuse?: (provider: string, signal?: AbortSignal) => Promise<void>
  /**
   * Observe a successful request on a credential reference: the plugin clears
   * that reference's cooldown and moves its last-use epoch so the fair
   * rotation walks to a different key next.
   * @param provider - the route the request succeeded on.
   * @param ref - the credential reference that carried the successful request.
   */
   onKeySucceeded?: (provider: string, ref: string) => void
  /**
   * Report whether a credential reference of a route is currently usable by
   * the rotation: neither permanently excluded (an auth failure this process)
   * nor inside its 429/quota cooldown window. The in-place walk of a cooled
   * turn uses it to tell a landing reference from the pool being drained: a
   * fully-cooled pool re-resolves onto a cooled reference by design (the
   * strict-order fallback), and walking onto it would only repeat the 429.
   * @param provider - the route the reference belongs to.
   * @param ref - the credential reference to check.
   * @returns whether the rotation may land on the reference today.
   */
  credentialUsable?: (provider: string, ref: string) => boolean
  /** Resolve the optional durable attachment service at request time. */
  resolveAttachments?: () => AttachmentStore | undefined
  /** Bridge one attachment reference into the current model-tool execution world. */
  resolveImageAccess?: (attachments: AttachmentStore, ref: ImageAttachmentRef) => ImageAttachmentAccess | undefined
  /**
   * Observe one assistant history message degrading to provider-neutral
   * conversion because its stored replay state is unusable by this build.
   */
  onReplayDegrade?: (detail: { provider: string; model: string; reason: string }) => void
  /**
   * Observe one request that sent replayed assistant messages without their
   * signed Anthropic thinking because the request prefix changed or was never
   * recorded. Stale messages stay omitted, so later requests of the
   * conversation report them again.
   */
  onThinkingOmitted?: (detail: { provider: string; model: string; count: number }) => void
}

/** The two auth injectables a pi-ai collection is built with. */
export interface PiAiAuthInjection {
  /** Durable storage for credentials pi-ai itself writes: logins, and the refreshes it runs under its own lock. */
  credentials: CredentialStore
  /** Ambient lookups a provider performs while resolving its own auth. */
  authContext: AuthContext
}

/** Copy profile stream knobs into pi-ai's common option vocabulary. */
function profileOptions(
  profile: ResolvedPiAiProviderProfile,
  reasoning: ModelThinkingLevel | undefined,
  apiKey: string | undefined,
): SimpleStreamOptions {
  const enabledReasoning: ThinkingLevel | undefined = reasoning === 'off' ? undefined : reasoning
  return {
    ...apiKey === undefined ? {} : { apiKey },
    ...enabledReasoning === undefined ? {} : { reasoning: enabledReasoning },
    ...profile.thinkingBudgets === undefined ? {} : { thinkingBudgets: profile.thinkingBudgets },
    ...profile.cacheRetention === undefined ? {} : { cacheRetention: profile.cacheRetention },
    ...profile.transport === undefined ? {} : { transport: profile.transport },
    ...profile.timeoutMs === undefined ? {} : { timeoutMs: profile.timeoutMs },
    ...profile.websocketConnectTimeoutMs === undefined ? {} : { websocketConnectTimeoutMs: profile.websocketConnectTimeoutMs },
    // The agent recovery layer owns visible attempts; one adapter call is one SDK attempt.
    maxRetries: 0,
  }
}

/**
 * The profile default this exact model can actually take, for DESCRIBING it.
 * A configured level the model does not support yields none rather than
 * throwing: `resolveModel` builds the model catalog, and a catalog that fails
 * takes its whole provider out of every picker — so one mis-set profile field
 * would hide every model on the route, including the ones that support the
 * level. The request path still refuses, which is where a bad configuration
 * belongs: describing what a model can do must not fail because a deployment
 * asked it for something it cannot.
 * @param model - the resolved model descriptor.
 * @param effort - the profile's configured level, if any.
 * @returns the level when this model supports it, otherwise undefined.
 */
function describableReasoningLevel(
  model: Model<Api>,
  effort: ReasoningEffortIdType | ModelThinkingLevel | undefined,
): ModelThinkingLevel | undefined {
  if (effort === undefined) return undefined
  return getSupportedThinkingLevels(model).some(level => level === effort)
    ? effort as ModelThinkingLevel
    : undefined
}

/** Validate an explicit Harness/profile effort without invoking pi-ai's clamp. */
function resolveReasoningLevel(
  model: Model<Api>,
  effort: ReasoningEffortIdType | ModelThinkingLevel | undefined,
): ModelThinkingLevel | undefined {
  if (effort === undefined) return undefined
  const supported = getSupportedThinkingLevels(model)
  if (supported.some(level => level === effort)) return effort as ModelThinkingLevel
  throw new LlmError(
    `pi-ai provider "${model.provider}" model "${model.id}" does not support reasoning effort "${effort}"`,
    'UNSUPPORTED_REASONING_EFFORT',
  )
}

/**
 * Selectable reasoning efforts for one model, or nothing at all.
 *
 * A model that carries no reasoning metadata — every hand-declared one, and
 * every catalog model pi-ai marks as non-reasoning — is reported by pi-ai as
 * supporting the single level `off`. Passing that through would offer a control
 * that cannot do what it says: `off` is translated to *omitting* the reasoning
 * option, which for such a model is byte-for-byte the same request as naming no
 * effort — so a provider whose own default is to think would keep thinking with
 * `off` selected. Omitting `reasoning` entirely is the seam's way of saying the
 * capability is unavailable, which leaves the surface offering only the
 * provider's default.
 * @param model - the resolved model descriptor.
 * @param defaultLevel - the profile's configured effort, already validated.
 * @returns the `reasoning` field, or an empty object when none can be offered.
 */
function reasoningInfo(
  model: Model<Api>,
  defaultLevel: ModelThinkingLevel | undefined,
): Pick<LlmResolvedModelInfo, 'reasoning'> | Record<string, never> {
  if (!model.reasoning) return {}
  const levels = getSupportedThinkingLevels(model)
  return {
    reasoning: {
      efforts: levels.map(level => ({
        id: brandString<ReasoningEffortIdType>(level),
        name: `${level.charAt(0).toUpperCase()}${level.slice(1)}`,
      })),
      ...defaultLevel === undefined ? {} : { defaultEffort: brandString<ReasoningEffortIdType>(defaultLevel) },
    },
  }
}

/** Native header TypeErrors can echo credentials; other plugin errors own their public message. */
function requestHeaderDiagnostic(error: unknown): string {
  if (error instanceof TypeError) {
    return 'TypeError during header preparation; check the contributing plugin\'s header names, values, and configuration'
  }
  return error instanceof Error
    ? error.message
    : 'the contributing plugin threw a non-Error value; throw an Error with a safe diagnostic'
}

/** Prepare request-owned headers without allowing contributors to replace attribution. */
function requestHeaders(
  configured: Readonly<Record<string, string>> | undefined,
  options: GenerateOptions<string>,
  baseURL: string,
  prepare: PiAiAdapterOptions['prepareHeaders'],
): Record<string, string> {
  try {
    const initial = new Headers()
    // Profile aliases overwrite case-insensitively; the Headers constructor appends them.
    for (const [name, value] of Object.entries(configured ?? {})) initial.set(name, value)
    const request: PiAiRequestHeaderContext = Object.freeze({
      provider: options.provider,
      model: options.model,
      baseURL,
      ...options.sessionId === undefined ? {} : { sessionId: options.sessionId },
      ...options.purpose === undefined ? {} : { purpose: options.purpose },
    })
    const headers = prepare === undefined ? initial : prepare(request, initial)
    for (const [name, value] of Object.entries(attributionHeaders())) headers.set(name, value)
    return Object.fromEntries(headers)
  } catch (error) {
    throw new LlmError(
      `pi-ai request header preparation failed for provider "${options.provider}": ${requestHeaderDiagnostic(error)}`,
      'REQUEST_HEADERS', { cause: error },
    )
  }
}

/**
 * pi-ai-backed multi-provider adapter. Each operation reads the current
 * profiles, so a configuration change reaches the next request without a
 * restart; model descriptors come from the collection those profiles built.
 */
export class PiAiAdapter extends LlmAdapter {
  private snapshot: PiAiSnapshot | undefined

  constructor(private readonly config: PiAiAdapterOptions) {
    super()
  }

  override imageRequestTarget(provider: string, model: string, image: ImageAttachmentRef) {
    const snapshot = this.current()
    const selected = this.modelOf(snapshot, provider, model)
    const profile = this.profileOf(snapshot, provider)
    return requestImageTarget(image, resolveImageRequestBudget(selected, profile))
  }

  /**
   * The snapshot for the current profiles. Resolution memoizes its result, so
   * an unchanged configuration is recognized by identity; a changed one gets a
   * brand-new collection, leaving any snapshot an operation already captured
   * untouched for as long as that operation holds it.
   */
  private current(): PiAiSnapshot {
    const profiles = this.config.profiles()
    if (this.snapshot?.profiles === profiles) return this.snapshot
    const models: MutableModels = createModels(this.config.auth)
    for (const profile of profiles.values()) {
      if (profile.piProvider !== undefined) models.setProvider(profile.piProvider)
    }
    this.snapshot = { profiles, models }
    return this.snapshot
  }

  /** The profile for one route within one snapshot, or the not-owned failure. */
  private profileOf(snapshot: PiAiSnapshot, provider: string): ResolvedPiAiProviderProfile {
    const profile = snapshot.profiles.get(provider)
    if (profile === undefined) {
      throw new LlmError(`pi-ai adapter does not own provider "${provider}"`, 'NO_ADAPTER')
    }
    return profile
  }

  /** The configured descriptor for one exact route/model pair within one snapshot. */
  private modelOf(snapshot: PiAiSnapshot, provider: string, model: string): Model<Api> {
    const profile = this.profileOf(snapshot, provider)
    const failure = profile.modelErrors.get(model)
      ?? (profile.piProvider === undefined ? profile.catalogError : undefined)
    if (failure !== undefined) throw new LlmError(failure, 'INVALID_CONFIG')
    const resolved = snapshot.models.getModel(provider, model)
    if (resolved === undefined) {
      throw new LlmError(`pi-ai provider "${provider}" has no configured model "${model}"`, 'UNKNOWN_MODEL')
    }
    return resolved
  }

  override providerInfo(provider: string): LlmProviderInfo {
    // The configured name, not the route key: `displayName` exists so a
    // deployment can label a route, and a label only the configuration surface
    // reads would leave every selector showing the raw key.
    return { id: provider, name: this.current().profiles.get(provider)?.displayName ?? provider }
  }

  override providerRetryPolicy(provider: string): ResolvedRetryPolicy | undefined {
    return this.current().profiles.get(provider)?.retryPolicy
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve().then(async () => {
      const snapshot = this.current()
      const profile = this.profileOf(snapshot, provider)
      try { await this.config.resolveApiKey(provider, profile) }
      catch (error) {
        // A route whose named key does not resolve cannot serve a request, so it offers no models until the key is stored.
        if (error instanceof LlmError && error.code === 'MISSING_CREDENTIAL') return []
        throw error
      }
      return snapshot.models.getModels(provider).map(model => ({
        provider,
        id: model.id,
        name: model.name,
        inputModalities: [...model.input],
      }))
    })
  }

  override resolveModel(
    provider: string,
    model: string,
    _signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    return Promise.resolve().then(() => {
      const snapshot = this.current()
      return this.modelInfo(snapshot, provider, model)
    })
  }

  private modelInfo(snapshot: PiAiSnapshot, provider: string, model: string): LlmResolvedModelInfo {
    const profile = this.profileOf(snapshot, provider)
    const resolvedModel = this.modelOf(snapshot, provider, model)
    const defaultLevel = describableReasoningLevel(resolvedModel, profile.reasoning)
    // Only a cap the deployment configured is a request default; the
    // catalog's `maxTokens` sizes the model and stops there.
    const configuredMaxTokens = profile.configuredMaxTokens.get(model)
    return {
      provider,
      id: model,
      name: resolvedModel.name,
      inputModalities: [...resolvedModel.input],
      context: { contextWindow: resolvedModel.contextWindow },
      ...configuredMaxTokens === undefined ? {} : { defaultMaxTokens: configuredMaxTokens },
      ...reasoningInfo(resolvedModel, defaultLevel),
      ...conversationUpdates(resolvedModel),
    }
  }

  override prepareCall(provider: string, model: string, _signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const snapshot = this.current()
    return Promise.resolve({
      model: this.modelInfo(snapshot, provider, model),
      stream: options => this.streamWithSnapshot(options, snapshot),
    })
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.streamWithSnapshot(options, this.current())
  }

  private async * streamWithSnapshot(
    options: GenerateOptions,
    snapshot: PiAiSnapshot,
  ): AsyncIterable<StreamChunk> {
    if (options.stop !== undefined) {
      throw new LlmError('llm-pi-ai does not support GenerateOptions.stop', 'UNSUPPORTED_OPTION')
    }
    // One capture per stream call, taken before any await: the profile, the
    // model descriptor, and the collection all come from the same immutable
    // snapshot, and the credential freezes with them. A configuration change
    // mid-request builds a separate snapshot, so this request finishes under
    // the one it started with and the next call picks up the new one.
    const profile = this.profileOf(snapshot, options.provider)
    const model = this.modelOf(snapshot, options.provider, options.model)
    const updates = conversationUpdates(model)
    // pi-ai collapses Anthropic tool updates without an initially active declaration.
    const tools = options.tools ?? []
    const needsPlaceholder = model.api === 'anthropic-messages' && updates.toolUpdate === 'in-history'
      && tools.every(tool => tool.deferLoading === true)
      && options.messages.some(message => message.role === 'developer'
        && message.content.some(block => block.type === 'tool-addition' || block.type === 'tool-removal'))
    const request = needsPlaceholder
      ? { ...options, tools: [ANTHROPIC_TOOL_UPDATE_PLACEHOLDER, ...tools] }
      : options
    const reasoning = resolveReasoningLevel(
      model,
      options.reasoningEffort ?? profile.reasoning,
    )
    // A live endpoint fuse parks the request until the route cools off: a
    // fresh key on the same down endpoint cannot help, and waiting in place
    // keeps the retry owner's short backoff the only delay it must survive.
    await this.config.waitEndpointFuse?.(options.provider, options.signal)
    // F2-B: a rejected key's turn walks the credential pool in place. AUTH is
    // outside the default retry policy, so without this hand-off a 401/403
    // can never reach a still-usable sibling reference.
    let selection = await this.config.resolveApiKey(options.provider, profile)
    let apiKey = selection.value

    const consumer = new AbortController()
    const upstream = options.signal === undefined
      ? consumer.signal
      : AbortSignal.any([options.signal, consumer.signal])
    const streamIdleTimeoutMs = profile.streamIdleTimeoutMs
    using watchdog = idleWatchdog(upstream, streamIdleTimeoutMs, 'LLM_STREAM_IDLE_TIMEOUT')

    try {
      for (;;) {
        const containsImage = options.messages.some(message => contentHasImage(message.content))
        if (containsImage && !model.input.includes('image')) {
          throw new LlmError(`pi-ai model "${model.id}" does not support image input`, 'UNSUPPORTED_CONTENT')
        }
        const attachments = containsImage ? this.config.resolveAttachments?.() : undefined
        if (containsImage && attachments === undefined) {
          throw new LlmError('pi-ai image input requires the durable attachment service', 'UNSUPPORTED_CONTENT')
        }
        const onReplayDegrade = (reason: string): void => {
          this.config.onReplayDegrade?.({ provider: options.provider, model: options.model, reason })
        }
        const prefixDigests: PrefixDigests = new Map()
        const converted = attachments === undefined
          ? toPiContext(request, undefined, onReplayDegrade, updates.systemPromptUpdate === 'in-history', prefixDigests)
          : await toPiContext({ ...request, signal: watchdog.signal }, {
            attachments,
            resolveImageAccess: ref => this.config.resolveImageAccess?.(attachments, ref),
            maxRequestImageBytes: profile.maxRequestImageBytes,
            maxRequestImages: profile.maxRequestImages,
            imageOffloadCountQuantum: profile.imageOffloadCountQuantum,
            requestImagePolicy: resolveImageRequestBudget(model, profile),
          }, onReplayDegrade, updates.systemPromptUpdate === 'in-history', prefixDigests)
        const manualThinking = model.reasoning && reasoning !== undefined && reasoning !== 'off'
          && (model as Model<'anthropic-messages'>).compat?.forceAdaptiveThinking !== true
        const { context, digest } = bindThinkingToPrefix(converted, model.api, prefixDigests, manualThinking, (count) => {
          this.config.onThinkingOmitted?.({ provider: options.provider, model: options.model, count })
        })
        const events = snapshot.models.streamSimple(model, context, {
          ...profileOptions(profile, reasoning, apiKey),
          ...options.temperature === undefined ? {} : { temperature: options.temperature },
          ...options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens },
          ...options.sessionId === undefined ? {} : { sessionId: String(options.sessionId) },
          signal: watchdog.signal,
          headers: requestHeaders(profile.headers, options, model.baseUrl, this.config.prepareHeaders),
        })
        const iterator = toStreamChunks(events, model.contextWindow, options.signal, model.id, digest, profile.keyStateTimezone)[Symbol.asyncIterator]()
        // The terminal pair (usage + finish) is held back until the settle
        // decision: a rejected key's terminal must not reach the consumer when
        // the turn is replayed under a sibling reference.
        let pendingUsage: StreamChunk | undefined
        let pendingFinish: StreamChunk | undefined
        let contentYielded = false
        let walkToNextKey = false
        let exhausted = false
        try {
          while (true) {
            const result = await watchdog.next(iterator)
            if (result.done) {
              exhausted = true
              break
            }
            const chunk = result.value
            if (chunk.type === 'usage') {
              pendingUsage = chunk
              continue
            }
            if (chunk.type === 'finish') {
              // The settle path for in-band terminal failures: pi-ai reports an
              // upstream rate limit as a terminal stream event, which the
              // translation turns into a RATE_LIMIT finish chunk. Cooling the
              // selected key here (synchronously, before the consumer's next
              // pull) lets the next request's rotation skip it.
               // A terminal QUOTA failure is treated as a key-level cooldown
               // too: the key has burned its allowance, so the rotation cools
               // it and skips it on the next request rather than pinning the
               // pool to an exhausted reference.
               if (chunk.reason.kind === 'error'
                 && selection.ref !== undefined
                 && (chunk.reason.failure.code === 'RATE_LIMIT'
                   || chunk.reason.failure.code === 'QUOTA')) {
                 this.config.onKeyRateLimited?.(options.provider, selection.ref, chunk.reason.failure.providerRetryAfterMs)
                  // A cooled key's turn walks the pool in place, like a
                  // rejected key's: with no content out to the consumer yet,
                  // the re-resolve skips the just-cooled reference and lands
                  // on the next usable one, so the turn continues under a
                  // sibling instead of the retry owner waiting out (or giving
                  // up on) the provider's recovery hint. A landing must be a
                  // reference usable right now: a fully-cooled pool
                  // re-resolves onto a cooled reference by design (the
                  // strict-order fallback), and re-tripping it would only
                  // stack another 429. When nothing usable remains, the
                  // faithful 429/QUOTA finish chunk is kept below for the
                  // retry owner.
                  if (!contentYielded && options.signal?.aborted !== true) {
                    try {
                      const next = await this.config.resolveApiKey(options.provider, profile)
                      if (next.ref !== selection.ref
                        && (next.ref === undefined || this.config.credentialUsable === undefined
                          || this.config.credentialUsable(options.provider, next.ref))) {
                        selection = next
                        apiKey = next.value
                        walkToNextKey = true
                      }
                    } catch {
                      // No usable sibling: keep the cooled key's own terminal.
                    }
                  }
               }
              if (chunk.reason.kind === 'error'
                && selection.ref !== undefined
                && (chunk.reason.failure.code === 'AUTH'
                  || chunk.reason.failure.code === 'INVALID_CREDENTIAL')) {
                // A rejected key is excluded for the rest of the process. When
                // no content has reached the consumer, the turn is replayed in
                // place under the next usable reference instead of surfacing
                // the 401: AUTH is outside the default retry policy, so without
                // this hand-off a rejected key can never reach a sibling.
                this.config.onKeyAuthFailed?.(options.provider, selection.ref)
                if (!contentYielded && options.signal?.aborted !== true) {
                  try {
                    // The rejected key's turn walks the pool in place. When the
                    // pool has no landing reference, the re-resolve throws and
                    // the original 401 finish chunk — the faithful upstream
                    // diagnosis — is surfaced below instead of the rotation's
                    // empty-pool error.
                    // M2: the landing must be a reference usable right now,
                    // like the 429 path: a fully-cooled pool re-resolves onto
                    // a cooled reference by design (the strict-order fallback),
                    // and re-tripping it would only stack another 401/429 on
                    // top of the original auth failure.
                    const next = await this.config.resolveApiKey(options.provider, profile)
                    if (next.ref !== selection.ref
                      && (next.ref === undefined || this.config.credentialUsable === undefined
                        || this.config.credentialUsable(options.provider, next.ref))) {
                      selection = next
                      apiKey = next.value
                      walkToNextKey = true
                    }
                  } catch {
                    // No usable sibling: keep the rejected key's own terminal.
                  }
                }
              }
              if (chunk.reason.kind === 'error'
                && (chunk.reason.failure.code === 'SERVER'
                  || chunk.reason.failure.code === 'TIMEOUT'
                  || chunk.reason.failure.code === 'TRANSPORT')) {
                this.config.onServerFailure?.(options.provider)
              }
              if (chunk.reason.kind === 'stop') {
                if (selection.ref !== undefined) {
                  this.config.onKeySucceeded?.(options.provider, selection.ref)
                }
              }
              pendingFinish = chunk
              continue
            }
            contentYielded = true
            yield chunk
          }
        } finally {
          if (!exhausted && !walkToNextKey) {
            consumer.abort('pi-ai stream consumer stopped')
            // A demand the deadline abandoned can stay pending forever, and this
            // generator queues its return behind it; the abort above owns SDK termination.
            /* v8 ignore next -- the detached drain only rejects while unwinding an abandoned stream. */
            void iterator.return(undefined).catch(() => {})
          }
        }
        if (walkToNextKey) continue
        if (pendingUsage !== undefined) yield pendingUsage
        if (pendingFinish !== undefined) yield pendingFinish
        return
      }
    } catch (error: unknown) {
      if (timeoutOf(watchdog.signal, 'LLM_STREAM_IDLE_TIMEOUT') !== undefined) {
        throw new LlmError(`pi-ai stream idle timeout after ${streamIdleTimeoutMs}ms`, 'TIMEOUT', { cause: error })
      }
      if (options.signal?.aborted) {
        throw new LlmError('pi-ai request aborted by caller', 'ABORTED', { cause: error })
      }
      // pi-ai delivers an upstream rate limit in-band as a terminal stream
      // error event, which the stream translation maps to a RATE_LIMIT
      // finish chunk rather than a thrown LlmError; the settle path above
      // observes that chunk and cools the selected reference. The thrown
      // path covers adapter-level rejections that escape pi-ai. QUOTA
      // (an exhausted allowance, not a first-party ACCOUNT_QUOTA balance)
      // takes the same cooling path so rotation moves past the key.
      if (selection.ref !== undefined && error instanceof LlmError
        && (error.code === 'RATE_LIMIT' || error.code === 'QUOTA')) {
        this.config.onKeyRateLimited?.(options.provider, selection.ref, error.failure.providerRetryAfterMs)
      }
      if (selection.ref !== undefined && error instanceof LlmError
        && (error.code === 'AUTH' || error.code === 'INVALID_CREDENTIAL')) {
        this.config.onKeyAuthFailed?.(options.provider, selection.ref)
      }
      if (error instanceof LlmError && error.code === 'SERVER') {
        this.config.onServerFailure?.(options.provider)
      }
      throw error
    } finally {
      consumer.abort('pi-ai stream consumer stopped')
    }
  }
}
