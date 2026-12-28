#!/usr/bin/env node
/**
 * CLI companion of the dsh-auto-translator plugin. It uses the same local
 * translation memory file and the same loopback Ollama adapter as the plugin,
 * so translations made here are immediately available in the UI and vice versa.
 *
 * Usage:
 *   node scripts/translator.mjs status
 *   node scripts/translator.mjs models
 *   node scripts/translator.mjs translate "插件设置"
 *   node scripts/translator.mjs override "插件设置" "Настройки плагинов"
 *   node scripts/translator.mjs retry [исходная строка] [--all] [--include-manual]
 *   node scripts/translator.mjs list [подстрока]
 *   node scripts/translator.mjs export <файл.json>
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeConfig } from '../lib/config.js'
import { createService } from '../lib/service.js'
import { makeKey, normalizeSource } from '../lib/tm.js'

const argv = process.argv.slice(2)
const flags = new Set(argv.filter((arg) => arg.startsWith('--')))
const args = argv.filter((arg) => !arg.startsWith('--'))
const command = args.shift() || 'help'

async function main() {
  const config = normalizeConfig({})
  const quiet = { info() {}, warn: (...a) => console.error('[warn]', ...a) }
  const service = createService(config, { logger: quiet })
  if (command !== 'help' && command !== '--help') await service.init()

  if (command === 'help' || command === '--help' || command === '-h') {
    console.log('Команды: status | models | translate <текст...> | override <исходник> <перевод> | retry [исходник] [--all] [--include-manual] | list [подстрока] | export <файл>')
    return
  }
  if (command === 'status') {
    console.log(JSON.stringify(await service.status(), null, 2))
    return
  }
  if (command === 'models') {
    console.log(JSON.stringify(await service.client.probe(), null, 2))
    return
  }
  if (command === 'translate') {
    if (!args.length) throw new Error('укажите текст для перевода')
    const results = await service.translateBatch(args)
    console.log(JSON.stringify(results, null, 2))
    if (results.some((r) => r.status === 'error')) process.exitCode = 2
    return
  }
  if (command === 'override') {
    const [source, ...rest] = args
    const translation = rest.join(' ')
    if (!source || !translation) throw new Error('нужны исходная строка и перевод')
    console.log(JSON.stringify(await service.override({ source, translation }), null, 2))
    return
  }
  if (command === 'retry') {
    const source = args.length ? args.join(' ') : undefined
    console.log(JSON.stringify(await service.retry({ source, all: flags.has('--all'), includeManual: flags.has('--include-manual') }), null, 2))
    return
  }
  if (command === 'list') {
    const query = args.join(' ').trim().toLowerCase()
    const entries = service.tm.list()
      .filter((entry) => !query || entry.source.toLowerCase().includes(query) || entry.translation.toLowerCase().includes(query))
      .map((entry) => ({ key: makeKey(entry.source, entry.targetLang), source: entry.source, translation: entry.translation, status: entry.status, origin: entry.origin, model: entry.model, hits: entry.hits, updatedAt: entry.updatedAt }))
    console.log(JSON.stringify({ total: entries.length, entries }, null, 2))
    return
  }
  if (command === 'export') {
    const target = args[0] ? path.resolve(args[0]) : path.join(config.dataDir, 'translations.export-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json')
    await service.settle()
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.copyFile(service.tm.filePath, target)
    console.log('Экспортировано в ' + target)
    return
  }
  throw new Error('неизвестная команда: ' + command)
}

main().catch((error) => {
  console.error('[dsh-auto-translator] ' + String(error?.message || error))
  process.exitCode = 1
})
