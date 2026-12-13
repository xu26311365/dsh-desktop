/**
 * Profile-name validation shared by the desktop terminal launcher.
 *
 * Ported from DSH NEXT (`profiles.ts` `profileName`): the generated shims embed the name into
 * command files and one directory, so the same 1–64 character set and the Windows reserved names
 * apply here.
 */

/** Accept one filesystem-safe profile name, or reject it with the user-visible reason. */
export function assertDesktopProfileName(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u.test(value)
    || /^(?:node_modules|con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(value)) {
    throw new Error('Profile 名称需为 1–64 个英文字母、数字、下划线或连字符，且不能是系统保留名称。')
  }
  return value
}
