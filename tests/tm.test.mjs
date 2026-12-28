import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { TranslationMemory, makeKey, normalizeSource, SCHEMA_VERSION } from '../lib/tm.js'

async function tempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'dsh-at-tm-'))
}
const quiet = { warn() {} }

test('normalizeSource и ключ: пробелы вокруг и NFC не создают новый ключ', () => {
  assert.equal(normalizeSource('  设计模式 \r\n'), '设计模式')
  assert.equal(makeKey(' 设计模式 ', 'ru'), makeKey('设计模式', 'ru'))
  assert.notEqual(makeKey('设计模式', 'ru'), makeKey('设计模式', 'en'))
  assert.notEqual(makeKey('设计模式', 'ru'), makeKey('設計模式', 'ru'))
})

test('TM: новая строка сохраняется, после перезапуска читается без изменений', async () => {
  const dir = await tempDir()
  const filePath = path.join(dir, 'translations.json')
  try {
    const tm = new TranslationMemory({ filePath, seeds: [], logger: quiet })
    const info = await tm.load()
    assert.equal(info.entries, 0)
    tm.setMachine('设计模式', 'Режим дизайна', { model: 'mock' })
    await tm.save()
    const raw = JSON.parse(await fs.readFile(filePath, 'utf8'))
    assert.equal(raw.schemaVersion, SCHEMA_VERSION)
    assert.equal(raw.entries[makeKey('设计模式')].translation, 'Режим дизайна')

    const again = new TranslationMemory({ filePath, seeds: [], logger: quiet })
    const loaded = await again.load()
    assert.equal(loaded.source, 'main')
    assert.equal(loaded.recoveredFromBackup, false)
    const hit = again.lookup('设计模式')
    assert.equal(hit.translation, 'Режим дизайна')
    assert.equal(hit.hits, 1)
    assert.equal(again.lookup('不存在'), undefined)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('TM: изменённая строка получает новый ключ, старая остаётся, ручная правка не перезаписывается', async () => {
  const dir = await tempDir()
  const filePath = path.join(dir, 'translations.json')
  try {
    const tm = new TranslationMemory({ filePath, seeds: [], logger: quiet })
    await tm.load()
    tm.setMachine('旧标题', 'Старый заголовок', { model: 'm' })
    tm.setMachine('旧描述', 'Старое описание', { model: 'm' })
    tm.setMachine('新描述', 'Новое описание', { model: 'm' })
    await tm.save()
    const entries = tm.list()
    assert.equal(entries.length, 3)
    assert.equal(tm.get('旧描述').translation, 'Старое описание', 'удалённая из UI строка остаётся в памяти')
    const oldTitle = tm.get('旧标题').updatedAt

    // Manual override pins the translation; the model can no longer overwrite it.
    tm.setManual('旧标题', 'Проверенный заголовок')
    assert.equal(tm.setMachine('旧标题', 'Плохой машинный перевод', { model: 'm' }), null)
    assert.equal(tm.get('旧标题').translation, 'Проверенный заголовок')
    assert.equal(tm.get('旧标题').status, 'manual')
    assert.equal(tm.get('旧标题').origin, 'user')
    await tm.save()

    const again = new TranslationMemory({ filePath, seeds: [], logger: quiet })
    await again.load()
    assert.equal(again.get('旧标题').translation, 'Проверенный заголовок')
    assert.equal(again.get('旧标题').status, 'manual')
    assert.equal(again.list().length, 3)
    assert.ok(again.get('旧标题').updatedAt >= oldTitle)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('TM: повреждённый translations.json лечится из .bak, восстановление сохраняется', async () => {
  const dir = await tempDir()
  const filePath = path.join(dir, 'translations.json')
  try {
    const tm = new TranslationMemory({ filePath, seeds: [], logger: quiet })
    await tm.load()
    tm.setMachine('电脑操控', 'Управление компьютером', { model: 'm' })
    await tm.save()
    tm.setMachine('设置', 'Настройки', { model: 'm' })
    await tm.save()
    const backup = JSON.parse(await fs.readFile(filePath + '.bak', 'utf8'))
    assert.equal(Object.keys(backup.entries).length, 2, '.bak держит последнее сохранённое состояние')

    await fs.writeFile(filePath, '{ broken json', 'utf8')
    const recovered = new TranslationMemory({ filePath, seeds: [], logger: quiet })
    const info = await recovered.load()
    assert.equal(info.recoveredFromBackup, true)
    assert.equal(info.source, 'backup')
    assert.equal(recovered.lookup('电脑操控').translation, 'Управление компьютером')
    assert.equal(recovered.lookup('设置').translation, 'Настройки')

    // Recovery must not overwrite the good backup with the corrupt main file.
    const main = JSON.parse(await fs.readFile(filePath, 'utf8'))
    assert.equal(main.schemaVersion, SCHEMA_VERSION)
    assert.equal(Object.keys(main.entries).length, 2)
    const bak = JSON.parse(await fs.readFile(filePath + '.bak', 'utf8'))
    assert.equal(Object.keys(bak.entries).length, 2)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('TM: одинаково повреждённые main и .bak дают чистую память без падения', async () => {
  const dir = await tempDir()
  const filePath = path.join(dir, 'translations.json')
  try {
    await fs.writeFile(filePath, 'garbage', 'utf8')
    await fs.writeFile(filePath + '.bak', '{"schemaVersion":999,"entries":{}}', 'utf8')
    const tm = new TranslationMemory({ filePath, seeds: [], logger: quiet })
    const info = await tm.load()
    assert.equal(info.source, 'empty')
    assert.equal(info.recoveredFromBackup, false)
    assert.equal(tm.list().length, 0)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('TM: семена закрепляются как ручные, правка пользователя имеет приоритет', async () => {
  const dir = await tempDir()
  const filePath = path.join(dir, 'translations.json')
  const seeds = [{ source: '设计模式', translation: 'Режим дизайна' }, { source: '设置', translation: 'Настройки' }]
  try {
    const tm = new TranslationMemory({ filePath, seeds, logger: quiet })
    await tm.load()
    assert.equal(tm.get('设计模式').status, 'manual')
    assert.equal(tm.get('设计模式').origin, 'seed')
    assert.equal(tm.lookup('设置').translation, 'Настройки')

    tm.setManual('设计模式', 'Дизайн-режим')
    await tm.save()
    const again = new TranslationMemory({ filePath, seeds, logger: quiet })
    await again.load()
    assert.equal(again.get('设计模式').translation, 'Дизайн-режим')
    assert.equal(again.get('设计模式').origin, 'user')
    assert.equal(again.get('设置').origin, 'seed')
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('TM: параллельные save сериализуются и не теряют данные', async () => {
  const dir = await tempDir()
  const filePath = path.join(dir, 'translations.json')
  try {
    const tm = new TranslationMemory({ filePath, seeds: [], logger: quiet })
    await tm.load()
    const jobs = []
    for (let i = 0; i < 12; i++) {
      tm.setMachine('строка ' + i, 'Строка ' + i, { model: 'm' })
      jobs.push(tm.save())
    }
    await Promise.all(jobs)
    const raw = JSON.parse(await fs.readFile(filePath, 'utf8'))
    assert.equal(Object.keys(raw.entries).length, 12)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})
