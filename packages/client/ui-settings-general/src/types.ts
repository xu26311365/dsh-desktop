/** Type-only Electron update declarations shared by the settings UI and Desktop compatibility checks. */

/** Classified failure copy selected by the Web locale without exposing raw updater diagnostics. */
export type DesktopUpdateFailureKind =
  | 'configuration'
  | 'check'
  | 'check-network'
  | 'download'
  | 'download-network'
  | 'download-space'
  | 'download-permission'
  | 'download-busy'
  | 'install'
  | 'install-network'
  | 'stop-failed'
  | 'tasks-changed'
  | 'tasks-unavailable'
  | 'fullscreen-timeout'

/** Public semantic preload fields consumed by the settings row. */
export interface DesktopUpdatePresentation {
  readonly phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'installing' | 'ready' | 'error'
  readonly version?: string
  readonly percent?: number
  readonly failure?: DesktopUpdateFailureKind
  readonly configurationError?: DesktopChannelState['error']
}

/** Shell-owned restart operations; both destroy the Host generation the page is connected to. */
export interface DesktopServiceBridge {
  /** @returns After the shell reloaded the application document. */
  reloadRenderer(): Promise<void>
  /** @returns After the shell relaunched the Host and reopened the application URL. */
  restart(): Promise<void>
  /** @returns After the shell requested its own relaunch. */
  restartApplication(): Promise<void>
}

/** Shell-owned diagnostics export; the written file stays on this machine. */
export interface DesktopDiagnosticsBridge {
  /** @returns The absolute path of the export, revealed in the file manager. */
  export(): Promise<string>
  /** @returns After the shell opened the folder that holds the diagnostics history. */
  openFolder(): Promise<void>
}


/** Native permission kinds the desktop shell reports; a browser page has none. */
export type DesktopPermission = 'microphone' | 'screen' | 'accessibility'

/** OS grant state; `unknown` never implies a grant. */
export type DesktopPermissionStatus = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown'

/** One permission's state and which remedies the OS offers. */
export interface DesktopPermissionSnapshot {
  readonly permission: DesktopPermission
  readonly status: DesktopPermissionStatus
  /** The OS can still ask, or prompt through a first attempt. */
  readonly canRequest: boolean
  readonly canOpenSettings: boolean
}

/** Shell-owned permission control; every verb needs a user gesture. */
export interface DesktopPermissionsBridge {
  /** @returns the current OS state without prompting. */
  query(permission: DesktopPermission): Promise<DesktopPermissionSnapshot>
  /** @returns the state after the shell asked the OS to grant it. */
  request(permission: DesktopPermission): Promise<DesktopPermissionSnapshot>
  /** @returns after the shell opened the matching system settings pane. */
  openSettings(permission: DesktopPermission): Promise<void>
}

/** Optional carrier API; it cannot select artifacts or authorize installation. */
export interface DesktopUpdateBridge {
  readonly channels?: DesktopChannelBridge
  status(): Promise<DesktopUpdatePresentation>
  open(): Promise<void>
  subscribe(listener: (state: DesktopUpdatePresentation) => void): () => void
}

/** Shared carrier status for the account row and collapsed sidebar badge. */
export interface DesktopUpdateView {
  readonly presentation?: DesktopUpdatePresentation
  readonly failed: boolean
  readonly opening: boolean
}

/** Shell-owned channel choices exposed through the isolated preload. */
export type DesktopUpdateChannel = 'nightly' | 'stable' | 'develop'

/** Current runtime selection and application status; failure never implies a successful switch. */
export interface DesktopChannelState {
  readonly channel: DesktopUpdateChannel | null
  readonly unlocked: boolean
  readonly changing: boolean
  readonly error?: 'read' | 'format' | 'channel' | 'cleanup'
}

/** Outcome of one UI action; failures are not global updater state. */
export type DesktopChannelChangeResult =
  | { readonly kind: 'applied' | 'unchanged'; readonly state: DesktopChannelState }
  | { readonly kind: 'failed'; readonly state: DesktopChannelState; readonly reason: 'save' | 'format' | 'permission' | 'apply' | 'uncertain' }

/** UI choices persist in the shell configuration, independently of Host settings. */
export interface DesktopChannelBridge {
  /** @returns Current shell selection and application status, without reading disk again. */
  get(): Promise<DesktopChannelState>
  /**
   * @param channel - Explicit user choice to persist and apply.
   * @returns The resulting selection or failure; it does not authorize installation.
   */
  set(channel: DesktopUpdateChannel): Promise<DesktopChannelChangeResult>
  /** @returns The result of explicitly confirming nightly eligibility and selecting nightly. */
  unlockNightly(): Promise<DesktopChannelChangeResult>
  /**
   * @param listener - Receives changes made from any Desktop window.
   * @returns Removes this window's subscription.
   */
  subscribe(listener: (state: DesktopChannelState) => void): () => void
}
