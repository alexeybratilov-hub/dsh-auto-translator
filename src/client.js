// Browser half: DOM translator for visible Chinese strings of DSH plugins.
// Runs on any page; text already in Russian is never touched. The queue is
// serial, deduplicated per source string and keeps the original visible until
// a validated translation arrives from the local host API.

const AT_PLUGIN_ID = 'dsh-auto-translator'
const AT_API = '/dsh-auto-translator/api/'
const AT_GLOBAL_KEY = '__dshAutoTranslatorController__'
const AT_BATCH_SIZE = 3
const AT_FLUSH_DELAY_MS = 120

function startAutoTranslator() {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
    return function noop() {}
  }
  const previous = window[AT_GLOBAL_KEY]
  if (previous && typeof previous.stop === 'function') {
    try { previous.stop() } catch {}
  }

  const cache = new Map()
  const failed = new Set()
  const pending = new Set()
  const targets = new Map()
  let stopped = false
  let observer = null
  let domReady = false
  let flushTimer = null
  let activeFetch = false
  let catalogLoaded = false
  let catalogPromise = null

  function closestMatch(el, selector) {
    try { return Boolean(el && typeof el.closest === 'function' && el.closest(selector)) } catch { return false }
  }

  function isExcludedForText(el) {
    if (!el) return true
    const tag = String(el.tagName || '').toUpperCase()
    if (isExcludedTextTag(tag)) return true
    return closestMatch(el, STRUCTURAL_EXCLUDE_SELECTOR)
  }

  function isExcludedForAttribute(el) {
    if (!el) return true
    return closestMatch(el, STRUCTURAL_EXCLUDE_SELECTOR)
  }

  function applyText(node, originalValue, translation) {
    if (!node || node.nodeType !== 3) return
    const { lead, tail } = splitOuterWhitespace(originalValue)
    const next = lead + translation + tail
    if (node.nodeValue !== next) {
      try { node.nodeValue = next } catch { return }
    }
  }

  function applyAttribute(el, attr, originalValue, translation) {
    if (!el || el.nodeType !== 1) return
    const { lead, tail } = splitOuterWhitespace(originalValue)
    const next = lead + translation + tail
    try {
      if (el.getAttribute(attr) !== next) el.setAttribute(attr, next)
    } catch {}
  }

  function applyForSource(source, translation) {
    const set = targets.get(source)
    if (!set) return
    for (const target of set) {
      try {
        if (target.kind === 'text') {
          const node = target.node
          if (!node || node.nodeType !== 3 || !node.isConnected) continue
          if (isExcludedForText(node.parentElement)) continue
          if (node.nodeValue === target.original) applyText(node, target.original, translation)
          else processTextNode(node)
        } else if (target.kind === 'attr') {
          const el = target.el
          if (!el || el.nodeType !== 1 || !el.isConnected || isExcludedForAttribute(el)) continue
          if (el.getAttribute(target.attr) === target.original) applyAttribute(el, target.attr, target.original, translation)
          else processAttribute(el, target.attr)
        }
      } catch {}
    }
    targets.delete(source)
    pending.delete(source)
  }

  function registerTarget(source, target) {
    let set = targets.get(source)
    if (!set) { set = new Set(); targets.set(source, set) }
    set.add(target)
    pending.add(source)
    scheduleFlush()
  }

  function markFailed(source, reason) {
    failed.add(source)
    pending.delete(source)
    targets.delete(source)
    if (!markFailed.reported) markFailed.reported = new Set()
    if (!markFailed.reported.has(source)) {
      markFailed.reported.add(source)
      console.warn('[dsh-auto-translator] не удалось перевести: "' + source.slice(0, 80) + '" — ' + reason)
    }
  }

  // Apply a translation that is already in memory to one freshly seen target.
  // Targets must be registered first: applyForSource iterates them.
  function applyCachedToTarget(source, cached, target) {
    let set = targets.get(source)
    if (!set) { set = new Set(); targets.set(source, set) }
    set.add(target)
    applyForSource(source, cached)
  }

  function processTextNode(node) {
    if (stopped || !node || node.nodeType !== 3) return
    const value = node.nodeValue
    if (!hasHan(value)) return
    const parent = node.parentElement
    if (!parent || isExcludedForText(parent)) return
    const { core } = splitOuterWhitespace(value)
    if (!hasHan(core)) return
    if (failed.has(core)) return
    const target = { kind: 'text', node, original: value }
    const cached = cache.get(core)
    if (cached !== undefined) { applyCachedToTarget(core, cached, target); return }
    registerTarget(core, target)
  }

  function processAttribute(el, attr) {
    if (stopped || !el || el.nodeType !== 1) return
    let value
    try { value = el.getAttribute(attr) } catch { return }
    if (value === null || !shouldTranslateAttribute(attr, value)) return
    if (isExcludedForAttribute(el)) return
    const { core } = splitOuterWhitespace(value)
    if (failed.has(core)) return
    const target = { kind: 'attr', el, attr, original: value }
    const cached = cache.get(core)
    if (cached !== undefined) { applyCachedToTarget(core, cached, target); return }
    registerTarget(core, target)
  }

  function processElement(el) {
    for (const attr of TRANSLATABLE_ATTRIBUTES) processAttribute(el, attr)
  }

  function scanRoot(root) {
    if (stopped || !root) return
    if (root.nodeType === 3) { processTextNode(root); return }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return
    if (root.nodeType === 1) {
      if (isExcludedForAttribute(root)) return
      processElement(root)
      if (isExcludedForText(root)) return
    }
    let walker
    try {
      walker = document.createTreeWalker(root, 1 | 4, {
        acceptNode(node) {
          if (node.nodeType === 1) {
            if (isExcludedForAttribute(node)) return 2
            processElement(node)
            if (isExcludedForText(node)) return 2
            return 1
          }
          if (node.nodeType === 3) return hasHan(node.nodeValue || '') ? 1 : 3
          return 3
        },
      })
    } catch { return }
    let node = walker.nextNode()
    while (node) {
      if (stopped) return
      if (node.nodeType === 3) processTextNode(node)
      node = walker.nextNode()
    }
  }

  function loadCatalog() {
    if (catalogPromise) return catalogPromise
    catalogPromise = (async () => {
      try {
        const response = await fetch(AT_API + 'catalog', { credentials: 'same-origin', cache: 'no-store' })
        if (!response.ok) throw new Error('HTTP ' + response.status)
        const data = await response.json()
        if (data && Array.isArray(data.entries)) {
          for (const entry of data.entries) {
            if (entry && typeof entry.source === 'string' && typeof entry.translation === 'string' && entry.translation) {
              cache.set(entry.source, entry.translation)
            }
          }
        }
      } catch (error) {
        console.warn('[dsh-auto-translator] каталог памяти недоступен: ' + String(error && error.message || error))
      } finally {
        catalogLoaded = true
      }
    })()
    return catalogPromise
  }

  function scheduleFlush() {
    if (stopped || flushTimer !== null) return
    flushTimer = setTimeout(() => { flushTimer = null; void flush() }, AT_FLUSH_DELAY_MS)
  }

  async function flush() {
    if (stopped) return
    if (!catalogLoaded && catalogPromise) await catalogPromise
    if (stopped) return
    for (const source of [...pending]) {
      const cached = cache.get(source)
      if (cached !== undefined) { applyForSource(source, cached); continue }
      if (failed.has(source)) { pending.delete(source); targets.delete(source) }
    }
    if (activeFetch || pending.size === 0) return
    const batch = [...pending].slice(0, AT_BATCH_SIZE)
    for (const source of batch) pending.delete(source)
    activeFetch = true
    try {
      const response = await fetch(AT_API + 'translate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ strings: batch }),
      })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      const data = await response.json()
      if (!data || !Array.isArray(data.results)) throw new Error('некорректный ответ сервера')
      const seen = new Set()
      for (const result of data.results) {
        if (!result || typeof result.source !== 'string') continue
        seen.add(result.source)
        if (result.status === 'error' || typeof result.translation !== 'string' || !result.translation) {
          markFailed(result.source, String(result.error || 'перевод не получен'))
        } else {
          cache.set(result.source, result.translation)
          failed.delete(result.source)
          applyForSource(result.source, result.translation)
        }
      }
      for (const source of batch) if (!seen.has(source)) markFailed(source, 'сервер не вернул результат')
    } catch (error) {
      for (const source of batch) markFailed(source, String(error && error.message || error))
    } finally {
      activeFetch = false
      if (!stopped && pending.size > 0) scheduleFlush()
    }
  }

  function onMutations(records) {
    if (stopped) return
    for (const record of records) {
      try {
        if (record.type === 'characterData') processTextNode(record.target)
        else if (record.type === 'attributes') processAttribute(record.target, record.attributeName)
        else if (record.type === 'childList') {
          for (const added of record.addedNodes) scanRoot(added)
        }
      } catch {}
    }
  }

  let domReadyListener = null
  function install() {
    if (stopped || domReady) return
    domReady = true
    void loadCatalog()
    try {
      observer = new MutationObserver(onMutations)
      observer.observe(document.documentElement || document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: TRANSLATABLE_ATTRIBUTES.slice(),
      })
    } catch (error) {
      console.warn('[dsh-auto-translator] наблюдатель DOM не запущен: ' + String(error && error.message || error))
    }
    scanRoot(document.body)
    console.info('[dsh-auto-translator] клиент запущен: ' + AT_PLUGIN_ID)
  }

  const controller = {
    stop() {
      if (stopped) return
      stopped = true
      if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null }
      try { if (observer) observer.disconnect() } catch {}
      observer = null
      if (domReadyListener) { try { document.removeEventListener('DOMContentLoaded', domReadyListener) } catch {} domReadyListener = null }
      if (window[AT_GLOBAL_KEY] === controller) { try { delete window[AT_GLOBAL_KEY] } catch {} }
    },
    rescan() { failed.clear(); scanRoot(document.body); scheduleFlush() },
    state() {
      return { stopped, domReady, cached: cache.size, pending: pending.size, failed: failed.size, targets: targets.size, catalogLoaded, activeFetch, observer: Boolean(observer) }
    },
  }
  window[AT_GLOBAL_KEY] = controller

  if (document.body) install()
  else {
    domReadyListener = () => { domReadyListener = null; install() }
    document.addEventListener('DOMContentLoaded', domReadyListener, { once: true })
  }
  return controller.stop
}

const autoTranslatorPlugin = {
  name: 'dsh-auto-translator',
  inject: [],
  apply(ctx) {
    const mount = function () { return startAutoTranslator() }
    if (ctx && typeof ctx.effect === 'function') {
      ctx.effect(function () { return mount() }, 'dsh-auto-translator: DOM translator')
    } else {
      const dispose = mount()
      if (ctx && typeof ctx.on === 'function') ctx.on('dispose', dispose)
    }
  },
}

return autoTranslatorPlugin
