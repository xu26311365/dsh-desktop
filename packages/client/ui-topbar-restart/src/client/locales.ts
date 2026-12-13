/**
 * Copy for the desktop topbar restart menu, one dictionary per shipped locale.
 * Each non-Chinese dictionary is exhaustive over the Chinese one's keys so a
 * missing translation fails the build rather than falling back silently.
 */
export const zh = {
  'topbarRestart.label': '重启',
  'topbarRestart.reloadPage': '刷新页面',
  'topbarRestart.restartApplication': '重启应用',
  'topbarRestart.reloadError': '刷新页面失败',
  'topbarRestart.restartError': '重启应用失败',
}

/** Keys of one topbar-restart dictionary. */
export type TopbarRestartKey = keyof typeof zh

export const en = {
  'topbarRestart.label': 'Restart',
  'topbarRestart.reloadPage': 'Reload page',
  'topbarRestart.restartApplication': 'Restart application',
  'topbarRestart.reloadError': 'Could not reload the page',
  'topbarRestart.restartError': 'Could not restart the application',
} satisfies Record<TopbarRestartKey, string>

export const ja = {
  'topbarRestart.label': '再起動',
  'topbarRestart.reloadPage': 'ページを再読み込み',
  'topbarRestart.restartApplication': 'アプリを再起動',
  'topbarRestart.reloadError': 'ページを再読み込みできませんでした',
  'topbarRestart.restartError': 'アプリを再起動できませんでした',
} satisfies Record<TopbarRestartKey, string>

export const es = {
  'topbarRestart.label': 'Reiniciar',
  'topbarRestart.reloadPage': 'Recargar página',
  'topbarRestart.restartApplication': 'Reiniciar aplicación',
  'topbarRestart.reloadError': 'No se pudo recargar la página',
  'topbarRestart.restartError': 'No se pudo reiniciar la aplicación',
} satisfies Record<TopbarRestartKey, string>

export const fr = {
  'topbarRestart.label': 'Redémarrer',
  'topbarRestart.reloadPage': 'Recharger la page',
  'topbarRestart.restartApplication': "Redémarrer l'application",
  'topbarRestart.reloadError': 'Impossible de recharger la page',
  'topbarRestart.restartError': "Impossible de redémarrer l'application",
} satisfies Record<TopbarRestartKey, string>

export const de = {
  'topbarRestart.label': 'Neu starten',
  'topbarRestart.reloadPage': 'Seite neu laden',
  'topbarRestart.restartApplication': 'Anwendung neu starten',
  'topbarRestart.reloadError': 'Die Seite konnte nicht neu geladen werden',
  'topbarRestart.restartError': 'Die Anwendung konnte nicht neu gestartet werden',
} satisfies Record<TopbarRestartKey, string>

export const ru = {
  'topbarRestart.label': 'Перезапуск',
  'topbarRestart.reloadPage': 'Перезагрузить страницу',
  'topbarRestart.restartApplication': 'Перезапустить приложение',
  'topbarRestart.reloadError': 'Не удалось перезагрузить страницу',
  'topbarRestart.restartError': 'Не удалось перезапустить приложение',
} satisfies Record<TopbarRestartKey, string>

export const pt = {
  'topbarRestart.label': 'Reiniciar',
  'topbarRestart.reloadPage': 'Recarregar página',
  'topbarRestart.restartApplication': 'Reiniciar aplicativo',
  'topbarRestart.reloadError': 'Não foi possível recarregar a página',
  'topbarRestart.restartError': 'Não foi possível reiniciar o aplicativo',
} satisfies Record<TopbarRestartKey, string>
