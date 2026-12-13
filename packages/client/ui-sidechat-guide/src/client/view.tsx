/**
 * Presentation for the side-conversation start card: the launcher page that forks on mount and the root
 * overlay reporting a failed fork. Both receive their data through the inject face, never through ctx.
 */
import type { ReactNode } from 'react'
import { useEffect, useRef } from 'react'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GuideNotice } from './index.ts'

/** Props the launcher page injects. */
export interface LauncherInjected {
  /** Fork the conversation on screen and open the child in place of the launcher page. */
  readonly launch: (replaceTab?: TabId) => Promise<boolean>
  /** Text shown while the fork runs. */
  readonly loadingText: () => string
}

/** Props the failure overlay injects. */
export interface NoticeInjected {
  /** Latest failure, cleared by a dismissal. */
  readonly hooks: { readonly notice: ReturnType<typeof createSnapshotStore<GuideNotice | null>> }
  /** Clear the displayed failure. */
  readonly dismiss: () => void
}

/**
 * The launcher page: forks on mount and hands its place to the side conversation tab.
 * @param props - page props plus the launch callbacks.
 * @returns a status line until the child's tab replaces this one.
 */
export function SidechatGuideTab({
  useTabInfo, launch, loadingText,
}: PropsRuntime<'sidebar.right.pane.tab'> & InjectFace<LauncherInjected>): ReactNode {
  const { tab } = useTabInfo()
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    void launch(tab.id)
  }, [launch, tab.id])
  return <p role="status">{loadingText()}</p>
}

/**
 * Root overlay Toast reporting a failed fork.
 * @param props - the latest notice and the dismiss callback.
 * @returns the notice while one is displayed.
 */
export function SidechatGuideToast({
  useNotice, dismiss,
}: PropsRuntime<'shell.overlay'> & InjectFace<NoticeInjected>): ReactNode {
  const notice = useNotice(value => value)
  useEffect(() => {
    if (notice === null) return undefined
    const timer = setTimeout(() => { dismiss() }, 4000)
    return () => { clearTimeout(timer) }
  }, [dismiss, notice])
  if (notice === null) return null
  return <div role="alert" data-sidechat-guide-notice>{notice.text}</div>
}
