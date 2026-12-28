/**
 * Translation service: translation memory + local Ollama adapter + the
 * serialized queue that keeps the CPU-only model from being hit concurrently.
 * Every state-changing operation is serialized so a manual override can never
 * be overwritten by an in-flight machine translation.
 */
import path from 'node:path'
import { PLUGIN_ID, PLUGIN_VERSION, publicConfig } from './config.js'
import { TranslationMemory, makeKey, normalizeSource } from './tm.js'
import { OllamaClient, TranslationError } from './ollama.js'
import { SEED_ENTRIES } from './seed.js'

const MAX_RECENT_ERRORS = 20

function errorText(error) {
  return String(error?.message || error || 'unknown error').replace(/\s+/g, ' ').slice(0, 500)
}

export class TranslatorService {
  constructor({ config, tm, client, logger = console }) {
    this.config = config
    this.tm = tm
    this.client = client
    this.logger = logger
    this.recentErrors = []
    this.readyInfo = null
    this._tail = Promise.resolve()
    this._pending = 0
    this._busy = 0
  }

  async init() {
    this.readyInfo = await this.tm.load()
    return this.readyInfo
  }

  _enqueue(task) {
    this._pending++
    const wrapped = async () => {
      this._pending--
      this._busy++
      try { return await task() } finally { this._busy-- }
    }
    const run = this._tail.then(wrapped, wrapped)
    this._tail = run.then(() => {}, () => {})
    return run
  }

  _recordError(source, error) {
    this.recentErrors.unshift({ source: String(source).slice(0, 200), error: errorText(error), at: new Date().toISOString() })
    if (this.recentErrors.length > MAX_RECENT_ERRORS) this.recentErrors.length = MAX_RECENT_ERRORS
  }

  async _safeSave() {
    try { await this.tm.save(); return true } catch (error) {
      this.logger.warn?.('[dsh-auto-translator] не удалось сохранить память переводов: ' + errorText(error))
      return false
    }
  }

  _tmResult(entry) {
    return {
      source: entry.source,
      translation: entry.translation,
      status: 'tm',
      cached: true,
      entryStatus: entry.status,
      model: entry.model,
    }
  }

  async translateOne(raw, { lang = this.config.targetLang } = {}) {
    const source = normalizeSource(raw)
    if (!source) return { source: '', status: 'error', error: 'пустая строка', cached: false }
    if (source.length > this.config.maxStringChars) {
      const error = 'строка длиннее ' + this.config.maxStringChars + ' символов'
      return { source, status: 'error', error, cached: false }
    }
    const hit = this.tm.lookup(source, { targetLang: lang, count: true })
    if (hit) return this._tmResult(hit)
    try {
      return await this._enqueue(async () => {
        const again = this.tm.lookup(source, { targetLang: lang, count: true })
        if (again) return this._tmResult(again)
        this.tm.stats.misses = (this.tm.stats.misses || 0) + 1
        try {
          const result = await this.client.translate(source, { lang })
          const saved = this.tm.setMachine(source, result.translation, { targetLang: lang, model: result.model })
          if (!saved) {
            // A manual override appeared while the model was working: it wins.
            const manual = this.tm.get(source, { targetLang: lang })
            if (manual) return this._tmResult(manual)
            throw new Error('ручная правка появилась во время перевода, но запись не найдена')
          }
          if (result.usedFallback) this.tm.stats.fallbackCalls = (this.tm.stats.fallbackCalls || 0) + 1
          else this.tm.stats.primaryCalls = (this.tm.stats.primaryCalls || 0) + 1
          this.tm.stats.modelCalls = (this.tm.stats.modelCalls || 0) + 1
          await this._safeSave()
          return {
            source,
            translation: result.translation,
            status: 'translated',
            cached: false,
            entryStatus: 'machine',
            model: result.model,
            fallback: Boolean(result.usedFallback),
          }
        } catch (error) {
          this.tm.stats.failures = (this.tm.stats.failures || 0) + 1
          this._recordError(source, error)
          return { source, status: 'error', error: errorText(error), cached: false }
        }
      })
    } catch (error) {
      this._recordError(source, error)
      return { source, status: 'error', error: errorText(error), cached: false }
    }
  }

  /** Translate a batch; input order is preserved and duplicates are collapsed. */
  async translateBatch(strings, { lang = this.config.targetLang } = {}) {
    if (!Array.isArray(strings)) throw new TypeError('strings должен быть массивом строк')
    if (strings.length > 256) throw new TypeError('слишком много строк за один запрос (максимум 256)')
    const unique = []
    const seen = new Set()
    for (const item of strings) {
      if (typeof item !== 'string') continue
      const source = normalizeSource(item)
      if (!source || seen.has(source)) continue
      seen.add(source)
      unique.push(source)
    }
    const results = []
    for (const source of unique) results.push(await this.translateOne(source, { lang }))
    return results
  }

  async catalog({ lang = this.config.targetLang } = {}) {
    return {
      ok: true,
      targetLang: lang,
      seedVersion: this.tm.seedVersion,
      updatedAt: this.tm.updatedAt,
      entries: this.tm.list({ targetLang: lang }).map((entry) => ({
        key: makeKey(entry.source, entry.targetLang),
        source: entry.source,
        translation: entry.translation,
        status: entry.status,
        origin: entry.origin,
        model: entry.model,
        updatedAt: entry.updatedAt,
      })),
    }
  }

  /** Pin a manual translation. Pinned entries are never overwritten by the model. */
  async override({ source, translation, lang = this.config.targetLang } = {}) {
    const norm = normalizeSource(source)
    const value = String(translation ?? '').trim()
    if (!norm) throw new TranslationError('Пустой исходный текст', { code: 'invalid_request' })
    if (!value) throw new TranslationError('Пустой перевод', { code: 'invalid_request' })
    if (norm.length > this.config.maxStringChars) throw new TranslationError('Исходный текст слишком длинный', { code: 'invalid_request' })
    if (value.length > this.config.maxStringChars * 2) throw new TranslationError('Перевод слишком длинный', { code: 'invalid_request' })
    return this._enqueue(async () => {
      const entry = this.tm.setManual(norm, value, { targetLang: lang, origin: 'user' })
      await this._safeSave()
      this.recentErrors = this.recentErrors.filter((item) => item.source !== norm)
      return { ...entry, key: makeKey(norm, lang) }
    })
  }

  /**
   * Forget machine translations so the next request translates again.
   * Manual/curated entries are kept unless includeManual is true.
   */
  async retry({ source, all = false, includeManual = false, lang = this.config.targetLang } = {}) {
    return this._enqueue(async () => {
      let removed = 0
      if (source !== undefined) {
        const norm = normalizeSource(source)
        const existing = this.tm.get(norm, { targetLang: lang })
        if (!existing) return { ok: true, removed: 0, reason: 'not_found' }
        if (existing.status === 'manual' && !includeManual) return { ok: true, removed: 0, skipped: 'pinned' }
        this.tm.delete(norm, { targetLang: lang })
        removed = 1
        this.recentErrors = this.recentErrors.filter((item) => item.source !== norm)
      } else if (all) {
        for (const entry of [...this.tm.entries.values()]) {
          if (entry.targetLang !== lang) continue
          if (entry.status === 'manual' && !includeManual) continue
          this.tm.entries.delete(makeKey(entry.source, entry.targetLang))
          removed++
        }
        this.recentErrors = []
      } else {
        for (const item of [...this.recentErrors]) {
          const norm = normalizeSource(item.source)
          const existing = this.tm.get(norm, { targetLang: lang })
          if (!existing) continue
          if (existing.status === 'manual') continue
          this.tm.delete(norm, { targetLang: lang })
          removed++
        }
        this.recentErrors = []
      }
      if (removed > 0) {
        this.tm.stats.retries = (this.tm.stats.retries || 0) + removed
        await this._safeSave()
      }
      return { ok: true, removed }
    })
  }

  /** Wait for queued work and pending disk writes (used by status and tests). */
  async settle() {
    await this._tail
    if (this.tm?._writeChain) await this.tm._writeChain
  }

  async status() {
    const ollama = await this.client.probe()
    await this.settle()
    return {
      ok: true,
      plugin: { name: PLUGIN_ID, version: PLUGIN_VERSION },
      config: {
        ...publicConfig(this.config),
        primaryAvailable: ollama.primaryAvailable,
        fallbackAvailable: ollama.fallbackAvailable,
      },
      ollama: {
        reachable: ollama.reachable,
        error: ollama.error || null,
        models: ollama.models,
        primaryAvailable: ollama.primaryAvailable,
        fallbackAvailable: ollama.fallbackAvailable,
      },
      memory: this.tm.summary(),
      queue: { busy: this._busy > 0, pending: this._pending },
      lastError: this.recentErrors[0]?.error || null,
      recentErrors: [...this.recentErrors],
    }
  }
}

/** Build a self-contained service from normalized config. */
export function createService(config, { fetchImpl, logger = console, seeds } = {}) {
  const tm = new TranslationMemory({
    filePath: path.join(config.dataDir, 'translations.json'),
    targetLang: config.targetLang,
    logger,
    seeds: seeds === undefined ? SEED_ENTRIES : seeds,
  })
  const client = new OllamaClient({ ...config, fetchImpl, logger })
  return new TranslatorService({ config, tm, client, logger })
}
