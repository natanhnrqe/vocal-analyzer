export type PracticeShortcutAction =
  | 'start'
  | 'togglePlayback'
  | 'restart'
  | 'end'
  | 'previousOccurrence'
  | 'nextOccurrence'
  | 'toggleRepeat'

export interface PracticeShortcutEvent {
  key: string
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  repeat?: boolean
}

export interface PracticeShortcutContext {
  /** Campo de texto, seleção ou outro controle editável. */
  editable: boolean
  /** Controle que ativa com Espaço/Enter, como botão, link ou checkbox. */
  activationControl: boolean
  configured: boolean
  active: boolean
  hasOccurrences: boolean
}

export const PRACTICE_SHORTCUT_LABELS: Record<PracticeShortcutAction, string> = {
  start: 'P',
  togglePlayback: 'Espaço',
  restart: 'R',
  end: 'E',
  previousOccurrence: '[',
  nextOccurrence: ']',
  toggleRepeat: 'A',
}

export const PRACTICE_SHORTCUT_HINTS: Record<PracticeShortcutAction, string> = {
  start: 'Atalho P: iniciar a prática do trecho selecionado',
  togglePlayback: 'Atalho Espaço: pausar ou retomar a reprodução',
  restart: 'Atalho R: reiniciar o trecho atual',
  end: 'Atalho E: encerrar a prática',
  previousOccurrence: 'Atalho [: ocorrência anterior',
  nextOccurrence: 'Atalho ]: próxima ocorrência',
  toggleRepeat: 'Atalho A: alternar a repetição automática',
}

interface ElementLike {
  tagName?: string
  isContentEditable?: boolean
  getAttribute?: (name: string) => string | null
}

function elementOf(target: unknown): ElementLike | null {
  return target && typeof target === 'object' ? (target as ElementLike) : null
}

function tagOf(element: ElementLike) {
  return element.tagName?.toLowerCase() ?? ''
}

function roleOf(element: ElementLike) {
  return element.getAttribute?.('role')?.toLowerCase() ?? ''
}

/** Campos em que a digitação teria prioridade sobre qualquer atalho. */
export function isEditableShortcutTarget(target: unknown): boolean {
  const element = elementOf(target)
  if (!element) return false
  if (element.isContentEditable) return true
  if (['input', 'textarea', 'select', 'option'].includes(tagOf(element))) return true
  return ['textbox', 'searchbox', 'combobox', 'slider', 'spinbutton'].includes(roleOf(element))
}

/** Controles em que Espaço/Enter já acionam uma interação nativa. */
export function isActivationShortcutTarget(target: unknown): boolean {
  const element = elementOf(target)
  if (!element) return false
  if (['button', 'a', 'summary'].includes(tagOf(element))) return true
  return ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem'].includes(
    roleOf(element),
  )
}

export function shortcutAvailable(
  action: PracticeShortcutAction,
  context: PracticeShortcutContext,
): boolean {
  switch (action) {
    case 'start':
    case 'toggleRepeat':
      return context.configured
    case 'togglePlayback':
      return context.active
    case 'restart':
      return context.active && context.configured
    case 'end':
      return context.active
    case 'previousOccurrence':
    case 'nextOccurrence':
      return context.hasOccurrences
  }
}

function actionForKey(key: string): PracticeShortcutAction | null {
  if (key === 'p' || key === 'P') return 'start'
  if (key === ' ' || key === 'Spacebar') return 'togglePlayback'
  if (key === 'r' || key === 'R') return 'restart'
  if (key === 'e' || key === 'E') return 'end'
  if (key === '[') return 'previousOccurrence'
  if (key === ']') return 'nextOccurrence'
  if (key === 'a' || key === 'A') return 'toggleRepeat'
  return null
}

/**
 * Atalhos de uma tecla, sem modificadores. Campos de texto e controles que já
 * respondem a Espaço continuam com o comportamento nativo.
 */
export function practiceShortcut(
  event: PracticeShortcutEvent,
  context: PracticeShortcutContext,
): PracticeShortcutAction | null {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return null
  if (context.editable) return null
  const action = actionForKey(event.key)
  if (!action) return null
  if (action === 'togglePlayback' && context.activationControl) return null
  return shortcutAvailable(action, context) ? action : null
}
