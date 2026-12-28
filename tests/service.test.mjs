import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { normalizeConfig } from '../lib/config.js'
import { createService } from '../lib/service.js'
import { makeKey } from '../lib/tm.js'

const PRIMARY = 'hf.co/tencent/HY-MT1.5-1.8B-GGUF:Q8_0'
const FALLBACK = 'hf.co/empero-ai/Qwen3.8-9B-Distill-GGUF:Qwen3.8-9B-Q4_K_M.gguf'
const quiet = { info() {}, warn() {} }

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
}

/** Programmable loopback Ollama mock. No real network is used. */
function makeOllama(options = {}) {
  const calls = []
  let active = 0
  let maxActive = 0
  let seq = 0
  const state = {
    models: options.models ?? [PRIMARY, FALLBACK],
    tagsError: options.tagsError ?? null,
    primary: options.primary ?? null,
    fallback: options.fallback ?? null,
    delayMs: options.delayMs ?? 0,
  }
  async function fetchImpl(url, init = {}) {
    const u = new URL(url)
    assert.equal(u.hostname, '127.0.0.1', 'переводчик не имеет права обращаться не на loopback')
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ path: u.pathname, method: init.method || 'GET', body })
    if (u.pathname === '/api/tags') {
      if (state.tagsError) throw state.tagsError
      return jsonResponse({ models: state.models.map((name) => ({ name, model: name, size: 100 })) })
    }
    active++
    maxActive = Math.max(maxActive, active)
    try {
      if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs))
      if (u.pathname === '/api/generate') {
        if (state.primary) return await state.primary(body, init)
        const source = body.prompt.split('：\n\n')[1].replace(/<｜hy_Assistant｜>$/, '')
        return jsonResponse({ response: 'Русский перевод ' + (++seq) + ' для ' + source.length })
      }
      if (u.pathname === '/api/chat') {
        if (state.fallback) return await state.fallback(body, init)
        return jsonResponse({ message: { role: 'assistant', content: 'Резервный перевод ' + (++seq) } })
      }
      return jsonResponse({ error: 'not found' }, 404)
    } finally { active-- }
  }
  return { state, calls, fetchImpl, get maxActive() { return maxActive }, get seq() { return seq } }
}

async function setup(t, { options = {}, config = {}, seeds = [] } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-at-svc-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const mock = makeOllama(options)
  const cfg = normalizeConfig({ dataDir: dir, requestTimeoutMs: 500, fallbackTimeoutMs: 1000, ...config })
  const service = createService(cfg, { fetchImpl: mock.fetchImpl, logger: quiet, seeds })
  await service.init()
  return { dir, mock, cfg, service }
}

test('инкрементальность: новая строка → модель, повтор → память, изменение → только изменённое', async (t) => {
  const { dir, mock, service } = await setup(t)
  const first = await service.translateBatch(['设计模式', '窗口设置'])
  assert.deepEqual(first.map((r) => r.status), ['translated', 'translated'])
  assert.equal(mock.calls.filter((c) => c.path === '/api/generate').length, 2)
  assert.equal(service.tm.stats.modelCalls, 2)
  assert.equal(service.tm.stats.primaryCalls, 2)
  const firstGen = mock.calls.find((c) => c.path === '/api/generate').body
  assert.equal(firstGen.model, PRIMARY)
  assert.equal(firstGen.raw, true)
  assert.equal(firstGen.stream, false)
  assert.ok(firstGen.prompt.startsWith('<｜hy_begin▁of▁sentence｜><｜hy_User｜>'))
  assert.equal(firstGen.options.temperature, 0.7)
  assert.equal(firstGen.options.num_ctx, 8192)

  // Second request while the service is alive: served from memory, zero model calls.
  const before = mock.calls.length
  const again = await service.translateBatch(['设计模式'])
  assert.equal(again[0].status, 'tm')
  assert.equal(again[0].cached, true)
  assert.equal(mock.calls.length, before)
  assert.ok(service.tm.stats.hits >= 1)

  // Simulate an app restart plus a plugin update: one string unchanged, one changed/new.
  const cfg2 = normalizeConfig({ dataDir: dir, requestTimeoutMs: 500, fallbackTimeoutMs: 1000 })
  const service2 = createService(cfg2, { fetchImpl: mock.fetchImpl, logger: quiet, seeds: [] })
  await service2.init()
  const update = await service2.translateBatch(['设计模式', '窗口设置（新版）'])
  assert.equal(update[0].status, 'tm')
  assert.equal(update[0].cached, true)
  assert.equal(update[0].translation, first[0].translation)
  assert.equal(update[1].status, 'translated')
  const generates = mock.calls.filter((c) => c.path === '/api/generate')
  assert.equal(generates.length, 3, 'за весь сценарий модель вызвана только для двух первых строк и одной новой')
  assert.ok(generates[2].body.prompt.includes('窗口设置（新版）'))

  // Removed strings stay in memory and remain reusable later.
  assert.ok(service2.tm.get('窗口设置'), 'старая строка остаётся в памяти после обновления')
  assert.ok(service2.tm.get('窗口设置（新版）'))
  const later = await service2.translateBatch(['窗口设置'])
  assert.equal(later[0].status, 'tm')
  assert.equal(later[0].translation, first[1].translation)
  assert.equal(mock.calls.filter((c) => c.path === '/api/generate').length, 3)
})

test('память переживает перезапуск: файл в plugin-data содержит записи и статистику', async (t) => {
  const { dir, mock, service } = await setup(t)
  await service.translateBatch(['模式选择'])
  const file = path.join(dir, 'translations.json')
  const raw = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.equal(raw.schemaVersion, 1)
  const entry = raw.entries[makeKey('模式选择', 'ru')]
  assert.equal(entry.status, 'machine')
  assert.equal(entry.model, PRIMARY)
  assert.equal(raw.stats.modelCalls, 1)
  assert.equal(raw.stats.primaryCalls, 1)
  assert.equal(mock.calls.filter((c) => c.path === '/api/generate').length, 1)
  const bak = JSON.parse(await fs.readFile(file + '.bak', 'utf8'))
  assert.ok(bak.entries[makeKey('模式选择', 'ru')])
})

test('встроенные переводы режимов применяются сразу, без вызовов модели', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-at-seed-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const mock = makeOllama()
  const cfg = normalizeConfig({ dataDir: dir })
  const service = createService(cfg, { fetchImpl: mock.fetchImpl, logger: quiet }) // seeds по умолчанию
  await service.init()
  const sources = [
    '电脑操控', 'Windows 桌面操控子智能体', '设计模式',
    '做网页、App 界面、小程序、海报、幻灯片、图表（思维导图、路线图、架构图）：标准模式的全部工具，加上设计技能和右侧「设计工作台」实时预览。',
  ]
  const results = await service.translateBatch(sources)
  assert.deepEqual(results.map((r) => r.status), ['tm', 'tm', 'tm', 'tm'])
  assert.equal(results[0].translation, 'Управление компьютером')
  assert.equal(results[1].translation, 'Субагент для управления рабочим столом Windows')
  assert.equal(results[2].translation, 'Режим дизайна')
  assert.match(results[3].translation, /Дизайн-студии/)
  assert.equal(mock.calls.length, 0, 'для известных строк модель вообще не вызывается')
  const catalog = await service.catalog()
  assert.equal(catalog.targetLang, 'ru')
  assert.ok(catalog.entries.length >= 4)
  assert.equal(catalog.entries.every((e) => e.status === 'manual' && e.origin === 'seed'), true)
})

test('ручная правка закрепляется и не перезаписывается моделью; retry уважает pin', async (t) => {
  const { mock, service } = await setup(t)
  const pinned = await service.override({ source: '设计模式', translation: 'Режим «Дизайн»' })
  assert.equal(pinned.status, 'manual')
  assert.equal(pinned.origin, 'user')
  const hit = await service.translateOne('设计模式')
  assert.equal(hit.status, 'tm')
  assert.equal(hit.translation, 'Режим «Дизайн»')
  assert.equal(mock.calls.length, 0)

  const skipped = await service.retry({ source: '设计模式' })
  assert.equal(skipped.removed, 0)
  assert.equal(skipped.skipped, 'pinned')
  assert.equal((await service.translateOne('设计模式')).translation, 'Режим «Дизайн»')
  assert.equal(mock.calls.filter((c) => c.path === '/api/generate').length, 0)

  const forced = await service.retry({ source: '设计模式', includeManual: true })
  assert.equal(forced.removed, 1)
  const fresh = await service.translateOne('设计模式')
  assert.equal(fresh.status, 'translated')
  assert.equal(mock.calls.filter((c) => c.path === '/api/generate').length, 1)
})

test('retry без аргументов повторяет только неудавшиеся строки, ручные записи не трогает', async (t) => {
  let failPrimary = true
  const { mock, service } = await setup(t, {
    options: {
      primary: () => failPrimary ? jsonResponse({ error: 'boom' }, 500) : jsonResponse({ response: 'Готово' }),
      fallback: () => jsonResponse({ error: 'fallback down' }, 503),
    },
  })
  await service.override({ source: 'Ручная', translation: 'Ручной перевод' })
  const bad = await service.translateOne('Сломанная строка')
  assert.equal(bad.status, 'error')
  assert.match(bad.error, /500|boom/)
  assert.equal(service.tm.get('Сломанная строка'), undefined, 'ошибка не попадает в память как перевод')
  assert.equal(service.recentErrors.length, 1)
  assert.ok(service.tm.stats.failures >= 1)

  // Both models were tried: primary generate then fallback chat.
  assert.ok(mock.calls.some((c) => c.path === '/api/generate'))
  assert.ok(mock.calls.some((c) => c.path === '/api/chat'))

  failPrimary = false
  const retried = await service.retry({})
  assert.equal(retried.removed, 0, 'неудачная строка не лежит в памяти, повтор просто очищает ошибки')
  assert.equal(service.recentErrors.length, 0)
  const good = await service.translateOne('Сломанная строка')
  assert.equal(good.status, 'translated')
  assert.equal(good.translation, 'Готово')
  assert.equal((await service.translateOne('Ручная')).translation, 'Ручной перевод')
})

test('резерв Qwen3.8 включается при ошибке основной HY-MT и получает строгий промпт', async (t) => {
  const { mock, service } = await setup(t, {
    options: {
      primary: () => jsonResponse({ response: '设计模式' }), // invalid: model echoed Chinese
      fallback: (body) => {
        assert.equal(body.model, FALLBACK)
        assert.equal(body.stream, false)
        assert.equal(body.think, false)
        assert.equal(body.messages[0].role, 'system')
        assert.match(body.messages[0].content, /only the translation/i)
        assert.equal(body.messages[1].content, '设计模式')
        assert.equal(body.options.temperature, 0)
        assert.equal(body.options.num_ctx, 4096)
        return jsonResponse({ message: { content: 'Режим дизайна' } })
      },
    },
  })
  const res = await service.translateOne('设计模式')
  assert.equal(res.status, 'translated')
  assert.equal(res.fallback, true)
  assert.equal(res.model, FALLBACK)
  assert.equal(res.translation, 'Режим дизайна')
  assert.deepEqual(mock.calls.filter((c) => c.path !== '/api/tags').map((c) => c.path), ['/api/generate', '/api/chat'])
  assert.equal(service.tm.stats.fallbackCalls, 1)
  assert.equal(service.tm.stats.primaryCalls, 0)
  assert.equal(service.tm.stats.modelCalls, 1)
  assert.equal(service.tm.get('设计模式').model, FALLBACK)
  const before = mock.calls.length
  assert.equal((await service.translateOne('设计模式')).status, 'tm')
  assert.equal(mock.calls.length, before)
})

test('если основная модель не установлена, сразу используется резервная', async (t) => {
  const { mock, service } = await setup(t, { options: { models: [FALLBACK] } })
  const res = await service.translateOne('Настройки плагина')
  assert.equal(res.status, 'translated')
  assert.equal(res.fallback, true)
  assert.equal(mock.calls.some((c) => c.path === '/api/generate'), false)
  assert.equal(mock.calls.filter((c) => c.path === '/api/chat').length, 1)
})

test('обе модели не справились → ошибка, исходник не теряется и не кэшируется как перевод', async (t) => {
  const { service } = await setup(t, {
    options: {
      models: [PRIMARY],
      primary: () => jsonResponse({ response: 'Wrong answer' }),
    },
  })
  const res = await service.translateOne('Ошибка перевода')
  assert.equal(res.status, 'error')
  assert.match(res.error, /Не удалось перевести/)
  assert.equal(service.tm.get('Ошибка перевода'), undefined)
  assert.equal(service.recentErrors[0].source, 'Ошибка перевода')
  assert.equal(service.tm.stats.primaryCalls, 0)
})

test('Ollama недоступна → ошибка с причиной, без облачного fallback', async (t) => {
  const { mock, service } = await setup(t, { options: { tagsError: Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' }) } })
  const res = await service.translateOne('设计模式')
  assert.equal(res.status, 'error')
  assert.match(res.error, /Ollama недоступна|fetch failed/)
  const status = await service.status()
  assert.equal(status.ollama.reachable, false)
  assert.equal(status.ok, true)
  assert.equal(status.plugin.name, 'dsh-auto-translator')
  assert.equal(status.config.primaryModel, PRIMARY)
  assert.equal(status.config.fallbackModel, FALLBACK)
  assert.equal(status.queue.busy, false)
  assert.equal(mock.calls.every((c) => c.path === '/api/tags'), true)
})

test('таймаут основной модели уходит в резервную', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-at-timeout-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const mock = makeOllama({
    primary: (body, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    }),
    fallback: () => jsonResponse({ message: { content: 'Резерв после таймаута' } }),
  })
  const cfg = normalizeConfig({ dataDir: dir, requestTimeoutMs: 30, fallbackTimeoutMs: 500 })
  const service = createService(cfg, { fetchImpl: mock.fetchImpl, logger: quiet, seeds: [] })
  await service.init()
  const res = await service.translateOne('Медленная строка')
  assert.equal(res.status, 'translated')
  assert.equal(res.fallback, true)
  assert.equal(res.translation, 'Резерв после таймаута')
})

test('очередь сериализует вызовы моделей и дедуплицирует одновременные одинаковые строки', async (t) => {
  const { mock, service } = await setup(t, { options: { delayMs: 25 } })
  const [a, b] = await Promise.all([
    service.translateBatch(['模式甲', '模式乙']),
    service.translateBatch(['模式甲', '模式丙']),
  ])
  assert.equal(a.length, 2)
  assert.equal(b.length, 2)
  const generated = mock.calls.filter((c) => c.path === '/api/generate')
  assert.equal(generated.length, 3, 'три уникальные строки — три вызова модели, дубликат «模式甲» не переводится дважды')
  const prompts = generated.map((c) => c.body.prompt)
  assert.equal(new Set(prompts).size, 3)
  assert.equal(mock.maxActive, 1, 'модель никогда не вызывается параллельно')
  assert.equal(service.tm.list().length, 3)
  assert.equal(b.find((r) => r.source === '模式甲').status, 'tm')
})

test('ручная правка во время перевода не проигрывает машинной', async (t) => {
  const { service } = await setup(t, { options: { delayMs: 20 } })
  const pending = service.translateOne('Конкурентная строка')
  const override = service.override({ source: 'Конкурентная строка', translation: 'Ручная победа' })
  await Promise.all([pending, override])
  assert.equal(service.tm.get('Конкурентная строка').status, 'manual')
  assert.equal(service.tm.get('Конкурентная строка').translation, 'Ручная победа')
})

test('stats и catalog отражают память и вызовы', async (t) => {
  const { service } = await setup(t)
  await service.translateBatch(['甲模式', '乙模式'])
  await service.translateOne('甲模式')
  const status = await service.status()
  assert.equal(status.ollama.reachable, true)
  assert.equal(status.ollama.primaryAvailable, true)
  assert.equal(status.ollama.fallbackAvailable, true)
  assert.equal(status.memory.total, 2)
  assert.equal(status.memory.machine, 2)
  assert.equal(status.memory.stats.modelCalls, 2)
  assert.equal(status.memory.stats.hits, 1)
  const catalog = await service.catalog()
  assert.equal(catalog.entries.length, 2)
  assert.ok(catalog.entries.every((e) => e.targetLang === undefined && typeof e.key === 'string' && e.status === 'machine'))
  await assert.rejects(() => service.translateBatch('not-an-array'), /массивом/)
  await assert.rejects(() => service.translateBatch(new Array(257).fill('x')), /слишком много/)
})
