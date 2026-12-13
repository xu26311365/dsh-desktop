/**
 * Desktop topbar restart menu, browser half: one `shell.overlay` entry carrying
 * the reload-page and restart-application actions the Electron shell exposes on
 * `window.dshDesktop.service`. Copy rides the standard locale seat; the entry
 * registers only in a desktop shell that answers these verbs.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { TopbarRestart, type DesktopLifecycleBridge } from './TopbarRestart.tsx'
import { RendererHealth } from './RendererHealth.tsx'
import { en, ja, es, fr, de, ru, pt, zh, type TopbarRestartKey } from './locales.ts'

export type { TopbarRestartKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The topbar restart menu's copy. */
    topbarRestart: TopbarRestartKey
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'topbarRestart'

/**
 * Read the Electron shell's lifecycle verbs from the page carrier.
 * @returns the verbs when this copy of the shell exposes all of them.
 */
function readLifecycleBridge(): DesktopLifecycleBridge | undefined {
  const bridge = (globalThis as typeof globalThis & {
    dshDesktop?: { readonly protocolVersion?: number; readonly service?: Partial<DesktopLifecycleBridge> }
  }).dshDesktop
  const service = bridge?.service
  if (bridge?.protocolVersion !== 1 || service === undefined) return undefined
  if (typeof service.reloadRenderer !== 'function' || typeof service.restartApplication !== 'function') return undefined
  return { reloadRenderer: service.reloadRenderer, restartApplication: service.restartApplication }
}

/** Required services: the slot registry and copy. */
export const inject = ['slots', 'locale']

/**
 * Client plugin body: register the dictionaries and, in a desktop shell, the
 * restart menu into the shell overlay.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-topbar-restart: dictionaries')
  const lifecycle = readLifecycleBridge()
  if (lifecycle === undefined) return
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'topbar.restart',
    locale: NS,
    inject: () => ({ lifecycle }),
  }, TopbarRestart))
  // The mount of this null entry is the readiness signal the Electron repair loop waits for.
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'renderer.health',
  }, RendererHealth))
}
