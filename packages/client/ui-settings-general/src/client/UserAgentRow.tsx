/**
 * General Settings row for the deployment-level provider User-Agent override:
 * a text field holding the persisted value, plus a restore control that clears
 * it back to the launch-time default. Blur or Enter commits; the Host applies
 * the value to `process.env.DSH_USER_AGENT` on the next volatile update.
 */
import { useState, type FocusEvent, type KeyboardEvent } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './UserAgentRow.module.css'

/** The persisted settings section this row edits. */
export interface UserAgentFormValue {
  /** Full `User-Agent` replacement for provider requests; empty keeps the launch-time value. */
  userAgentOverride?: string
}

/** Accepted override and its writer supplied by the settings owner. */
export interface UserAgentRowInjected {
  hooks: { userAgent: ObservableSnapshot<UserAgentFormValue> }
  setUserAgent(value: string): Promise<void>
}

/**
 * Render the user-agent override row.
 * @param props - persisted value, writer and localized copy.
 * @returns the General Settings row.
 */
export function UserAgentRow({ useUserAgent, setUserAgent, t }:
  PropsRuntime<'settings.general.item'> & PropsLocale<'settings'> & InjectFace<UserAgentRowInjected>) {
  const persisted = useUserAgent(form => form.userAgentOverride ?? '')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const write = (next: string): void => {
    setFailed(false)
    setBusy(true)
    void setUserAgent(next).catch(() => { setFailed(true) }).finally(() => { setBusy(false) })
  }
  const commit = (event: FocusEvent<HTMLInputElement>): void => {
    const next = event.target.value.trim()
    if (next !== persisted) write(next)
  }
  const keyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    // oxlint-disable-next-line typescript/no-deprecated -- Some IMEs report composition only through keyCode 229.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'Enter') event.currentTarget.blur()
  }
  return <div className={css.row}>
    <div className={css.text}>
      <div className={css.title}>{t('userAgent.title')}</div>
      <div className={css.description}>{t('userAgent.description')}</div>
      {failed && <div role="alert">{t('userAgent.error')}</div>}
    </div>
    <div className={css.controls}>
      <Input
        key={persisted}
        className={css.field as string}
        defaultValue={persisted}
        placeholder={t('userAgent.placeholder')}
        aria-label={t('userAgent.title')}
        spellCheck={false}
        autoComplete="off"
        maxLength={512}
        onBlur={commit}
        onKeyDown={keyDown}
      />
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => { if (persisted !== '') write('') }}>
        {t('userAgent.restore')}
      </Button>
    </div>
  </div>
}
