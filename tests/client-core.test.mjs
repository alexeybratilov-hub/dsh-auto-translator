import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import vm from 'node:vm'
import {
  HAN_RE, TRANSLATABLE_ATTRIBUTES, EXCLUDED_TEXT_TAGS, STRUCTURAL_EXCLUDE_SELECTOR, EXCLUDED_TEXT_SELECTOR,
  hasHan, splitOuterWhitespace, shouldTranslateText, shouldTranslateAttribute, isExcludedTextTag,
} from '../src/client-core.js'

test('клиент: иероглифы обнаруживаются, русский и пустые строки — нет', () => {
  assert.equal(hasHan('电脑操控'), true)
  assert.equal(hasHan('  Режим дизайна  '), false)
  assert.equal(hasHan(''), false)
  assert.equal(hasHan(null), false)
  assert.equal(HAN_RE.test('Windows 桌面操控子智能体'), true)
  assert.equal(shouldTranslateText('电脑操控'), true)
  assert.equal(shouldTranslateText('  Режим дизайна '), false)
  assert.equal(shouldTranslateText('   '), false)
  assert.equal(shouldTranslateText('123 !!!'), false)
})

test('клиент: окружающие пробелы и переводы строк сохраняются', () => {
  assert.deepEqual(splitOuterWhitespace('  电脑操控\n'), { lead: '  ', core: '电脑操控', tail: '\n' })
  assert.deepEqual(splitOuterWhitespace('\t设计模式 '), { lead: '\t', core: '设计模式', tail: ' ' })
  assert.deepEqual(splitOuterWhitespace('设置'), { lead: '', core: '设置', tail: '' })
  assert.deepEqual(splitOuterWhitespace('   '), { lead: '   ', core: '', tail: '   ' })
})

test('клиент: переводятся только безопасные UI-атрибуты', () => {
  assert.deepEqual([...TRANSLATABLE_ATTRIBUTES], ['title', 'aria-label', 'placeholder', 'alt'])
  for (const name of TRANSLATABLE_ATTRIBUTES) {
    assert.equal(shouldTranslateAttribute(name, ' 插件设置 '), true, name)
    assert.equal(shouldTranslateAttribute(name, 'Plugin settings'), false, name)
  }
  for (const name of ['value', 'href', 'src', 'data-name', 'aria-description', 'class', 'id', 'alt-text']) {
    assert.equal(shouldTranslateAttribute(name, '插件设置'), false, name)
  }
  assert.equal(shouldTranslateAttribute('placeholder', null), false)
})

test('клиент: код, поля ввода, графика и скрипты исключены из перевода текста', () => {
  for (const tag of ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'PRE', 'CODE', 'KBD', 'SAMP', 'SVG', 'CANVAS', 'IFRAME', 'EMBED', 'VIDEO']) {
    assert.equal(isExcludedTextTag(tag), true, tag)
    assert.equal(isExcludedTextTag(tag.toLowerCase()), true, tag.toLowerCase() + ' lowercase')
  }
  for (const tag of ['DIV', 'SPAN', 'BUTTON', 'P', 'A', 'LI', 'H1', 'LABEL']) assert.equal(isExcludedTextTag(tag), false, tag)
  for (const part of ['[contenteditable]', '[data-chat-flow]', '[data-chat-node-key]', '[data-submission-echo]', '[data-queue-dock]', '[data-document-preview]', '[data-dsh-preview]', '[translate="no"]', '.notranslate', '[data-auto-translator-skip]']) {
    assert.ok(STRUCTURAL_EXCLUDE_SELECTOR.includes(part), part)
    assert.ok(EXCLUDED_TEXT_SELECTOR.includes(part), part)
  }
  for (const tag of ['TEXTAREA', 'INPUT', 'PRE', 'CODE', 'SVG', 'CANVAS', 'IFRAME']) assert.ok(EXCLUDED_TEXT_SELECTOR.includes(tag), tag)
})

test('клиентский бандл регистрируется в __ModuleLoader__ и отдаёт плагин с корректным жизненным циклом', async () => {
  const code = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.ok(code.includes('window.__ModuleLoader__.load({ id: "dsh-auto-translator", factory(require) {'))
  let captured
  const sandbox = { window: { __ModuleLoader__: { load(def) { captured = def } } }, console, setTimeout, clearTimeout }
  vm.runInNewContext(code, sandbox, { filename: 'client.js' })
  assert.equal(captured.id, 'dsh-auto-translator')
  const plugin = captured.factory(() => { throw new Error('no runtime imports expected') })
  assert.equal(plugin.name, 'dsh-auto-translator')
  assert.equal(Array.from(plugin.inject).length, 0)
  assert.equal(typeof plugin.apply, 'function')
  // No document in this sandbox: apply must still register a harmless cleanup.
  let disposer
  plugin.apply({ effect(fn) { disposer = fn() } })
  assert.equal(typeof disposer, 'function')
  assert.doesNotThrow(() => disposer())
})
