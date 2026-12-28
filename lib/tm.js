/**
 * Persistent translation memory.
 *
 * Keys are SHA-256 over (target language, NFC-normalized, trimmed source
 * text), so a plugin update that leaves a string untouched hits the same
 * entry and never calls the model again. Changed or new strings get a new
 * key and are translated; entries of removed strings stay for later reuse.
 *
 * The file is written atomically (temp file + rename). The previous valid
 * version is kept as `.bak` and is used automatically if the main file is
 * missing or corrupted.
 */
import fs from 'node:fs/promises'
import fssync from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { SEED_VERSION } from './seed.js'

export const SCHEMA_VERSION = 1
export const ENTRY_STATUS = Object.freeze(['machine', 'manual'])
export const STAT_KEYS = Object.freeze(['hits', 'misses', 'primaryCalls', 'fallbackCalls', 'modelCalls', 'failures', 'overrides', 'retries'])

export function normalizeSource(text) {
  return String(text ?? '').normalize('NFC').replace(/\r\n?/g, '\n').trim()
}

export function makeKey(source, targetLang = 'ru') {
  return crypto.createHash('sha256').update(String(targetLang)).update('\0').update(normalizeSource(source)).digest('hex')
}

export function emptyStats() {
  const stats = {}
  for (const key of STAT_KEYS) stats[key] = 0
  return stats
}

function cleanStats(raw) {
  const stats = emptyStats()
  if (raw && typeof raw === 'object') {
    for (const key of STAT_KEYS) {
      const n = Number(raw[key])
      if (Number.isFinite(n) && n >= 0) stats[key] = Math.floor(n)
    }
  }
  return stats
}

export class TranslationMemory {
  constructor({ filePath, targetLang = 'ru', logger = console, seeds = [] }) {
    if (!filePath) throw new Error('TranslationMemory: filePath is required')
    this.filePath = path.resolve(filePath)
    this.backupPath = this.filePath + '.bak'
    this.targetLang = targetLang
    this.logger = logger
    this.seeds = Array.isArray(seeds) ? seeds : []
    this.entries = new Map()
    this.stats = emptyStats()
    this.source = 'empty'
    this.recoveredFromBackup = false
    this.loadedAt = null
    this.updatedAt = null
    this.seedVersion = 0
    this.lastSaveError = null
    this._skipBackupOnce = false
    this._writeChain = Promise.resolve()
    this._tmpSeq = 0
  }

  _validate(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return 'not an object'
    if (data.schemaVersion !== SCHEMA_VERSION) return 'unsupported schemaVersion ' + String(data.schemaVersion)
    if (!data.entries || typeof data.entries !== 'object' || Array.isArray(data.entries)) return 'entries is not an object'
    return null
  }

  _adopt(data) {
    this.entries = new Map()
    this.stats = cleanStats(data.stats)
    this.updatedAt = typeof data.updatedAt === 'string' ? data.updatedAt : null
    this.seedVersion = Number.isFinite(Number(data.seedVersion)) ? Number(data.seedVersion) : 0
    let skipped = 0
    for (const [key, raw] of Object.entries(data.entries)) {
      if (!raw || typeof raw !== 'object') { skipped++; continue }
      const source = typeof raw.source === 'string' ? normalizeSource(raw.source) : ''
      const translation = typeof raw.translation === 'string' ? raw.translation.trim() : ''
      const lang = typeof raw.targetLang === 'string' ? raw.targetLang : ''
      if (!source || !translation || !lang) { skipped++; continue }
      if (!ENTRY_STATUS.includes(raw.status)) { skipped++; continue }
      if (makeKey(source, lang) !== key) { skipped++; continue }
      const origin = raw.origin === 'seed' || raw.origin === 'user' ? raw.origin : null
      this.entries.set(key, {
        source,
        translation,
        targetLang: lang,
        status: raw.status,
        origin,
        model: typeof raw.model === 'string' ? raw.model : raw.status === 'manual' ? 'manual' : '',
        createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
        hits: Number.isFinite(Number(raw.hits)) ? Math.max(0, Math.floor(Number(raw.hits))) : 0,
      })
    }
    this.skippedOnLoad = skipped
  }

  async _readCandidate(file) {
    let text
    try {
      text = await fs.readFile(file, 'utf8')
    } catch (error) {
      return { exists: error?.code !== 'ENOENT', ok: false, error: error?.code || String(error) }
    }
    let data
    try { data = JSON.parse(text) } catch (error) { return { exists: true, ok: false, error: 'invalid JSON: ' + error.message } }
    const problem = this._validate(data)
    if (problem) return { exists: true, ok: false, error: problem }
    return { exists: true, ok: true, data }
  }

  /** Load from disk, falling back to .bak, then merge curated seeds. */
  async load() {
    const now = new Date().toISOString()
    this.loadedAt = now
    this.recoveredFromBackup = false
    const main = await this._readCandidate(this.filePath)
    let needSave = false
    if (main.ok) {
      this._adopt(main.data)
      this.source = 'main'
    } else {
      if (main.exists) this.logger.warn?.('[dsh-auto-translator] translations.json повреждён (' + main.error + '), пробую .bak')
      const backup = await this._readCandidate(this.backupPath)
      if (backup.ok) {
        this._adopt(backup.data)
        this.source = 'backup'
        this.recoveredFromBackup = true
        this._skipBackupOnce = true
        needSave = true
        this.logger.warn?.('[dsh-auto-translator] память переводов восстановлена из translations.json.bak')
      } else {
        this.entries = new Map()
        this.stats = emptyStats()
        this.source = 'empty'
        if (main.exists || backup.exists) this.logger.warn?.('[dsh-auto-translator] память переводов не прочитана (main: ' + (main.error || 'ok') + ', bak: ' + (backup.error || 'ok') + '), начинаю с чистой')
      }
    }
    const seedsChanged = this._applySeeds()
    if (needSave || seedsChanged) {
      try { await this.save() } catch (error) { this.logger.warn?.('[dsh-auto-translator] не удалось сохранить память после загрузки: ' + error.message) }
    }
    return {
      source: this.source,
      recoveredFromBackup: this.recoveredFromBackup,
      entries: this.entries.size,
      seedsChanged,
      skipped: this.skippedOnLoad || 0,
    }
  }

  _applySeeds() {
    if (!this.seeds.length) return false
    if (this.seedVersion >= SEED_VERSION && this.source === 'main') {
      // Still make sure curated entries exist if the file was edited by hand.
    }
    let changed = false
    const now = new Date().toISOString()
    for (const seed of this.seeds) {
      const source = normalizeSource(seed?.source)
      const translation = String(seed?.translation ?? '').trim()
      if (!source || !translation) continue
      const key = makeKey(source, this.targetLang)
      const existing = this.entries.get(key)
      if (existing && existing.status === 'manual' && existing.origin === 'user') continue
      if (existing && existing.status === 'manual' && existing.origin === 'seed' && existing.translation === translation) continue
      if (existing && existing.status === 'machine' && existing.translation === translation) {
        // A machine result already equals the curated one: pin it without changing text.
        this.entries.set(key, { ...existing, status: 'manual', origin: 'seed', model: 'seed', updatedAt: now })
        changed = true
        continue
      }
      this.entries.set(key, {
        source,
        translation,
        targetLang: this.targetLang,
        status: 'manual',
        origin: 'seed',
        model: 'seed',
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        hits: existing?.hits || 0,
      })
      changed = true
    }
    const nextVersion = Math.max(this.seedVersion, SEED_VERSION)
    if (this.seedVersion !== nextVersion) { this.seedVersion = nextVersion; changed = true }
    return changed
  }

  /** Snapshot the current state; queued writes keep their own snapshot. */
  _snapshot() {
    const entries = {}
    for (const [key, entry] of this.entries) entries[key] = entry
    return JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      targetLang: this.targetLang,
      seedVersion: this.seedVersion,
      updatedAt: this.updatedAt || new Date().toISOString(),
      stats: this.stats,
      entries,
    }, null, 2)
  }

  async _write(text) {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })
    const tmp = this.filePath + '.' + process.pid + '.' + (++this._tmpSeq) + '.tmp'
    try {
      if (!this._skipBackupOnce && fssync.existsSync(this.filePath)) {
        try { await fs.copyFile(this.filePath, this.backupPath) } catch (error) { if (error?.code !== 'ENOENT') throw error }
      }
      await fs.writeFile(tmp, text, 'utf8')
      await fs.rename(tmp, this.filePath)
      // Keep the backup at the latest committed state as well; if this copy is
      // interrupted the pre-write copy above is still a valid previous state.
      try { await fs.copyFile(this.filePath, this.backupPath) } catch {}
      this._skipBackupOnce = false
      this.lastSaveError = null
    } catch (error) {
      try { await fs.unlink(tmp) } catch {}
      this.lastSaveError = String(error?.message || error)
      throw error
    }
  }

  /** Persist atomically; writes are serialized. */
  save() {
    this.updatedAt = new Date().toISOString()
    const text = this._snapshot()
    const p = this._writeChain.then(() => this._write(text))
    this._writeChain = p.catch(() => {})
    return p
  }

  /** Look up a translation and count a hit; returns the live entry or undefined. */
  lookup(source, { targetLang = this.targetLang, count = true } = {}) {
    const key = makeKey(source, targetLang)
    const entry = this.entries.get(key)
    if (!entry) return undefined
    if (count) {
      entry.hits = (entry.hits || 0) + 1
      this.stats.hits = (this.stats.hits || 0) + 1
    }
    return entry
  }

  get(source, { targetLang = this.targetLang } = {}) {
    return this.entries.get(makeKey(source, targetLang))
  }

  /** Store a machine translation unless a manual/curated entry exists. */
  setMachine(source, translation, { targetLang = this.targetLang, model = '' } = {}) {
    const norm = normalizeSource(source)
    const value = String(translation ?? '').trim()
    if (!norm || !value) return null
    const key = makeKey(norm, targetLang)
    const existing = this.entries.get(key)
    if (existing && existing.status === 'manual') return null
    const now = new Date().toISOString()
    const entry = {
      source: norm,
      translation: value,
      targetLang,
      status: 'machine',
      origin: null,
      model: String(model || ''),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      hits: existing?.hits || 0,
    }
    this.entries.set(key, entry)
    return entry
  }

  /** Store a pinned manual translation (user override or seed). */
  setManual(source, translation, { targetLang = this.targetLang, origin = 'user', countOverride = true } = {}) {
    const norm = normalizeSource(source)
    const value = String(translation ?? '').trim()
    if (!norm) throw new Error('Пустой исходный текст')
    if (!value) throw new Error('Пустой перевод')
    const key = makeKey(norm, targetLang)
    const existing = this.entries.get(key)
    const now = new Date().toISOString()
    const entry = {
      source: norm,
      translation: value,
      targetLang,
      status: 'manual',
      origin: origin === 'seed' ? 'seed' : 'user',
      model: origin === 'seed' ? 'seed' : 'manual',
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      hits: existing?.hits || 0,
    }
    this.entries.set(key, entry)
    if (countOverride && entry.origin === 'user') this.stats.overrides = (this.stats.overrides || 0) + 1
    return entry
  }

  /** Remove one entry (used by retry). Returns true when something was removed. */
  delete(source, { targetLang = this.targetLang } = {}) {
    return this.entries.delete(makeKey(source, targetLang))
  }

  list({ targetLang = this.targetLang } = {}) {
    const out = []
    for (const entry of this.entries.values()) if (!targetLang || entry.targetLang === targetLang) out.push(entry)
    return out
  }

  summary() {
    let manual = 0, machine = 0, seeds = 0, userPinned = 0
    for (const entry of this.entries.values()) {
      if (entry.status === 'manual') {
        manual++
        if (entry.origin === 'seed') seeds++
        else { userPinned++; }
      } else machine++
    }
    return {
      file: this.filePath,
      backupFile: this.backupPath,
      source: this.source,
      recoveredFromBackup: this.recoveredFromBackup,
      seedVersion: this.seedVersion,
      schemaVersion: SCHEMA_VERSION,
      targetLang: this.targetLang,
      updatedAt: this.updatedAt,
      total: this.entries.size,
      manual,
      machine,
      seeds,
      userPinned,
      stats: { ...this.stats },
      lastSaveError: this.lastSaveError,
    }
  }
}
