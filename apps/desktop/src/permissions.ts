/** OS permission policy for the desktop shell, kept independent of Electron for tests. */
import type {
  DesktopPermission,
  DesktopPermissionSnapshot,
  DesktopPermissionStatus,
} from '@deepseek-ai/dsh-client-ui-settings-general/types'

/** Electron calls the policy needs; a test supplies fakes. */
export interface PermissionNative {
  readonly platform: NodeJS.Platform
  /** @param kind - media permission the OS reports. @returns current grant state. */
  mediaStatus(kind: 'microphone' | 'screen'): DesktopPermissionStatus
  /** @returns whether this process is trusted for Accessibility. */
  accessibilityTrusted(): boolean
  /** @param kind - media permission to ask the OS for. @returns after the prompt settled. */
  askMedia(kind: 'microphone' | 'screen'): Promise<void>
  /** Opens the Accessibility prompt; the OS keeps the grant outside this process. */
  promptAccessibility(): void
  /** @param url - fixed settings URL from {@link permissionSettingsUrl}. @returns after the OS opened it. */
  openExternal(url: string): Promise<void>
}

/** Fixed system-settings panes; undefined where the OS has no such shortcut. */
export function permissionSettingsUrl(platform: NodeJS.Platform, permission: DesktopPermission): string | undefined {
  if (platform === 'darwin') {
    const pane = { microphone: 'Privacy_Microphone', screen: 'Privacy_ScreenCapture', accessibility: 'Privacy_Accessibility' }[permission]
    return `x-apple.systempreferences:com.apple.preference.security?${pane}`
  }
  if (platform === 'win32' && permission === 'microphone') return 'ms-settings:privacy-microphone'
  return undefined
}

/** @param value - untyped IPC argument. @returns the permission it names. */
export function desktopPermission(value: unknown): DesktopPermission {
  if (value !== 'microphone' && value !== 'screen' && value !== 'accessibility') throw new Error('Unsupported Desktop permission')
  return value
}

/** Read and request native permissions; at most one prompt per permission is in flight. */
export class DesktopPermissions {
  private readonly pending = new Map<DesktopPermission, Promise<DesktopPermissionSnapshot>>()

  /** @param native - platform calls, injected so policy stays testable. */
  constructor(private readonly native: PermissionNative) {}

  /**
   * @param value - permission name from IPC.
   * @returns current state without prompting.
   */
  query(value: unknown): DesktopPermissionSnapshot {
    const permission = desktopPermission(value)
    const status = this.statusOf(permission)
    return {
      permission,
      status,
      // macOS reports the microphone as undecided until its first prompt; screen and Accessibility prompt through a
      // first attempt or the privacy pane, so an ungranted state stays requestable until the OS restricts it.
      canRequest: this.native.platform === 'darwin'
        && (status === 'not-determined' || (permission !== 'microphone' && status === 'denied')),
      canOpenSettings: permissionSettingsUrl(this.native.platform, permission) !== undefined,
    }
  }

  /**
   * @param value - permission name from IPC.
   * @returns state after the OS prompt settled; a non-requestable permission returns its current state.
   */
  request(value: unknown): Promise<DesktopPermissionSnapshot> {
    const permission = desktopPermission(value)
    const pending = this.pending.get(permission)
    if (pending !== undefined) return pending
    const current = this.query(permission)
    if (!current.canRequest) return Promise.resolve(current)
    const request = (async () => {
      if (permission === 'accessibility') this.native.promptAccessibility()
      else await this.native.askMedia(permission)
      return this.query(permission)
    })().finally(() => { this.pending.delete(permission) })
    this.pending.set(permission, request)
    return request
  }

  /**
   * @param value - permission name from IPC.
   * @returns after the OS opened the matching settings pane.
   */
  async openSettings(value: unknown): Promise<void> {
    const permission = desktopPermission(value)
    const url = permissionSettingsUrl(this.native.platform, permission)
    if (url === undefined) throw new Error('This platform has no Desktop permission settings shortcut')
    await this.native.openExternal(url)
  }

  private statusOf(permission: DesktopPermission): DesktopPermissionStatus {
    if (this.native.platform !== 'darwin' && this.native.platform !== 'win32') return 'unknown'
    if (permission === 'accessibility') {
      return this.native.platform === 'darwin' ? (this.native.accessibilityTrusted() ? 'granted' : 'denied') : 'unknown'
    }
    return this.native.mediaStatus(permission)
  }
}
