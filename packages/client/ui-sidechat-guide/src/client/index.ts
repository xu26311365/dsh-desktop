/**
 * Side-conversation start card: forks the conversation on screen at its current point through the `sidechat`
 * Remote and opens the child beside it. The card appears on the right-sidebar Start page only while the
 * optional sidechat plugin is mounted, and the guide keeps its native capsules otherwise.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidechat/remote'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-session/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { IconCompareSplitOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { SidechatGuideTab, SidechatGuideToast } from './view.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The side-conversation start card's copy. */
    'desktop-sidechat-guide': keyof typeof zh
  }
}

/** Registration identity of this side's tab type and of its body in the tab seat. */
const GUIDE_ID = '@deepseek-ai/dsh-client-ui-sidechat-guide'

/** Services this plugin reads; without the declaration Cordis refuses every `ctx.locale`-style access. */
export const inject = ['remote', 'slots', 'locale', 'sessions', 'sidebarRight', 'sidebarRightTabs']

/** Type discriminator of the launcher page the guide card opens. */
const GUIDE_KIND = 'sidechat-guide'

/** Position of the card among the guide's entries. */
const GUIDE_ORDER = 220

/** Resource prefix the sidechat plugin uses for a child conversation. */
const SIDECHAT_ADDRESS = 'dsh-resource://sidechat/session/'

/** Transient outcome rendered by the root overlay; `serial` restarts the Toast for a repeated notice. */
export interface GuideNotice {
  readonly serial: number
  readonly text: string
}

/* jscpd:ignore-start -- the numbering matches the Session Controller Client's fork, whose helpers are private
 * to it; the side conversation numbers its child like an ordinary fork. */
/** Increment a trailing fork number while preserving its half-width or full-width parentheses. */
function incrementedTitle(title: string): string {
  const ascii = /^(.*?)\((\d+)\)$/u.exec(title)
  if (ascii?.[1] !== undefined && ascii[2] !== undefined) {
    return `${ascii[1]}(${BigInt(ascii[2]) + 1n})`
  }
  const fullWidth = /^(.*?)（(\d+)）$/u.exec(title)
  if (fullWidth?.[1] !== undefined && fullWidth[2] !== undefined) {
    return `${fullWidth[1]}（${BigInt(fullWidth[2]) + 1n}）`
  }
  return `${title} (1)`
}

/** Increment the fork number until the candidate is not taken. */
function increasedForkTitle(title: string, taken: ReadonlySet<string>): string {
  let next = incrementedTitle(title)
  while (taken.has(next)) next = incrementedTitle(next)
  return next
}
/* jscpd:ignore-end */

/**
 * Forks through `sidechat.fork`, numbers the child's title, and opens it in place of the launcher tab.
 */
class SidechatGuideControl {
  /** Latest failure, retained until dismissed. */
  readonly notice = createSnapshotStore<GuideNotice | null>(null)
  private serial = 0
  private closed = false
  /** Launches already running, keyed by source Session and replaced tab. */
  private readonly inFlight = new Set<string>()
  /** Waits for the Host's announcement of a created child, released at disposal. */
  private readonly waiting = new Set<() => void>()

  /** @param ctx - Client Remote, Session and right-Sidebar services. */
  constructor(private readonly ctx: Context) {}

  /**
   * Fork the source and open the child in the right Sidebar, replacing the launcher tab.
   * @param sessionId - source conversation.
   * @param replaceTab - launcher tab to replace with the child's tab.
   * @returns whether the child was opened.
   */
  async launch(sessionId: SessionId, replaceTab?: TabId): Promise<boolean> {
    if (this.closed) return false
    const key = `${sessionId}:${replaceTab ?? ''}`
    if (this.inFlight.has(key)) return false
    this.inFlight.add(key)
    try {
      return await this.create(sessionId, replaceTab)
    } finally {
      this.inFlight.delete(key)
    }
  }

  /** Clear the displayed failure. */
  dismiss(): void {
    this.notice.set(null)
  }

  /** Stop publishing results; the owning scope is released with this call. */
  dispose(): void {
    this.closed = true
    for (const release of this.waiting) release()
    this.waiting.clear()
  }

  private async create(sessionId: SessionId, replaceTab?: TabId): Promise<boolean> {
    const sourceTitle = this.ctx.sessions.list.getSnapshot().byId[sessionId]?.title
    const result = await this.ctx.remote.sidechat.fork({ sessionId })
    if (this.closed) return false
    if (result.ok) {
      return await this.open(result.value.sessionId, sessionId, sourceTitle, replaceTab)
    }
    const { error } = result
    // A child whose Workspace attachment failed is published, so it still opens.
    if (error.code === 'session/workspace-attach-failed') {
      this.ctx.logger.error('Side conversation setup failed after creation', error)
      return await this.open(error.details.sessionId, sessionId, sourceTitle, replaceTab)
    }
    const unavailable = error.code === 'session/fork-unavailable'
    this.fail(unavailable
      ? this.t('description')
      : this.t('createFailed'))
    if (!unavailable) this.ctx.logger.error('Side conversation creation failed', error)
    return false
  }

  /** Number the child's title after the source's, then open it once the Client lists it. */
  private async open(
    childId: SessionId,
    mainSessionId: SessionId,
    sourceTitle: string | undefined,
    replaceTab?: TabId,
  ): Promise<boolean> {
    if (sourceTitle !== undefined) {
      const list = this.ctx.sessions.list.getSnapshot()
      const taken = new Set(list.ids.flatMap(id => list.byId[id]?.title ?? []))
      const renamed = await this.ctx.remote.session.rename({
        sessionId: childId,
        title: increasedForkTitle(sourceTitle, taken),
      })
      if (this.closed) return false
      if (!renamed.ok) this.ctx.logger.error('Side conversation setup failed after creation', renamed.error)
    }
    await this.listed(childId)
    if (this.closed) return false
    this.ctx.sidebarRight.openResourceIn(mainSessionId, `${SIDECHAT_ADDRESS}${encodeURIComponent(childId)}`, {
      kind: 'sidechat',
      ...replaceTab === undefined ? {} : { replaceTab },
    })
    return true
  }

  /** Wait until the Client lists the child, which the tab's `retain` requires. */
  private listed(childId: SessionId): Promise<void> {
    const { list } = this.ctx.sessions
    if (list.getSnapshot().byId[childId] !== undefined) return Promise.resolve()
    return new Promise((resolve) => {
      const release = (): void => { unsubscribe(); this.waiting.delete(release); resolve() }
      const unsubscribe = list.subscribe(() => { if (list.getSnapshot().byId[childId] !== undefined) release() })
      this.waiting.add(release)
    })
  }

  private fail(text: string): void {
    this.notice.set({ serial: ++this.serial, text })
  }

  private t(key: 'description' | 'createFailed'): string {
    return this.ctx.locale.bind(NS)(key)
  }
}

/** Mount the guide card, its launcher page, and the failure overlay. */
function mount(ctx: Context): () => void {
  const control = new SidechatGuideControl(ctx)
  const disposeNotice = ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: `${GUIDE_ID}.notice`,
    locale: NS,
    inject: () => ({ hooks: { notice: control.notice }, dismiss: () => { control.dismiss() } }),
  }, SidechatGuideToast))
  const disposeTab = ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: GUIDE_ID,
    locale: NS,
    inject: () => ({
      launch: (replaceTab?: TabId) => {
        const main = ctx.sidebarRight.mounted.getSnapshot()
        return main === undefined ? Promise.resolve(false) : control.launch(main, replaceTab)
      },
      loadingText: () => ctx.locale.bind(NS)('loading'),
    }),
  }, SidechatGuideTab))
  const disposeType = ctx.sidebarRightTabs.register({
    id: GUIDE_ID,
    kind: GUIDE_KIND,
    title: () => ctx.locale.bind(NS)('title'),
    guide: [{
      id: 'open',
      order: GUIDE_ORDER,
      title: () => ctx.locale.bind(NS)('title'),
      description: () => ctx.locale.bind(NS)('description'),
      icon: IconCompareSplitOutlineRegular,
    }],
  })
  return () => {
    disposeType()
    disposeTab()
    disposeNotice()
    control.dispose()
  }
}

/**
 * Expose the Start-page card while the optional sidechat plugin is mounted.
 * @param ctx - Desktop client context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'sidechat-guide: dictionaries')
  ctx.inject(['remote.sidechat'], (inner) => {
    inner.effect(() => mount(inner), 'sidechat-guide: start card')
  })
}
