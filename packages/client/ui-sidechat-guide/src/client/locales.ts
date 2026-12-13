/** Dictionaries for the side-conversation start card. */

export const NS = 'desktop-sidechat-guide'

/** Copy the card shows, keyed by the shipped languages. */
export const zh = {
  'title': '侧栏对话',
  'description': '在当前对话的此处分叉出一个侧栏对话，就在右侧栏里继续。',
  'loading': '正在打开侧栏对话…',
  'createFailed': '无法创建侧栏对话，请稍后再试。',
}

export const en: Record<keyof typeof zh, string> = {
  'title': 'Side conversation',
  'description': 'Fork this conversation at its current point and continue beside it in the right Sidebar.',
  'loading': 'Opening the side conversation…',
  'createFailed': 'Could not create the side conversation. Try again later.',
}

export const ja: Record<keyof typeof zh, string> = {
  'title': 'サイド会話',
  'description': 'この会話を現在の地点で分岐し、右サイドバーで続けます。',
  'loading': 'サイド会話を開いています…',
  'createFailed': 'サイド会話を作成できませんでした。後でもう一度お試しください。',
}

export const es: Record<keyof typeof zh, string> = {
  'title': 'Conversación lateral',
  'description': 'Bifurca esta conversación en su punto actual y continúa en la barra lateral derecha.',
  'loading': 'Abriendo la conversación lateral…',
  'createFailed': 'No se pudo crear la conversación lateral. Inténtalo más tarde.',
}

export const fr: Record<keyof typeof zh, string> = {
  'title': 'Conversation latérale',
  'description': 'Dérivez cette conversation à son point actuel et poursuivez dans la barre latérale droite.',
  'loading': 'Ouverture de la conversation latérale…',
  'createFailed': 'Impossible de créer la conversation latérale. Réessayez plus tard.',
}

export const de: Record<keyof typeof zh, string> = {
  'title': 'Seitengespräch',
  'description': 'Verzweigt dieses Gespräch an seiner aktuellen Stelle und führt es in der rechten Seitenleiste fort.',
  'loading': 'Seitengespräch wird geöffnet…',
  'createFailed': 'Das Seitengespräch konnte nicht erstellt werden. Versuche es später erneut.',
}

export const ru: Record<keyof typeof zh, string> = {
  'title': 'Боковой диалог',
  'description': 'Ответвите этот диалог в текущей точке и продолжите в правой боковой панели.',
  'loading': 'Открытие бокового диалога…',
  'createFailed': 'Не удалось создать боковой диалог. Попробуйте позже.',
}

export const pt: Record<keyof typeof zh, string> = {
  'title': 'Conversa lateral',
  'description': 'Bifurque esta conversa no ponto atual e continue na barra lateral direita.',
  'loading': 'Abrindo a conversa lateral…',
  'createFailed': 'Não foi possível criar a conversa lateral. Tente novamente mais tarde.',
}
