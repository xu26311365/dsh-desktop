/** Desktop-only diagnostics export; the main process writes the file and never uploads it. */
import { useCallback, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './DesktopServiceSettings.module.css'

/** Shell operations for the diagnostics group. */
export interface DesktopDiagnosticsSettingsInjected {
  readonly exportDiagnostics: () => Promise<string>
  readonly openDiagnosticsFolder: () => Promise<void>
}

/**
 * Render the diagnostics export row.
 * @param props - Shell operations and localized copy.
 * @returns The General settings group body.
 */
export function DesktopDiagnosticsSettings({ exportDiagnostics, openDiagnosticsFolder, t }:
  PropsRuntime<'settings.general.group'> & PropsLocale<'settings'> & InjectFace<DesktopDiagnosticsSettingsInjected>) {
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string>()
  const [failure, setFailure] = useState<string>()

  const run = useCallback((operation: () => Promise<void>): void => {
    setBusy(true)
    setStatus(undefined)
    setFailure(undefined)
    void operation()
      .catch(() => { setFailure(t('desktop.diagnostics.failed')) })
      .finally(() => { setBusy(false) })
  }, [t])

  const exportNow = useCallback((): void => {
    run(async () => {
      const file = await exportDiagnostics()
      setStatus(file)
    })
  }, [exportDiagnostics, run])
  const openFolder = useCallback((): void => {
    run(openDiagnosticsFolder)
  }, [openDiagnosticsFolder, run])

  return <>
    {failure !== undefined && <div role="alert" className={css.feedback}>{failure}</div>}
    {status !== undefined && <div role="status" className={css.feedback}>{t('desktop.diagnostics.exported')} <code>{status}</code></div>}
    <div className={css.row} role="group" aria-label={t('desktop.diagnostics.title')}>
      <div className={css.rowText}>
        <div className={css.title}>{t('desktop.diagnostics.title')}</div>
        <div className={css.description}>{t('desktop.diagnostics.description')}</div>
      </div>
      <div className={css.actions}>
        <Button variant="outline" size="sm" disabled={busy} onClick={openFolder}>
          {t('desktop.diagnostics.openFolder')}
        </Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={exportNow}>
          {t('desktop.diagnostics.export')}
        </Button>
      </div>
    </div>
  </>
}
