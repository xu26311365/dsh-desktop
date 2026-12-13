/**
 * The desktop topbar restart control: one anchor button whose menu reloads the
 * application document or relaunches the application. Both verbs belong to the
 * Electron shell; a browser session never mounts this component.
 */
import { useCallback, useMemo, useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button, IconRefreshOutlineRegular, Menu, Tooltip, type MenuItem } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './TopbarRestart.module.css'

/** The shell verbs this control drives. */
export interface DesktopLifecycleBridge {
  /** @returns After the shell reloaded the application document. */
  reloadRenderer(): Promise<void>
  /** @returns After the shell requested its own relaunch. */
  restartApplication(): Promise<void>
}

/** Injected face of the restart entry. */
export interface TopbarRestartFace {
  readonly lifecycle: DesktopLifecycleBridge
}

/** Menu row identifiers; each names one shell verb. */
const RELOAD_PAGE = 'reload-page'
const RESTART_APPLICATION = 'restart-application'

/**
 * Render the restart control.
 * @param props.t - copy seat of the `topbarRestart` dictionary.
 * @param props.lifecycle - shell verbs read by the plugin body.
 * @returns the anchor button and its menu.
 */
export function TopbarRestart({
  t, lifecycle,
}: PropsRuntime<'shell.overlay'> & PropsLocale<'topbarRestart'> & InjectFace<TopbarRestartFace>) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<'reload' | 'restart' | undefined>(undefined)

  const run = useCallback(async (id: string): Promise<void> => {
    setFailure(undefined)
    setBusy(true)
    try {
      if (id === RELOAD_PAGE) await lifecycle.reloadRenderer()
      else if (id === RESTART_APPLICATION) await lifecycle.restartApplication()
    } catch {
      setFailure(id === RELOAD_PAGE ? 'reload' : 'restart')
    } finally {
      setBusy(false)
    }
  }, [lifecycle])

  const closeMenu = useCallback(() => { setOpen(false) }, [])
  const selectItem = useCallback((id: string) => { void run(id) }, [run])
  const toggleMenu = useCallback(() => { setOpen(value => !value) }, [])
  const items = useMemo<MenuItem[]>(() => [
    { id: RELOAD_PAGE, label: t('topbarRestart.reloadPage'), icon: <IconRefreshOutlineRegular />, disabled: busy },
    { id: RESTART_APPLICATION, label: t('topbarRestart.restartApplication'), icon: <IconRefreshOutlineRegular />, disabled: busy },
  ], [busy, t])

  const label = t('topbarRestart.label')
  return (
    <div className={css.seat}>
      <Tooltip label={label}>
        <Menu
          open={open}
          onClose={closeMenu}
          onSelect={selectItem}
          items={items}
          portal
          align="end"
          side="bottom"
          anchorRef={undefined}
          anchor={(
            <Button
              variant="toolbar"
              size="sm"
              aria-label={label}
              aria-haspopup="menu"
              aria-expanded={open}
              className={css.trigger}
              icon={<IconRefreshOutlineRegular />}
              onClick={toggleMenu}
            />
          )}
        />
      </Tooltip>
      {failure === undefined ? null : (
        <p className={css.failure} role="status">
          {failure === 'reload' ? t('topbarRestart.reloadError') : t('topbarRestart.restartError')}
        </p>
      )}
    </div>
  )
}
