/**
 * dsh-auto-translator — host half.
 *
 * Exposes the local translation API used by the browser half:
 *   GET  /dsh-auto-translator/api/status    health, models, memory statistics
 *   GET  /dsh-auto-translator/api/catalog   full translation memory for the target language
 *   POST /dsh-auto-translator/api/translate { strings: [...] } -> results per unique string
 *   POST /dsh-auto-translator/api/override  { source, translation } -> pinned manual entry
 *   POST /dsh-auto-translator/api/retry     { source? | all? | includeManual? } -> forget machine entries
 *
 * Persistence lives outside the plugin in ~/.dsh/plugin-data/dsh-auto-translator,
 * so updating or reinstalling the plugin keeps every translation. The only
 * network target is the configured loopback Ollama endpoint.
 */
import { normalizeConfig, PLUGIN_ID, PLUGIN_VERSION } from './lib/config.js'
import { createService } from './lib/service.js'
import { TranslationError } from './lib/ollama.js'

export const name = PLUGIN_ID
export const inject = ['webServer']
export const VERSION = PLUGIN_VERSION

const API = '/dsh-auto-translator/api/'
const MAX_BODY_BYTES = 256 * 1024

function sendJson(res, status, payload) {
  if (res.headersSent) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        const error = new Error('Слишком большое тело запроса')
        error.status = 413
        reject(error)
        req.destroy()
      } else chunks.push(chunk)
    })
    req.on('end', () => {
      if (!chunks.length) return resolve({})
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          const error = new Error('Ожидался JSON-объект')
          error.status = 400
          return reject(error)
        }
        resolve(value)
      } catch {
        const error = new Error('Некорректный JSON')
        error.status = 400
        reject(error)
      }
    })
    req.on('error', (error) => reject(error))
  })
}

function publicError(error) {
  const message = String(error?.message || error || 'internal error')
    .replace(/\s+/g, ' ')
    .slice(0, 800)
  return message || 'internal error'
}

export function apply(ctx, rawConfig = {}) {
  let logger = console
  try { if (ctx?.logger && typeof ctx.logger.warn === 'function') logger = ctx.logger } catch {}
  let config = null
  let service = null
  let configError = null
  try {
    config = normalizeConfig(rawConfig)
    service = createService(config, { logger })
  } catch (error) {
    configError = publicError(error)
    logger.warn?.('[dsh-auto-translator] конфигурация отклонена: ' + configError)
  }
  const ready = service
    ? service.init().then((info) => {
        logger.info?.('[dsh-auto-translator] память переводов: ' + info.entries + ' записей (источник: ' + info.source + ')')
        return info
      }).catch((error) => {
        logger.warn?.('[dsh-auto-translator] ошибка инициализации: ' + publicError(error))
        return null
      })
    : Promise.resolve(null)

  const routes = {
    status: {
      method: 'GET',
      handler: async (req, res) => sendJson(res, 200, await service.status()),
    },
    catalog: {
      method: 'GET',
      handler: async (req, res) => sendJson(res, 200, await service.catalog()),
    },
    translate: {
      method: 'POST',
      handler: async (req, res) => {
        const body = await readJsonBody(req)
        if (!Array.isArray(body.strings)) {
          const error = new Error('Поле strings должно быть массивом строк')
          error.status = 400
          throw error
        }
        const results = await service.translateBatch(body.strings.filter((item) => typeof item === 'string'))
        sendJson(res, 200, { ok: true, targetLang: config.targetLang, results, stats: { ...service.tm.stats } })
      },
    },
    override: {
      method: 'POST',
      handler: async (req, res) => {
        const body = await readJsonBody(req)
        const entry = await service.override({ source: body.source, translation: body.translation })
        sendJson(res, 200, { ok: true, entry })
      },
    },
    retry: {
      method: 'POST',
      handler: async (req, res) => {
        const body = await readJsonBody(req)
        const result = await service.retry({ source: body.source, all: Boolean(body.all), includeManual: Boolean(body.includeManual) })
        sendJson(res, 200, result)
      },
    },
  }

  for (const [key, route] of Object.entries(routes)) {
    const dispose = ctx.webServer.register({
      kind: 'exact',
      path: API + key,
      handler: async (req, res, peer) => {
        if (req.method !== route.method && !(route.method === 'GET' && req.method === 'HEAD')) {
          return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        }
        if (configError) return sendJson(res, 503, { ok: false, error: 'Конфигурация переводчика отклонена: ' + configError })
        await ready
        try {
          await route.handler(req, res, peer)
        } catch (error) {
          const status = Number(error?.status) || (error instanceof TranslationError && error.code === 'invalid_request' ? 400 : 500)
          if (status >= 500) logger.warn?.('[dsh-auto-translator] ' + key + ': ' + publicError(error))
          sendJson(res, status, { ok: false, error: publicError(error) })
        }
      },
    })
    if (typeof ctx.effect === 'function') ctx.effect(() => dispose, 'dsh-auto-translator: ' + key + ' route')
    else ctx.on?.('dispose', dispose)
  }
  logger.info?.('[dsh-auto-translator] v' + VERSION + ' готов: ' + (service ? service.config.baseUrl : 'конфигурация недоступна'))
}
