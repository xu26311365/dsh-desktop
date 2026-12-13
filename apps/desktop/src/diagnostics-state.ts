/** Log levels of the desktop log, ordered from quietest to loudest. */
export type DesktopLogLevel = 'error' | 'warn' | 'info' | 'debug'

/** The Desktop state one diagnostics export describes, assembled by the main process at export time. */
export interface DesktopDiagnosticsState {
  /** Application version shown in the export header. */
  version: string
  /** The platform the export was written on. */
  platform: string
  /** The selected profile name. */
  selected: string
  /** Every profile the launcher found. */
  profiles: unknown
  /** The launch phase, such as `running` or `failed`. */
  phase: string
  /** The user's Desktop preferences. */
  preferences: unknown
  /** Whether a tray icon is available in this session. */
  trayAvailable: boolean
  /** The address the main window shows. */
  browserUrl: string | null
}
