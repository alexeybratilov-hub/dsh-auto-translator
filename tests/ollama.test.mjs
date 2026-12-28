import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeConfig, isLoopbackUrl, publicConfig, DEFAULT_PRIMARY_MODEL, DEFAULT_FALLBACK_MODEL, DEFAULT_BASE_URL,
} from '../lib/config.js'
import {
  HAN_RE, buildHunyuanPrompt, extractPlaceholders, hasHan, isHunyuanModel, stripReasoning, validateTranslation,
} from '../lib/ollama.js'
import { UI_GLOSSARY, glossaryFor } from '../lib/glossary.js'

test('config: разрешён только локальный HTTP-endpoint Ollama', () => {
  for (const url of ['http://127.0.0.1:11434', 'http://localhost:11434/', 'http://[::1]:11434', 'http://127.0.0.1:11434/']) {
    assert.equal(isLoopbackUrl(url), true, url)
  }
  for (const url of [
    'https://api.openai.com', 'https://api.deepseek.com/v1', 'http://example.com:11434',
    'http://127.0.0.1.evil.com:11434', 'http://localhost.evil.com', 'http://127.0.0.1:11434@evil.com',
    'https://127.0.0.1:11434', 'file:///etc/passwd', 'not a url', '',
  ]) assert.equal(isLoopbackUrl(url), false, url)
  assert.throws(() => normalizeConfig({ baseUrl: 'https://api.deepseek.com' }), /локальным HTTP-адресом/)
  assert.throws(() => normalizeConfig({ baseUrl: 'http://10.0.0.5:11434' }), /локальным HTTP-адресом/)
})

test('config: модель по умолчанию — HY-MT1.5-1.8B Q8_0, резерв — Qwen3.8-9B', () => {
  const cfg = normalizeConfig({})
  assert.equal(cfg.baseUrl, DEFAULT_BASE_URL)
  assert.equal(cfg.primaryModel, 'hf.co/tencent/HY-MT1.5-1.8B-GGUF:Q8_0')
  assert.equal(cfg.fallbackModel, 'hf.co/empero-ai/Qwen3.8-9B-Distill-GGUF:Qwen3.8-9B-Q4_K_M.gguf')
  assert.equal(cfg.primaryModel, DEFAULT_PRIMARY_MODEL)
  assert.equal(cfg.fallbackModel, DEFAULT_FALLBACK_MODEL)
  assert.equal(cfg.targetLang, 'ru')
  assert.equal(cfg.fallbackTimeoutMs, 360000, 'холодный запуск Qwen3.8 на CPU занимает около трёх минут')
  assert.equal(cfg.numCtx, 8192)
  assert.equal(cfg.fallbackNumCtx, 4096)
  assert.match(cfg.dataDir, /plugin-data[\\/]dsh-auto-translator$/)
  assert.throws(() => normalizeConfig({ targetLang: 'en' }), /только русский/)
  const pub = publicConfig(cfg)
  assert.equal('dataDir' in pub, false)
  assert.equal(JSON.stringify(pub).includes('apiKey'), false)
})

test('config: обрезка пробелов и ограничения таймаутов', () => {
  const cfg = normalizeConfig({ baseUrl: ' http://127.0.0.1:11434/// ', requestTimeoutMs: 5, fallbackTimeoutMs: 10_000_000, clientBatchSize: 999 })
  assert.equal(cfg.baseUrl, 'http://127.0.0.1:11434')
  assert.equal(cfg.requestTimeoutMs, 1000)
  assert.equal(cfg.fallbackTimeoutMs, 900000)
  assert.equal(cfg.clientBatchSize, 16)
  const same = normalizeConfig({ fallbackModel: DEFAULT_PRIMARY_MODEL })
  assert.equal(same.fallbackModel, '', 'резерв не дублирует основную модель')
})

test('HY-MT: промпт содержит родные спецтокены и китайскую инструкцию из карточки модели', () => {
  const prompt = buildHunyuanPrompt('电脑操控')
  assert.ok(prompt.startsWith('<｜hy_begin▁of▁sentence｜><｜hy_User｜>'))
  assert.ok(prompt.endsWith('电脑操控<｜hy_Assistant｜>'))
  assert.ok(prompt.includes('将以下文本翻译为俄语'))
  assert.ok(prompt.includes('without additional explanation') === false)
  assert.equal(isHunyuanModel('hf.co/tencent/HY-MT1.5-1.8B-GGUF:Q8_0'), true)
  assert.equal(isHunyuanModel('hf.co/empero-ai/Qwen3.8-9B-Distill-GGUF:Qwen3.8-9B-Q4_K_M.gguf'), false)
})

test('валидация перевода: только русский текст без остатков китайского', () => {
  assert.deepEqual(validateTranslation('电脑操控', 'Управление компьютером'), { ok: true, translation: 'Управление компьютером' })
  assert.equal(validateTranslation('电脑操控', '电脑操控').ok, false)
  assert.equal(validateTranslation('电脑操控', 'Управление компьютером 电脑').ok, false)
  assert.equal(validateTranslation('电脑操控', 'Computer control').ok, false)
  assert.equal(validateTranslation('电脑操控', '   ').ok, false)
  assert.equal(validateTranslation('电脑操控', 'а'.repeat(5000)).ok, false)
})

test('валидация перевода: плейсхолдеры обязаны сохраниться', () => {
  const src = '共 {count} 个插件, шаблон %s, %1$s, тег <b>x</b>, ${name}, {{total}}'
  const tokens = extractPlaceholders(src)
  for (const token of ['{count}', '%s', '%1$s', '<b>', '</b>', '${name}', '{{total}}']) assert.ok(tokens.includes(token), token)
  const good = 'Всего {count} плагинов, шаблон %s, %1$s, тег <b>x</b>, ${name}, {{total}}'
  assert.equal(validateTranslation(src, good).ok, true)
  const bad = validateTranslation(src, 'Всего плагинов, шаблон, тег, имя, total')
  assert.equal(bad.ok, false)
  assert.match(bad.reason, /плейсхолдер/)
})

test('stripReasoning убирает блок размышлений и служебные токены', () => {
  assert.equal(stripReasoning('<think>думаю... Ответ на русском</think> Ответ на русском'), 'Ответ на русском')
  assert.equal(stripReasoning('<think>思考过程...</think> Режим дизайна'), 'Режим дизайна')
  assert.equal(stripReasoning('  <｜hy_Assistant｜>Настройки  '), 'Настройки')
  assert.equal(stripReasoning(undefined), '')
})

test('HAN_RE: китайские иероглифы распознаются, кириллица и латиница — нет', () => {
  assert.equal(hasHan('设计模式'), true)
  assert.equal(hasHan('DeepSeek 插件'), true)
  assert.equal(hasHan('Режим дизайна'), false)
  assert.equal(hasHan('Windows 桌面操控子智能体'), true)
  assert.equal(HAN_RE.test('ＡＢＣ'), false)
})

test('глоссарий: длинные фразы важнее отдельных слов, лимит и отсутствие совпадений', () => {
  assert.deepEqual(glossaryFor('新插件设置'), [{ source: '插件设置', target: 'настройки плагина' }])
  assert.deepEqual(glossaryFor('搜索插件'), [{ source: '搜索插件', target: 'поиск плагинов' }])
  assert.deepEqual(glossaryFor('打开插件设置').map((e) => e.source), ['打开', '插件设置'])
  assert.equal(glossaryFor('保存更改')[0].target, 'сохранить изменения')
  assert.deepEqual(glossaryFor('完全 неизвестный текст без терминов'), [])
  assert.deepEqual(glossaryFor('插件安装失败').map((e) => e.target), ['ошибка установки плагина'])
  assert.deepEqual(glossaryFor('插件加载失败').map((e) => e.target), ['ошибка загрузки плагина'])
  assert.deepEqual(glossaryFor('安装失败：插件').map((e) => e.target), ['ошибка установки', 'плагин'])
  assert.equal(buildHunyuanPrompt('插件安装失败').includes('插件安装失败 翻译成 ошибка установки плагина'), true)
  assert.equal(glossaryFor('插件插件插件插件插件插件插件插件插件插件插件插件插件插件', 12).length, 1, 'повтор термина не дублируется')
  assert.equal(UI_GLOSSARY.every((e) => e.source && e.target), true)
})

test('HY-MT: терминологическая подсказка добавляется только при совпадении терминов', () => {
  const withTerms = buildHunyuanPrompt('搜索插件')
  assert.ok(withTerms.startsWith('<｜hy_begin▁of▁sentence｜><｜hy_User｜>参考下面的翻译：\n'))
  assert.ok(withTerms.includes('搜索插件 翻译成 поиск плагинов'))
  assert.ok(withTerms.includes('\n\n将以下文本翻译为俄语'))
  assert.ok(withTerms.endsWith('搜索插件<｜hy_Assistant｜>'))
  const plain = buildHunyuanPrompt('完全 неизвестный текст')
  assert.equal(plain.includes('参考下面的翻译'), false)
  assert.ok(plain.includes('将以下文本翻译为俄语'))
})

test('валидация перевода: лишняя точка в конце UI-подписи убирается, авторская пунктуация сохраняется', () => {
  assert.equal(validateTranslation('保存更改', 'Сохранить изменения.').translation, 'Сохранить изменения')
  assert.equal(validateTranslation('打开插件设置', 'Открыть настройки плагина。').translation, 'Открыть настройки плагина')
  assert.equal(validateTranslation('插件已安装。', 'Плагин установлен.').translation, 'Плагин установлен.')
  assert.equal(validateTranslation('加载中…', 'Загрузка…').translation, 'Загрузка…')
  assert.equal(validateTranslation('Установить', 'Установить').ok, false, 'исходный текст без изменений не принимается')
  assert.equal(validateTranslation('Test label', 'Test label').ok, false)
})
