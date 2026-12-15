import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  isActivationShortcutTarget,
  isEditableShortcutTarget,
  practiceShortcut,
  shortcutAvailable,
} from '../src/features/studio/practiceShortcuts.ts'

const context = {
  editable: false,
  activationControl: false,
  configured: true,
  active: true,
  hasOccurrences: true,
}

function shortcut(key, overrides = {}) {
  return practiceShortcut({ key }, { ...context, ...overrides })
}

test('maps the practice actions to short and memorable keys', () => {
  assert.equal(shortcut('p'), 'start')
  assert.equal(shortcut('P'), 'start')
  assert.equal(shortcut(' '), 'togglePlayback')
  assert.equal(shortcut('r'), 'restart')
  assert.equal(shortcut('e'), 'end')
  assert.equal(shortcut('['), 'previousOccurrence')
  assert.equal(shortcut(']'), 'nextOccurrence')
  assert.equal(shortcut('a'), 'toggleRepeat')
  assert.equal(shortcut('x'), null)
})

test('does not steal typing, native activation or browser shortcuts', () => {
  assert.equal(shortcut('p', { editable: true }), null)
  assert.equal(shortcut(' ', { activationControl: true }), null)
  assert.equal(shortcut('p', { activationControl: true }), 'start')
  assert.equal(practiceShortcut({ key: 'p', ctrlKey: true }, context), null)
  assert.equal(practiceShortcut({ key: 'p', metaKey: true }, context), null)
  assert.equal(practiceShortcut({ key: 'p', altKey: true }, context), null)
  assert.equal(practiceShortcut({ key: 'p', repeat: true }, context), null)
})

test('only offers actions that are valid in the current session', () => {
  assert.equal(shortcut('p', { configured: false }), null)
  assert.equal(shortcut('a', { configured: false }), null)
  assert.equal(shortcut(' ', { active: false }), null)
  assert.equal(shortcut('r', { active: false }), null)
  assert.equal(shortcut('e', { active: false }), null)
  assert.equal(shortcut('[', { hasOccurrences: false }), null)
  assert.equal(shortcut(']', { hasOccurrences: false }), null)
  assert.equal(shortcutAvailable('start', { ...context, configured: false }), false)
  assert.equal(shortcutAvailable('togglePlayback', { ...context, active: false }), false)
  assert.equal(shortcutAvailable('nextOccurrence', context), true)
})

test('detects editable and native activation targets without a DOM parser', () => {
  const input = { tagName: 'INPUT' }
  const textarea = { tagName: 'TEXTAREA' }
  const editable = { tagName: 'DIV', isContentEditable: true, getAttribute: () => null }
  const button = { tagName: 'BUTTON', getAttribute: () => null }
  const link = { tagName: 'A', getAttribute: () => null }
  const slider = { tagName: 'DIV', getAttribute: (name) => (name === 'role' ? 'slider' : null) }
  assert.equal(isEditableShortcutTarget(input), true)
  assert.equal(isEditableShortcutTarget(textarea), true)
  assert.equal(isEditableShortcutTarget(editable), true)
  assert.equal(isEditableShortcutTarget(slider), true)
  assert.equal(isEditableShortcutTarget(button), false)
  assert.equal(isActivationShortcutTarget(button), true)
  assert.equal(isActivationShortcutTarget(link), true)
  assert.equal(isActivationShortcutTarget(slider), false)
})
