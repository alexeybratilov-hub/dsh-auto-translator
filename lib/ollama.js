/**
 * Local Ollama adapter for the automatic translator.
 *
 * Primary: HY-MT1.5-1.8B-GGUF. The GGUF chat template that Ollama generates
 * for this model is broken, so the adapter sends the model card's raw
 * template through /api/generate (raw: true), which was verified against the
 * installed model. Fallback: a general chat model (Qwen3.8-9B) through
 * /api/chat with a strict "only the translation" system prompt.
 *
 * Only the configured loopback endpoint is ever contacted.
 */

import { glossaryFor } from './glossary.js'

export const HAN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{2EBEF}]/u
export const CYRILLIC_RE = /[\u0400-\u04FF]/

const HY_BEGIN = '<\uff5chy_begin\u2581of\u2581sentence\uff5c>'
const HY_USER = '<\uff5chy_User\uff5c>'
const HY_ASSISTANT = '<\uff5chy_Assistant\uff5c>'

const HUNYUAN_INSTRUCTION = '\u5c06\u4ee5\u4e0b\u6587\u672c\u7ffb\u8bd1\u4e3a\u4fc4\u8bed\uff0c\u6ce8\u610f\u53ea\u9700\u8981\u8f93\u51fa\u7ffb\u8bd1\u540e\u7684\u7ed3\u679c\uff0c\u4e0d\u8981\u989d\u5916\u89e3\u91ca\uff1a'

export const GENERIC_SYSTEM_PROMPT = [
  'You are a professional software localizer translating user-interface text into Russian.',
  'The input is Simplified Chinese or mixed Chinese and English (plug-in names, brands, UI labels, descriptions).',
  'Return one concise, natural Russian UI string. Never add explanations, notes, transliterations, alternatives or surrounding quotes.',
  'Preserve brand names, product names, placeholders such as {name}, {{count}}, %s, %1$s, <tag>, ${variable}, emoji, punctuation and line breaks.',
  'Output only the translation.',
].join(' ')

export class TranslationError extends Error {
  constructor(message, { code = 'translation_failed', attempts = [] } = {}) {
    super(message)
    this.name = 'TranslationError'
    this.code = code
    this.attempts = attempts
  }
}

export function hasHan(text) {
  return HAN_RE.test(String(text ?? ''))
}

export function isHunyuanModel(name) {
  return /hy[_-]?mt|hunyuan/i.test(String(name ?? ''))
}

/**
 * Raw prompt from the HY-MT1.5 model card. When the source contains known UI
 * terminology, the documented terminology-intervention block is prepended:
 *   参考下面的翻译：
 *   {source_term} 翻译成 {target_term}
 */
export function buildHunyuanPrompt(source) {
  const text = String(source)
  const terms = glossaryFor(text)
  let body = ''
  if (terms.length > 0) {
    body += '\u53c2\u8003\u4e0b\u9762\u7684\u7ffb\u8bd1\uff1a\n'
      + terms.map((term) => term.source + ' \u7ffb\u8bd1\u6210 ' + term.target).join('\n')
      + '\n\n'
  }
  body += HUNYUAN_INSTRUCTION + '\n\n' + text
  return HY_BEGIN + HY_USER + body + HY_ASSISTANT
}

export function stripReasoning(raw) {
  let text = String(raw ?? '')
  text = text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '')
  if (/<\/think>/i.test(text)) text = text.replace(/^[\s\S]*?<\/think>\s*/i, '')
  // Only special tokens such as <｜hy_Assistant｜> or <|im_end|>; ordinary HTML tags like <b> must survive.
  text = text.replace(/<[｜|][^<>]*[｜|]>/g, ' ')
  return text.trim()
}

/** Placeholders that must survive translation byte-for-byte. */
export function extractPlaceholders(source) {
  const text = String(source ?? '')
  const patterns = [
    /\{\{[^{}]+\}\}/g,
    /\$\{[^{}]+\}/g,
    /\{[A-Za-z_][A-Za-z0-9_.-]*\}/g,
    /%(?:\d+\$)?[sdif@]/g,
    /<\/?[A-Za-z][^<>]*>/g,
  ]
  const found = new Set()
  for (const re of patterns) {
    for (const m of text.matchAll(re)) found.add(m[0])
  }
  return [...found]
}

/**
 * Validate a model answer before it may enter the translation memory.
 * @returns {{ok: boolean, translation?: string, reason?: string}}
 */
export function validateTranslation(source, raw, { targetLang = 'ru' } = {}) {
  const src = String(source ?? '').trim()
  let text = stripReasoning(raw)
  if (!text) return { ok: false, reason: 'пустой ответ модели' }
  // UI labels are normally written without a trailing full stop; some models add one.
  if (!/[.。\uFF01!\uFF1F?;；:：…]$/.test(src)) text = text.replace(/[.。]$/, '').trim()
  if (!text) return { ok: false, reason: 'пустой ответ модели' }
  if (text === src) return { ok: false, reason: 'модель вернула исходный текст' }
  if (text.length > Math.max(400, src.length * 12 + 200)) return { ok: false, reason: 'ответ слишком длинный' }
  if (hasHan(text)) return { ok: false, reason: 'в ответе остался китайский текст' }
  if (targetLang === 'ru' && !CYRILLIC_RE.test(text)) return { ok: false, reason: 'ответ не на русском' }
  for (const token of extractPlaceholders(src)) {
    if (!text.includes(token)) return { ok: false, reason: 'потерян плейсхолдер ' + token }
  }
  return { ok: true, translation: text }
}

function safeError(error) {
  const message = String(error?.message || error || 'unknown error')
  return message.replace(/\s+/g, ' ').slice(0, 300)
}

export class OllamaClient {
  constructor(options = {}) {
    this.baseUrl = String(options.baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '')
    this.primaryModel = options.primaryModel || ''
    this.fallbackModel = options.fallbackModel || ''
    this.targetLang = options.targetLang || 'ru'
    this.requestTimeoutMs = options.requestTimeoutMs || 120000
    this.fallbackTimeoutMs = options.fallbackTimeoutMs || 240000
    this.numCtx = options.numCtx || 8192
    this.fallbackNumCtx = options.fallbackNumCtx || 4096
    this.keepAlive = options.keepAlive || '10m'
    this.fetchImpl = options.fetchImpl || globalThis.fetch
    this.logger = options.logger || console
    this._tagsCache = null
  }

  async _request(pathname, { method = 'POST', body, timeoutMs = this.requestTimeoutMs } = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await this.fetchImpl(this.baseUrl + pathname, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
      const raw = await response.text()
      if (!response.ok) throw new Error('HTTP ' + response.status + ' от ' + pathname + ': ' + raw.slice(0, 180).replace(/\s+/g, ' '))
      let data
      try { data = JSON.parse(raw) } catch { throw new Error('некорректный JSON от ' + pathname) }
      if (data && typeof data === 'object' && data.error) throw new Error(String(data.error).slice(0, 240))
      return data
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error('таймаут ' + timeoutMs + ' мс (' + pathname + ')')
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  async _tags(force = false) {
    const now = Date.now()
    if (!force && this._tagsCache && now - this._tagsCache.at < 5000) return this._tagsCache.models
    const data = await this._request('/api/tags', { method: 'GET', timeoutMs: Math.min(5000, this.requestTimeoutMs) })
    const models = Array.isArray(data?.models) ? data.models : []
    this._tagsCache = { at: now, models }
    return models
  }

  modelAvailable(model, tags) {
    if (!model) return false
    return tags.some((m) => m && (m.name === model || m.model === model || m.name === model + ':latest' || model === String(m.name || '').replace(/:latest$/, '')))
  }

  async probe() {
    try {
      const tags = await this._tags(true)
      return {
        reachable: true,
        models: tags.map((m) => ({ name: m.name, model: m.model, size: m.size ?? null, modifiedAt: m.modified_at ?? null })),
        primaryAvailable: this.modelAvailable(this.primaryModel, tags),
        fallbackAvailable: this.modelAvailable(this.fallbackModel, tags),
      }
    } catch (error) {
      return { reachable: false, error: safeError(error), models: [], primaryAvailable: false, fallbackAvailable: false }
    }
  }

  async listModels() {
    const tags = await this._tags(true)
    return tags.map((m) => ({ name: m.name, model: m.model, size: m.size ?? m.size, modifiedAt: m.modified_at ?? null }))
  }

  async _callHunyuan(model, source) {
    const numPredict = Math.min(2048, Math.max(96, source.length * 4 + 48))
    const data = await this._request('/api/generate', {
      timeoutMs: this.requestTimeoutMs,
      body: {
        model,
        prompt: buildHunyuanPrompt(source),
        raw: true,
        stream: false,
        keep_alive: this.keepAlive,
        options: {
          temperature: 0.7,
          top_k: 20,
          top_p: 0.6,
          repeat_penalty: 1.05,
          num_predict: numPredict,
          num_ctx: this.numCtx,
        },
      },
    })
    const verdict = validateTranslation(source, data?.response, { targetLang: this.targetLang })
    if (!verdict.ok) throw new Error('HY-MT: ' + verdict.reason)
    return verdict.translation
  }

  async _callGeneric(model, source) {
    const numPredict = Math.min(2048, Math.max(128, source.length * 4 + 64))
    const body = {
      model,
      messages: [
        { role: 'system', content: GENERIC_SYSTEM_PROMPT },
        { role: 'user', content: source },
      ],
      stream: false,
      think: false,
      keep_alive: this.keepAlive,
      options: { temperature: 0, top_p: 0.9, num_predict: numPredict, num_ctx: this.fallbackNumCtx },
    }
    const data = await this._request('/api/chat', { timeoutMs: this.fallbackTimeoutMs, body })
    const verdict = validateTranslation(source, data?.message?.content, { targetLang: this.targetLang })
    if (!verdict.ok) throw new Error('резервная модель: ' + verdict.reason)
    return verdict.translation
  }

  /**
   * Translate one normalized source string. Tries the primary model first and
   * the fallback only when the primary is missing, times out or produces an
   * invalid answer. Throws TranslationError when every configured model fails.
   */
  async translate(source) {
    const src = String(source ?? '').trim()
    if (!src) throw new TranslationError('Пустая строка', { code: 'empty_source' })
    let tags
    try {
      tags = await this._tags()
    } catch (error) {
      throw new TranslationError('Локальная Ollama недоступна по ' + this.baseUrl + ': ' + safeError(error), { code: 'ollama_unreachable' })
    }
    const attempts = []
    const primaryReady = this.modelAvailable(this.primaryModel, tags)
    const fallbackReady = this.fallbackModel && this.modelAvailable(this.fallbackModel, tags)
    if (!primaryReady && !fallbackReady) {
      throw new TranslationError('В Ollama не найдена ни основная (' + this.primaryModel + '), ни резервная (' + (this.fallbackModel || 'не задана') + ') модель', { code: 'no_model', attempts })
    }
    if (primaryReady) {
      try {
        const translation = await this._callHunyuan(this.primaryModel, src)
        return { translation, model: this.primaryModel, usedFallback: false }
      } catch (error) {
        attempts.push('primary: ' + safeError(error))
        this.logger.warn?.('[dsh-auto-translator] основная модель не справилась: ' + safeError(error))
      }
    } else {
      attempts.push('primary: модель не установлена (' + this.primaryModel + ')')
    }
    if (fallbackReady) {
      try {
        const translation = await this._callGeneric(this.fallbackModel, src)
        return { translation, model: this.fallbackModel, usedFallback: true }
      } catch (error) {
        attempts.push('fallback: ' + safeError(error))
        this.logger.warn?.('[dsh-auto-translator] резервная модель не справилась: ' + safeError(error))
      }
    } else if (this.fallbackModel) {
      attempts.push('fallback: модель не установлена (' + this.fallbackModel + ')')
    }
    throw new TranslationError('Не удалось перевести строку: ' + attempts.join('; '), { code: 'translation_failed', attempts })
  }
}
