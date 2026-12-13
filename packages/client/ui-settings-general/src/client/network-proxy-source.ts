/** One shell-owned proxy configuration observed by the General settings row. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { DesktopNetworkProxyBridge, DesktopNetworkProxySaveResult, DesktopNetworkProxyState } from '../types.ts'

/** Stored configuration, a read failure, and the last save outcome. */
export interface DesktopNetworkProxySnapshot {
  state?: DesktopNetworkProxyState
  failed: boolean
  pending: boolean
  notice?: { sequence: number; outcome: 'saved' | 'format' | 'save' }
}

/** Client observation; the file, its validation, and its environment precedence stay in Electron. */
export class DesktopNetworkProxySource {
  /** Stable observation shared by the mounted General row. */
  readonly store = createSnapshotStore<DesktopNetworkProxySnapshot>({ failed: false, pending: false })
  private live = true
  private sequence = 0

  /** @param bridge - Isolated shell API, present only in Desktop. */
  constructor(private readonly bridge: DesktopNetworkProxyBridge) {
    void bridge.get().then((state) => {
      if (this.live) this.store.set({ ...this.store.getSnapshot(), state, failed: false })
    }, () => {
      if (this.live) this.store.set({ ...this.store.getSnapshot(), failed: true })
    })
  }

  /**
   * Validate and persist the two fields, reporting the shell's verdict.
   * @param value - the two fields as typed.
   * @returns After the shell answers.
   */
  async save(value: DesktopNetworkProxyState): Promise<void> {
    if (!this.live || this.store.getSnapshot().pending) return
    this.store.set({ ...this.store.getSnapshot(), pending: true })
    let result: DesktopNetworkProxySaveResult | undefined
    try {
      result = await this.bridge.set(value)
    } catch (error) {
      // An IPC failure leaves the stored configuration unknown; the row reports the generic save failure.
      void error
    }
    if (!this.live) return
    const outcome = result?.kind === 'saved' ? 'saved' as const : result?.kind === 'failed' ? result.reason : 'save' as const
    this.store.set({
      ...this.store.getSnapshot(),
      pending: false,
      ...(result === undefined ? {} : { state: result.state }),
      notice: { sequence: ++this.sequence, outcome },
    })
  }

  /** Ignore late IPC responses after the settings page closes. */
  dispose(): void { this.live = false }
}
