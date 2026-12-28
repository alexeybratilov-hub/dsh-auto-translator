/**
 * Pure browser-side rules shared by the bundle and its unit tests. Build
 * strips the `export` keywords; keep this file free of imports and runtime
 * dependencies.
 */
export const HAN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{2EBEF}]/u

export const TRANSLATABLE_ATTRIBUTES = Object.freeze(['title', 'aria-label', 'placeholder', 'alt'])

/** Tags whose text content is code, editable input, graphics or user content. */
export const EXCLUDED_TEXT_TAGS = Object.freeze([
  'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'OPTGROUP',
  'PRE', 'CODE', 'KBD', 'SAMP', 'VAR', 'SVG', 'MATH', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'VIDEO', 'AUDIO',
])

/**
 * Structural areas that are never translated: editable regions, the chat
 * transcript and its tool views, file previews/documents and opt-out markers.
 * Text inside an iframe is in another document and is not traversed at all.
 */
export const STRUCTURAL_EXCLUDE_SELECTOR = [
  '[contenteditable]:not([contenteditable="false"])',
  '[data-chat-flow]',
  '[data-chat-flow-key]',
  '[data-chat-node-key]',
  '[data-chat-group-key]',
  '[data-submission-echo]',
  '[data-queue-dock]',
  '[data-text-interaction-surface]',
  '[data-dsh-preview]',
  '[data-preview-root]',
  '[data-document-preview]',
  '[data-file-preview]',
  '[translate="no"]',
  '.notranslate',
  '[data-auto-translator-skip]',
].join(', ')

/** Full selector that also rejects code/forms/graphics by tag. */
export const EXCLUDED_TEXT_SELECTOR = STRUCTURAL_EXCLUDE_SELECTOR + ', ' + EXCLUDED_TEXT_TAGS.join(', ')

export function hasHan(text) {
  return typeof text === 'string' && HAN_RE.test(text)
}

/** Split indentation/whitespace around the translatable core of a UI string. */
export function splitOuterWhitespace(value) {
  const text = String(value ?? '')
  const lead = (text.match(/^\s*/) || [''])[0]
  const tail = (text.match(/\s*$/) || [''])[0]
  const core = text.slice(lead.length, text.length - tail.length)
  return { lead, core, tail }
}

export function shouldTranslateText(value) {
  if (typeof value !== 'string' || !value) return false
  const core = value.trim()
  return core.length > 0 && hasHan(core)
}

export function shouldTranslateAttribute(name, value) {
  return TRANSLATABLE_ATTRIBUTES.includes(String(name)) && typeof value === 'string' && shouldTranslateText(value)
}

export function isExcludedTextTag(tagName) {
  return EXCLUDED_TEXT_TAGS.includes(String(tagName || '').toUpperCase())
}
