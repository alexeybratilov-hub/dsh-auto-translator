/**
 * Configuration of the automatic translator plugin. The translator never talks
 * to cloud providers: the Ollama endpoint must be a loopback URL.
 */
import os from 'node:os'
import path from 'node:path'

export const PLUGIN_ID = 'dsh-auto-translator'
export const PLUGIN_VERSION = '1.0.0'
export const DEFAULT_BASE_URL = 'http://127.0.0.1:11434'
export const DEFAULT_PRIMARY_MODEL = 'hf.co/tencent/HY-MT1.5-1.8B-GGUF:Q8_0'
export const DEFAULT_FALLBACK_MODEL = 'hf.co/empero-ai/Qwen3.8-9B-Distill-GGUF:Qwen3.8-9B-Q4_K_M.gguf'
export const DEFAULT_TARGET_LANG = 'ru'
export const DEFAULT_REQUEST_TIMEOUT_MS = 120_000
export const DEFAULT_FALLBACK_TIMEOUT_MS = 360_000
export const DEFAULT_MAX_STRING_CHARS = 4000
export const DEFAULT_CLIENT_BATCH_SIZE = 3

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/** True only for a plain-HTTP loopback URL (the local Ollama daemon). */
export function isLoopbackUrl(raw) {
  let url
  try { url = new URL(String(raw)) } catch { return false }
  if (url.protocol !== 'http:') return false
  if (url.username || url.password) return false
  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return false
  return true
}

export function defaultDataDir() {
  return path.join(os.homedir(), '.dsh', 'plugin-data', PLUGIN_ID)
}

function intInRange(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

/**
 * Merge user config over defaults and reject anything that could leave the
 * machine. Throws an Error with a user-readable message on invalid config.
 */
export function normalizeConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const baseUrl = String(input.baseUrl ?? DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
  if (!isLoopbackUrl(baseUrl)) {
    throw new Error('baseUrl должен быть локальным HTTP-адресом Ollama (127.0.0.1 / localhost / ::1); облачные адреса запрещены: ' + baseUrl)
  }
  const primaryModel = String(input.primaryModel ?? DEFAULT_PRIMARY_MODEL).trim() || DEFAULT_PRIMARY_MODEL
  const fallbackModel = String(input.fallbackModel ?? DEFAULT_FALLBACK_MODEL).trim()
  const targetLang = String(input.targetLang ?? DEFAULT_TARGET_LANG).trim().toLowerCase() || DEFAULT_TARGET_LANG
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/.test(targetLang)) throw new Error('targetLang должен быть кодом языка, например ru')
  if (targetLang !== 'ru') throw new Error('Пока поддерживается только русский язык перевода (targetLang: ru)')
  return Object.freeze({
    baseUrl,
    primaryModel,
    fallbackModel: fallbackModel && fallbackModel !== primaryModel ? fallbackModel : '',
    targetLang,
    requestTimeoutMs: intInRange(input.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS, 1000, 600_000),
    fallbackTimeoutMs: intInRange(input.fallbackTimeoutMs, DEFAULT_FALLBACK_TIMEOUT_MS, 1000, 900_000),
    maxStringChars: intInRange(input.maxStringChars, DEFAULT_MAX_STRING_CHARS, 32, 20_000),
    clientBatchSize: intInRange(input.clientBatchSize, DEFAULT_CLIENT_BATCH_SIZE, 1, 16),
    numCtx: intInRange(input.numCtx, 8192, 1024, 32_768),
    fallbackNumCtx: intInRange(input.fallbackNumCtx, 4096, 1024, 32_768),
    keepAlive: typeof input.keepAlive === 'string' && input.keepAlive.trim() ? input.keepAlive.trim() : '10m',
    dataDir: input.dataDir ? path.resolve(String(input.dataDir)) : defaultDataDir(),
  })
}

/** Public, secret-free view of the config for /status. */
export function publicConfig(config) {
  return {
    baseUrl: config.baseUrl,
    primaryModel: config.primaryModel,
    fallbackModel: config.fallbackModel || null,
    targetLang: config.targetLang,
    requestTimeoutMs: config.requestTimeoutMs,
    fallbackTimeoutMs: config.fallbackTimeoutMs,
    maxStringChars: config.maxStringChars,
    clientBatchSize: config.clientBatchSize,
    numCtx: config.numCtx,
    fallbackNumCtx: config.fallbackNumCtx,
  }
}
