/** Welcome acknowledgement and provider user-agent override stored in the plugin configuration. */
import type {} from '@deepseek-ai/dsh-settings'
// Type-only: the Loader's `loader/volatile-update` event, re-emitted after a volatile config commit.
import type {} from '@deepseek-ai/cordis-plugin-loader'

import type { Volatile, Context } from '@deepseek-ai/cordis'

import z from '@deepseek-ai/schemastery'

/** Runtime preferences projected to the browser. */
export interface Config {
  /** Last acknowledged welcome notice version. */
  welcomeNoticeVersion: Volatile<string | undefined>
  /** Deployment-level `User-Agent` override applied to the process environment; empty restores the launch-time value. */
  userAgentOverride: Volatile<string>
}

/** Live welcome preference. */
export const Config = z.object({
  welcomeNoticeVersion: z.string().volatile(),
  userAgentOverride: z.string().default('').volatile(),
})

/** The `DSH_USER_AGENT` value carried when this host module loaded; the clear path restores it. */
const LAUNCH_USER_AGENT = process.env.DSH_USER_AGENT

// Mirrors @deepseek-ai/dsh-llm's attribution gate: only RFC 9110 field values reach the environment,
// so a provider request can never throw on it.
const FIELD_VALUE = /^[\x21-\x7e]+(\s[\x21-\x7e]+)*$/

/**
 * Project the persisted override onto the process environment.
 * @param override - the volatile configuration field.
 * The attribution layer reads `DSH_USER_AGENT` on every request, so a write here takes effect on the
 * very next provider call without a restart; an invalid candidate leaves the environment untouched.
 */
function installUserAgentOverride(override: Volatile<string>): void {
  const value = override.get().trim()
  if (value === '') {
    if (LAUNCH_USER_AGENT === undefined) delete process.env.DSH_USER_AGENT
    else process.env.DSH_USER_AGENT = LAUNCH_USER_AGENT
    return
  }
  if (FIELD_VALUE.test(value)) process.env.DSH_USER_AGENT = value
}

/** The browser consumes the configuration form projection.
 * @param ctx Plugin context used for optional settings presentation.
 * @param config The entry's configuration, whose volatile fields are re-read on live updates.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  installUserAgentOverride(config.userAgentOverride)
  ctx.on('loader/volatile-update', () => { installUserAgentOverride(config.userAgentOverride) })
}
