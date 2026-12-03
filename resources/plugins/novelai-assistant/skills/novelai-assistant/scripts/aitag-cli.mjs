#!/usr/bin/env node
/**
 * aitag.win CLI: search / author / rank / tags / work / download
 * Zero external dependencies (Node >= 18).
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ORIGIN = 'https://aitag.win'
const DEFAULT_POLICY = '260902a'
const DEFAULT_ASSET_BASE = 'https://ai-img.10118899.xyz/'
const MAX_BATCH_WORKS = 15
const BATCH_DELAY_MS = 150

const BASE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
  Referer: `${ORIGIN}/`,
  Origin: ORIGIN,
}

const COL_MAP = { A: 0.1, B: 0.3, C: 0.5, D: 0.7, E: 0.9 }
const ROW_MAP = { 1: 0.1, 2: 0.3, 3: 0.5, 4: 0.7, 5: 0.9 }

let cachedConfig = null

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: BASE_HEADERS, redirect: 'follow' })
  const ct = res.headers.get('content-type') || ''
  const text = await res.text()
  if (res.status === 403 && !ct.includes('json')) {
    throw new Error(`HTTP 403 Cloudflare/access block on ${url} (non-JSON response, len=${text.length})`)
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${url}: ${text.slice(0, 300)}`)
  }
  if (!ct.includes('json')) {
    throw new Error(`Unexpected content-type "${ct}" on ${url}: ${text.slice(0, 200)}`)
  }
  return JSON.parse(text)
}

async function getConfig() {
  if (cachedConfig) return cachedConfig
  try {
    const cfg = await fetchJson(`${ORIGIN}/api/config?v=${DEFAULT_POLICY}`)
    cachedConfig = {
      policy: cfg.sensitive_content_policy_version || DEFAULT_POLICY,
      assetBase: cfg.asset_base_url || DEFAULT_ASSET_BASE,
      pageSize: Math.max(60, Number(cfg.page_size) || 60),
    }
  } catch {
    cachedConfig = { policy: DEFAULT_POLICY, assetBase: DEFAULT_ASSET_BASE, pageSize: 60 }
  }
  return cachedConfig
}

function parseWorkId(input) {
  const s = String(input || '').trim()
  const m = s.match(/\/i\/(\d+)/) || s.match(/^(\d+)$/)
  if (!m) throw new Error(`Invalid work id or URL: "${input}"`)
  return m[1]
}

function safeParseJson(val, fallback = null) {
  if (val == null) return fallback
  if (typeof val === 'object') return val
  try {
    return JSON.parse(String(val))
  } catch {
    return fallback
  }
}

function isR18Tags(tags) {
  return Array.isArray(tags) && tags.some((t) => /^r-?18g?$/i.test(String(t).trim()))
}

function decodeNaiPosition(centers, useCoords) {
  if (!useCoords || !Array.isArray(centers) || !centers.length) return null
  const c = centers[0]
  if (!c || typeof c.x !== 'number' || typeof c.y !== 'number') return null
  const near = (a, b) => Math.abs(a - b) < 1e-4
  let col = null
  let row = null
  for (const [k, v] of Object.entries(COL_MAP)) {
    if (near(c.x, v)) {
      col = k
      break
    }
  }
  for (const [k, v] of Object.entries(ROW_MAP)) {
    if (near(c.y, v)) {
      row = k
      break
    }
  }
  if (col && row) return `${col}${row}`
  return `${c.x.toFixed(2)},${c.y.toFixed(2)}`
}

function summarizeListItem(it) {
  const tags = safeParseJson(it.tags, [])
  const originalUrls = safeParseJson(it.original_urls, [])
  return {
    id: it.id,
    url: `${ORIGIN}/i/${it.id}`,
    title: it.title || '',
    userName: it.userName || '',
    userId: it.userId ?? it.userid ?? null,
    AI_type: it.AI_type || it.ai_type || null,
    ai_png: it.ai_png ?? 0,
    create_date: it.create_date || null,
    image_count: it.image_count ?? null,
    total_view: it.total_view ?? 0,
    total_bookmarks: it.total_bookmarks ?? 0,
    score: it.score !== undefined ? Number(Number(it.score).toFixed(2)) : undefined,
    r18: isR18Tags(tags),
    tags: Array.isArray(tags) ? tags : [],
    original_urls: Array.isArray(originalUrls) ? originalUrls : [],
  }
}

function filterItems(items, opts) {
  const wantType = opts.type ? String(opts.type).toLowerCase() : null
  const wantR18 = opts.r18 !== undefined ? String(opts.r18).toLowerCase() : 'all'
  const out = []
  for (const it of items) {
    if (wantType && String(it.AI_type || '').toLowerCase() !== wantType) continue
    if (wantR18 === '0' && it.r18) continue
    if (wantR18 === '1' && !it.r18) continue
    out.push(it)
    if (out.length >= opts.limit) break
  }
  return out
}

// ---------------- Metadata Parsers ----------------

function parseNaiMetadata(aiJson, fallbackModel) {
  const obj = safeParseJson(aiJson, {})
  const comment = safeParseJson(obj.Comment, null) || obj
  const source = String(obj.Source || comment.Source || fallbackModel || '').trim()
  const verMatch = /NovelAI Diffusion V([1-9]\d*(?:\.\d+)?)/i.exec(source)
  const version = verMatch ? `NAI${verMatch[1]}` : source || 'NAI'

  const v4p = comment.v4_prompt && typeof comment.v4_prompt === 'object' ? comment.v4_prompt : null
  const v4n =
    comment.v4_negative_prompt && typeof comment.v4_negative_prompt === 'object'
      ? comment.v4_negative_prompt
      : null

  const basePrompt =
    (v4p && v4p.caption && v4p.caption.base_caption) || comment.prompt || obj.Description || ''
  const baseNegative = (v4n && v4n.caption && v4n.caption.base_caption) || comment.uc || ''
  const useCoords = v4p ? Boolean(v4p.use_coords) : null

  const posChars =
    (v4p && v4p.caption && Array.isArray(v4p.caption.char_captions) && v4p.caption.char_captions) || []
  const negChars =
    (v4n && v4n.caption && Array.isArray(v4n.caption.char_captions) && v4n.caption.char_captions) || []
  const charCount = Math.max(posChars.length, negChars.length)
  const characters = []
  for (let i = 0; i < charCount; i++) {
    const centers = posChars[i]?.centers || negChars[i]?.centers || []
    characters.push({
      index: i + 1,
      position: decodeNaiPosition(centers, useCoords),
      prompt: posChars[i]?.char_caption || '',
      negative: negChars[i]?.char_caption || '',
      centers,
    })
  }

  return {
    format: 'NAI',
    version,
    model: source || comment.model_name || fallbackModel || null,
    prompt: basePrompt,
    negative_prompt: baseNegative,
    characters,
    use_coords: useCoords,
    use_order: v4p ? Boolean(v4p.use_order) : null,
    params: {
      width: comment.width ?? null,
      height: comment.height ?? null,
      steps: comment.steps ?? null,
      scale: comment.scale ?? null,
      cfg_rescale: comment.cfg_rescale ?? null,
      seed: comment.seed ?? null,
      sampler: comment.sampler ?? null,
      noise_schedule: comment.noise_schedule ?? null,
      sm: comment.sm ?? null,
      sm_dyn: comment.sm_dyn ?? null,
      request_type: comment.request_type ?? null,
      has_vibe_transfer:
        Array.isArray(comment.reference_strength_multiple) && comment.reference_strength_multiple.length > 0,
      has_char_ref:
        Array.isArray(comment.director_reference_strengths) && comment.director_reference_strengths.length > 0,
    },
  }
}

function parseSdMetadata(aiJson, fallbackPrompt) {
  const obj = safeParseJson(aiJson, {})
  const raw = String(obj.parameters ?? obj.Parameters ?? fallbackPrompt ?? '').replace(/\r\n?/g, '\n')
  if (!raw.trim()) {
    return { format: 'SD', model: null, prompt: '', negative_prompt: '', params: {} }
  }

  const negMatch = /(?:^|\n)\s*Negative prompt\s*:/i.exec(raw)
  const stepsMatch = /(?:^|\n)\s*Steps\s*:/i.exec(raw)

  let positive = raw
  let negative = ''
  let paramLine = ''

  if (negMatch && (!stepsMatch || negMatch.index < stepsMatch.index)) {
    positive = raw.slice(0, negMatch.index).trim()
    const afterNeg = raw.slice(negMatch.index + negMatch[0].length)
    const stepsAfterNeg = /(?:^|\n)\s*Steps\s*:/i.exec(afterNeg)
    if (stepsAfterNeg) {
      negative = afterNeg.slice(0, stepsAfterNeg.index).trim()
      paramLine = afterNeg.slice(stepsAfterNeg.index).trim()
    } else {
      negative = afterNeg.trim()
    }
  } else if (stepsMatch) {
    positive = raw.slice(0, stepsMatch.index).trim()
    paramLine = raw.slice(stepsMatch.index).trim()
  }

  const params = {}
  if (paramLine) {
    const re = /([^,:\n]+?)\s*:\s*("(?:[^"\\]|\\.)*"|[^,\n]*)/g
    let m
    while ((m = re.exec(paramLine)) !== null) {
      const k = m[1].trim()
      let v = m[2].trim()
      if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1)
      if (k) params[k] = v
    }
  }

  return {
    format: 'SD',
    model: params.Model || null,
    prompt: positive,
    negative_prompt: negative,
    params,
  }
}

function parseComfyMetadata(aiJson) {
  const graph = safeParseJson(aiJson, null)
  if (!graph || typeof graph !== 'object') {
    return { format: 'ComfyUI', models: [], loras: [], positive_prompts: [], negative_prompts: [], params: {} }
  }

  const nodes =
    graph.prompt && typeof graph.prompt === 'object' && !Array.isArray(graph.prompt) && !graph.prompt.class_type
      ? graph.prompt
      : graph

  const nodeMap = new Map()
  for (const [id, node] of Object.entries(nodes)) {
    if (node && typeof node === 'object' && node.class_type) {
      nodeMap.set(String(id), node)
    }
  }

  function isLink(val) {
    return Array.isArray(val) && val.length >= 2 && (typeof val[0] === 'string' || typeof val[0] === 'number')
  }

  function collectTextsFrom(startId, visited = new Set()) {
    const id = String(startId)
    if (visited.has(id)) return []
    visited.add(id)
    const node = nodeMap.get(id)
    if (!node || !node.inputs) return []
    const out = []
    const ct = String(node.class_type || '')

    for (const [k, v] of Object.entries(node.inputs)) {
      if (typeof v === 'string' && v.trim()) {
        if (/^(text|text_g|text_l|prompt|string|positive|negative|wildcard_text|populated_text|value)$/i.test(k)) {
          if (!/\.(safetensors|ckpt|pt|pth|bin|onnx|gguf|png|jpg|webp)$/i.test(v.trim())) {
            out.push({ nodeId: id, classType: ct, field: k, text: v.trim() })
          }
        }
      } else if (isLink(v)) {
        if (
          /^(text|text_g|text_l|prompt|string|conditioning|positive|negative|guider|cond|input|a|b|text_a|text_b|string_a|string_b|part_1|part_2)$/i.test(
            k,
          )
        ) {
          out.push(...collectTextsFrom(v[0], visited))
        }
      }
    }
    return out
  }

  const posSet = new Map()
  const negSet = new Map()
  const models = []
  const loras = []
  const params = {}

  for (const [id, node] of nodeMap.entries()) {
    const ct = String(node.class_type || '')
    const inp = node.inputs || {}

    if (isLink(inp.positive)) {
      for (const t of collectTextsFrom(inp.positive[0])) posSet.set(`${t.nodeId}:${t.field}`, t)
    }
    if (isLink(inp.negative)) {
      for (const t of collectTextsFrom(inp.negative[0])) negSet.set(`${t.nodeId}:${t.field}`, t)
    }

    for (const [k, v] of Object.entries(inp)) {
      if (typeof v !== 'string' || !v.trim()) continue
      if (/^(ckpt_name|unet_name|model_name|diffusion_model|clip_name|clip_name1|clip_name2|vae_name)$/i.test(k)) {
        models.push({ nodeId: id, classType: ct, kind: k, name: v.trim() })
      }
      if (/^lora_name/i.test(k) && v.trim().toLowerCase() !== 'none') {
        const suffix = k.slice('lora_name'.length)
        const strength =
          inp[`strength_model${suffix}`] ?? inp[`lora_strength${suffix}`] ?? inp[`strength${suffix}`] ?? null
        loras.push({ nodeId: id, classType: ct, name: v.trim(), strength })
      }
    }

    if (/EmptyLatent|LatentImage/i.test(ct)) {
      if (typeof inp.width === 'number') params.width = inp.width
      if (typeof inp.height === 'number') params.height = inp.height
    }
    if (/KSampler|SamplerCustom|CFGGuider|BasicScheduler|RandomNoise/i.test(ct)) {
      if (typeof inp.steps === 'number' && params.steps === undefined) params.steps = inp.steps
      if (typeof inp.cfg === 'number' && params.cfg === undefined) params.cfg = inp.cfg
      if (typeof inp.sampler_name === 'string' && !params.sampler) params.sampler = inp.sampler_name
      if (typeof inp.scheduler === 'string' && !params.scheduler) params.scheduler = inp.scheduler
      if (typeof inp.seed === 'number' && params.seed === undefined) params.seed = inp.seed
      if (typeof inp.noise_seed === 'number' && params.seed === undefined) params.seed = inp.noise_seed
    }
  }

  const fallbackTexts = []
  if (posSet.size === 0 && negSet.size === 0) {
    for (const [id, node] of nodeMap.entries()) {
      const ct = String(node.class_type || '')
      const inp = node.inputs || {}
      if (/TextEncode|Prompt/i.test(ct) && typeof inp.text === 'string' && inp.text.trim()) {
        fallbackTexts.push({ nodeId: id, classType: ct, field: 'text', text: inp.text.trim() })
      }
    }
  }

  return {
    format: 'ComfyUI',
    node_count: nodeMap.size,
    models,
    loras,
    positive_prompts: [...posSet.values()],
    negative_prompts: [...negSet.values()],
    unresolved_prompts: fallbackTexts.length ? fallbackTexts : undefined,
    params,
  }
}

function buildPromptSummary(parsed) {
  if (!parsed) return { format: 'unknown', model: null, positive: '', negative: '' }
  if (parsed.format === 'NAI') {
    const charParts = (parsed.characters || [])
      .map((c) => {
        const tag = c.position ? `[char${c.index} ${c.position}]` : `[char${c.index}]`
        return c.prompt ? `${tag} ${c.prompt}` : ''
      })
      .filter(Boolean)
    const positive = [parsed.prompt, ...charParts].filter(Boolean).join('\n')
    return {
      format: 'NAI',
      version: parsed.version,
      model: parsed.model || null,
      positive,
      negative: parsed.negative_prompt || '',
    }
  }
  if (parsed.format === 'SD') {
    return {
      format: 'SD',
      model: parsed.model || null,
      positive: parsed.prompt || '',
      negative: parsed.negative_prompt || '',
    }
  }
  if (parsed.format === 'ComfyUI') {
    const primaryModel =
      (parsed.models || []).find((m) => /^(ckpt_name|unet_name|model_name|diffusion_model)$/i.test(m.kind))?.name ||
      (parsed.models || [])[0]?.name ||
      null
    const posList = parsed.positive_prompts?.length ? parsed.positive_prompts : parsed.unresolved_prompts || []
    return {
      format: 'ComfyUI',
      model: primaryModel,
      positive: posList.map((p) => p.text).join('\n'),
      negative: (parsed.negative_prompts || []).map((p) => p.text).join('\n'),
    }
  }
  return { format: parsed.format || 'unknown', model: null, positive: parsed.prompt || '', negative: '' }
}

function parseImageRecord(im, assetBase, includeRaw) {
  const type = String(im.image_type || '').toUpperCase()
  let parsed
  if (type === 'NAI') {
    parsed = parseNaiMetadata(im.ai_json, im.model)
  } else if (type === 'SD') {
    parsed = parseSdMetadata(im.ai_json, im.prompt_text)
  } else if (type === 'COMFYUI') {
    parsed = parseComfyMetadata(im.ai_json)
  } else {
    parsed = { format: im.image_type || 'unknown', prompt: im.prompt_text || '' }
  }

  const out = {
    id: im.id,
    file_name: im.file_name,
    image_type: im.image_type,
    image_url: im.image_path ? `${assetBase.replace(/\/$/, '')}/${im.image_path.replace(/^\//, '')}` : null,
    prompt_text: im.prompt_text || '',
    prompt_summary: buildPromptSummary(parsed),
    parsed,
  }
  if (includeRaw) out.raw_ai_json = im.ai_json || null
  return out
}

// ---------------- Tag Frequency Helpers ----------------

function cleanTagToken(raw) {
  let s = String(raw || '').trim()
  if (!s) return ''
  // Remove NAI numeric weight wrappers like "1.2::tag::" or "-0.8::tag::"
  s = s.replace(/^-?\d+(?:\.\d+)?::/g, '').replace(/::$/g, '').trim()
  // Strip outer braces / brackets / parens; only strip trailing ":weight" if wrapped or not the colon in "artist:<digits>"
  let prev
  do {
    prev = s
    const hadParensOrBraces = /^[{[(]/.test(s) && /[}\])]$/.test(s)
    s = s.replace(/^[{[(]+/, '').replace(/[}\])]+$/, '').trim()
    if (hadParensOrBraces || !/^@?artist:\s*\d+$/i.test(s)) {
      if (!/^@?artist:\s*\d+$/i.test(s)) {
        s = s.replace(/:\s*-?\d+(?:\.\d+)?$/, '').trim()
      }
    }
  } while (s !== prev)
  // Normalize whitespace
  s = s.replace(/\s+/g, ' ').trim()
  return s
}

function extractTagsFromParsed(parsed) {
  const texts = []
  if (!parsed) return { tags: [], artists: [] }
  if (parsed.format === 'NAI') {
    if (parsed.prompt) texts.push(parsed.prompt)
    for (const c of parsed.characters || []) {
      if (c.prompt) texts.push(c.prompt)
    }
  } else if (parsed.format === 'SD') {
    if (parsed.prompt) texts.push(parsed.prompt)
  } else if (parsed.format === 'ComfyUI') {
    const list = parsed.positive_prompts?.length ? parsed.positive_prompts : parsed.unresolved_prompts || []
    for (const p of list) if (p.text) texts.push(p.text)
  }

  const tagSet = new Set()
  const artistSet = new Set()

  for (const txt of texts) {
    // Expand "1.2::a, b, c::" into individual tags while keeping weight-free inner tokens
    const expanded = String(txt)
      .replace(/-?\d+(?:\.\d+)?::([^:]+)::/g, '$1')
      .replace(/\n+/g, ',')
    for (const part of expanded.split(/[,，、]/)) {
      const cleaned = cleanTagToken(part)
      if (!cleaned || cleaned.length > 80) continue
      // Skip pure sentence lines (too many words, not a tag)
      if (cleaned.split(' ').length > 7) continue
      const lower = cleaned.toLowerCase()
      if (/^(artist:|@|by\s+)/i.test(lower)) {
        artistSet.add(lower.replace(/^@artist:/i, 'artist:').replace(/^@/, 'artist:'))
      } else {
        tagSet.add(lower)
      }
    }
  }
  return { tags: [...tagSet], artists: [...artistSet] }
}

async function fetchWorkParsedFirst(id, cfg) {
  const data = await fetchJson(`${ORIGIN}/api/work/${id}`)
  const allImages = Array.isArray(data.images) ? data.images : []
  const first = allImages[0] ? parseImageRecord(allImages[0], cfg.assetBase, false) : null
  return { raw: data, first, images_total: allImages.length }
}

async function attachPromptsToItems(items, count, cfg) {
  const n = Math.min(Math.max(0, Number(count) || 0), MAX_BATCH_WORKS, items.length)
  if (!n) return items
  for (let i = 0; i < n; i++) {
    try {
      const { first } = await fetchWorkParsedFirst(items[i].id, cfg)
      if (first) {
        items[i].image_url = first.image_url
        items[i].prompt_summary = first.prompt_summary
        items[i].parsed = first.parsed
      }
    } catch (err) {
      items[i].prompt_error = err && err.message ? err.message : String(err)
    }
    if (i + 1 < n) await sleep(BATCH_DELAY_MS)
  }
  return items
}

// ---------------- Data Fetchers ----------------

async function fetchSearchItems(query, flags, cfg) {
  const params = new URLSearchParams()
  if (query) params.set('q', query)
  if (flags.prompt) params.set('prompt', String(flags.prompt))
  if (flags.kind) params.set('search_kind', String(flags.kind))
  params.set('sort', String(flags.sort || 'new'))
  params.set('time_range', String(flags.time || 'all'))
  params.set('show_r18', flags.r18 === '0' ? '0' : '1')
  params.set('sensitive_policy', cfg.policy)
  params.set('page', String(Number(flags.page) || 1))
  params.set('page_size', String(cfg.pageSize))

  const data = await fetchJson(`${ORIGIN}/api/ai_works_search?${params.toString()}`)
  const limit = Math.max(1, Number(flags.limit) || 10)
  const summarized = (data.items || []).map((it) => summarizeListItem(it))
  const filtered = filterItems(summarized, { type: flags.type, r18: flags.r18, limit })
  return { endpoint: 'ai_works_search', total: data.total, page: data.page, items: filtered }
}

async function fetchAuthorItems(query, flags, cfg) {
  const isNumericId = /^\d+$/.test(query)
  const maxPages = Math.max(1, Math.min(20, Number(flags['max-pages']) || 5))
  const limit = Math.max(1, Number(flags.limit) || 20)
  const sortBy = String(flags.sort || 'bookmarks').toLowerCase()

  const collected = []
  let totalReported = 0
  let pagesFetched = 0

  for (let page = 1; page <= maxPages; page++) {
    const params = new URLSearchParams()
    params.set('q', query)
    params.set('sort', 'new')
    params.set('time_range', String(flags.time || 'all'))
    params.set('show_r18', flags.r18 === '0' ? '0' : '1')
    params.set('sensitive_policy', cfg.policy)
    params.set('page', String(page))
    params.set('page_size', String(cfg.pageSize))

    const data = await fetchJson(`${ORIGIN}/api/ai_works_search?${params.toString()}`)
    pagesFetched++
    totalReported = Number(data.total) || 0
    const rawItems = Array.isArray(data.items) ? data.items : []
    if (!rawItems.length) break

    for (const raw of rawItems) {
      const item = summarizeListItem(raw)
      if (isNumericId && String(item.userId) !== query) continue
      if (!isNumericId && flags.exact && String(item.userName).toLowerCase() !== query.toLowerCase()) continue
      collected.push(item)
    }

    if (page * cfg.pageSize >= totalReported) break
  }

  const filtered = filterItems(collected, { type: flags.type, r18: flags.r18, limit: collected.length || 1 })
  if (sortBy === 'bookmarks') {
    filtered.sort(
      (a, b) => (b.total_bookmarks || 0) - (a.total_bookmarks || 0) || (b.total_view || 0) - (a.total_view || 0),
    )
  } else if (sortBy === 'views' || sortBy === 'view') {
    filtered.sort(
      (a, b) => (b.total_view || 0) - (a.total_view || 0) || (b.total_bookmarks || 0) - (a.total_bookmarks || 0),
    )
  }
  return {
    endpoint: 'ai_works_search (author)',
    query,
    sort: sortBy,
    pages_fetched: pagesFetched,
    total_reported: totalReported,
    matched_author_works: filtered.length,
    items: filtered.slice(0, limit),
  }
}

async function fetchRankItems(flags, cfg) {
  const mode = String(flags.mode || 'real')
  const params = new URLSearchParams()
  params.set('sort', 'score')
  params.set('show_r18', flags.r18 === '0' ? '0' : '1')
  params.set('sensitive_policy', cfg.policy)
  params.set('page', String(Number(flags.page) || 1))
  params.set('page_size', String(cfg.pageSize))

  let endpoint = '/api/rank/monthly/real'
  if (mode === 'fixed') {
    endpoint = '/api/rank/monthly/fixed'
    params.set('month', String(flags.month || 'older'))
  } else if (mode === 'monthly') {
    endpoint = '/api/rank/monthly'
    params.set('period', String(flags.period || 'current'))
  }

  const data = await fetchJson(`${ORIGIN}${endpoint}?${params.toString()}`)
  if (data.error) return { error: data }
  const limit = Math.max(1, Number(flags.limit) || 10)
  const summarized = (data.items || []).map((it) => summarizeListItem(it))
  const filtered = filterItems(summarized, { type: flags.type, r18: flags.r18, limit })
  return { endpoint, total: data.total, page: data.page, items: filtered }
}

// ---------------- CLI ----------------

function parseArgs(argv) {
  const pos = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) {
        flags[key] = true
      } else {
        flags[key] = next
        i++
      }
    } else {
      pos.push(a)
    }
  }
  return { cmd: pos[0], args: pos.slice(1), flags }
}

function resolveWithPromptCount(flagVal, itemCount) {
  if (flagVal === undefined || flagVal === false) return 0
  if (flagVal === true) return Math.min(5, itemCount)
  return Number(flagVal) || 0
}

async function cmdSearch(args, flags) {
  const cfg = await getConfig()
  const res = await fetchSearchItems(args[0] || '', flags, cfg)
  const wp = resolveWithPromptCount(flags['with-prompt'], res.items.length)
  if (wp > 0) await attachPromptsToItems(res.items, wp, cfg)
  console.log(
    JSON.stringify(
      {
        endpoint: res.endpoint,
        total: res.total,
        page: res.page,
        returned: res.items.length,
        items: res.items,
      },
      null,
      2,
    ),
  )
}

async function cmdAuthor(args, flags) {
  const query = String(args[0] || '').trim()
  if (!query) {
    throw new Error(
      'Usage: aitag-cli.mjs author <userId-or-userName> [--exact] [--type NAI|SD|ComfyUI] [--r18 0|1|all] [--sort bookmarks|views|new] [--max-pages 5] [--limit 20] [--with-prompt [N]]',
    )
  }
  const cfg = await getConfig()
  const res = await fetchAuthorItems(query, flags, cfg)
  const wp = resolveWithPromptCount(flags['with-prompt'], res.items.length)
  if (wp > 0) await attachPromptsToItems(res.items, wp, cfg)
  console.log(
    JSON.stringify(
      {
        endpoint: res.endpoint,
        query: res.query,
        sort: res.sort,
        pages_fetched: res.pages_fetched,
        total_reported: res.total_reported,
        matched_author_works: res.matched_author_works,
        returned: res.items.length,
        items: res.items,
      },
      null,
      2,
    ),
  )
}

async function cmdRank(flags) {
  const cfg = await getConfig()
  const res = await fetchRankItems(flags, cfg)
  if (res.error) {
    console.log(JSON.stringify(res.error, null, 2))
    return
  }
  const wp = resolveWithPromptCount(flags['with-prompt'], res.items.length)
  if (wp > 0) await attachPromptsToItems(res.items, wp, cfg)
  console.log(
    JSON.stringify(
      {
        endpoint: res.endpoint,
        total: res.total,
        page: res.page,
        returned: res.items.length,
        items: res.items,
      },
      null,
      2,
    ),
  )
}

async function cmdTags(args, flags) {
  const cfg = await getConfig()
  const source = String(flags.source || (args[0] ? 'search' : 'rank')).toLowerCase()
  const sample = Math.max(1, Math.min(MAX_BATCH_WORKS, Number(flags.sample) || 8))
  const topN = Math.max(1, Number(flags.top) || 40)
  const query = String(flags.q || args[0] || '').trim()

  const subFlags = { ...flags, limit: sample }
  let listRes
  if (source === 'author') {
    if (!query) throw new Error('tags --source author requires <userId-or-userName> or --q')
    listRes = await fetchAuthorItems(query, subFlags, cfg)
  } else if (source === 'search') {
    listRes = await fetchSearchItems(query, subFlags, cfg)
  } else {
    listRes = await fetchRankItems(subFlags, cfg)
    if (listRes.error) {
      console.log(JSON.stringify(listRes.error, null, 2))
      return
    }
  }

  const items = listRes.items || []
  const tagCounts = new Map()
  const artistCounts = new Map()
  const samples = []

  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    try {
      const { first } = await fetchWorkParsedFirst(it.id, cfg)
      if (first) {
        const { tags, artists } = extractTagsFromParsed(first.parsed)
        for (const t of tags) tagCounts.set(t, (tagCounts.get(t) || 0) + 1)
        for (const a of artists) artistCounts.set(a, (artistCounts.get(a) || 0) + 1)
        samples.push({
          id: it.id,
          url: it.url,
          userName: it.userName,
          userId: it.userId,
          AI_type: it.AI_type,
          total_bookmarks: it.total_bookmarks,
          model: first.prompt_summary.model,
          image_url: first.image_url,
          prompt_preview: first.prompt_summary.positive.slice(0, 260),
        })
      }
    } catch (err) {
      samples.push({ id: it.id, url: it.url, error: err && err.message ? err.message : String(err) })
    }
    if (i + 1 < items.length) await sleep(BATCH_DELAY_MS)
  }

  const sortFreq = (map) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, topN)
      .map(([tag, count]) => ({ tag, count }))

  console.log(
    JSON.stringify(
      {
        source,
        query: query || undefined,
        type: flags.type || 'all',
        r18: flags.r18 !== undefined ? String(flags.r18) : 'all',
        sampled_works: samples.length,
        top_tags: sortFreq(tagCounts),
        top_artists: sortFreq(artistCounts),
        samples,
      },
      null,
      2,
    ),
  )
}

async function cmdWork(args, flags) {
  const id = parseWorkId(args[0])
  const cfg = await getConfig()
  const data = await fetchJson(`${ORIGIN}/api/work/${id}`)
  const w = data.work || {}
  const tags = safeParseJson(w.tags, [])
  const originalUrls = safeParseJson(w.original_urls, [])
  const allImages = Array.isArray(data.images) ? data.images : []
  const idx = flags.index !== undefined ? Number(flags.index) : 0
  const selected = flags['all-images'] ? allImages : allImages.slice(idx, idx + 1)

  console.log(
    JSON.stringify(
      {
        work: {
          id: w.id,
          url: `${ORIGIN}/i/${w.id}`,
          title: w.title || '',
          userName: w.userName || '',
          userId: w.userId ?? w.userid ?? null,
          AI_type: w.AI_type || w.ai_type || null,
          create_date: w.create_date || null,
          image_count: w.image_count ?? allImages.length,
          total_view: w.total_view ?? 0,
          total_bookmarks: w.total_bookmarks ?? 0,
          r18: isR18Tags(tags),
          tags: Array.isArray(tags) ? tags : [],
          original_urls: Array.isArray(originalUrls) ? originalUrls : [],
        },
        images_total: allImages.length,
        images: selected.map((im) => parseImageRecord(im, cfg.assetBase, Boolean(flags.raw))),
      },
      null,
      2,
    ),
  )
}

async function downloadOneWork(rawTarget, flags, cfg) {
  const id = parseWorkId(rawTarget)
  const data = await fetchJson(`${ORIGIN}/api/work/${id}`)
  const w = data.work || {}
  const allImages = Array.isArray(data.images) ? data.images : []
  const originalUrls = safeParseJson(w.original_urls, [])
  const source = String(flags.source || 'gallery').toLowerCase()

  const outDir = path.resolve(
    flags.out ? String(flags.out) : path.join(os.tmpdir(), 'aitag-downloads', id),
  )
  fs.mkdirSync(outDir, { recursive: true })

  const results = []
  if (source === 'original') {
    const urls = Array.isArray(originalUrls) ? originalUrls : []
    if (!urls.length) throw new Error(`No original_urls found for work ${id}`)
    const targets = flags.all ? urls : [urls[Number(flags.index) || 0]].filter(Boolean)
    for (let i = 0; i < targets.length; i++) {
      const url = targets[i]
      const res = await fetch(url, {
        headers: {
          'User-Agent': BASE_HEADERS['User-Agent'],
          Referer: 'https://www.pixiv.net/',
        },
        redirect: 'follow',
      })
      if (!res.ok) throw new Error(`Original image HTTP ${res.status}: ${url}`)
      const ct = res.headers.get('content-type') || ''
      if (!ct.startsWith('image/')) throw new Error(`Non-image response (${ct}) from ${url}`)
      const buf = Buffer.from(await res.arrayBuffer())
      const baseName = path.basename(new URL(url).pathname) || `${id}_p${i}.png`
      const safeName = baseName.replace(/[<>:"/\\|?*]/g, '_')
      const dest = path.join(outDir, safeName)
      fs.writeFileSync(dest, buf)
      results.push({ file: dest, bytes: buf.length, content_type: ct, source_url: url })
    }
  } else {
    if (!allImages.length) throw new Error(`No images found for work ${id}`)
    const targets = flags.all ? allImages : [allImages[Number(flags.index) || 0]].filter(Boolean)
    for (const im of targets) {
      if (!im.image_path) continue
      const url = `${cfg.assetBase.replace(/\/$/, '')}/${im.image_path.replace(/^\//, '')}`
      const res = await fetch(url, {
        headers: {
          'User-Agent': BASE_HEADERS['User-Agent'],
          Referer: `${ORIGIN}/`,
        },
        redirect: 'follow',
      })
      if (!res.ok) throw new Error(`Image download HTTP ${res.status}: ${url}`)
      const ct = res.headers.get('content-type') || ''
      if (!ct.startsWith('image/')) throw new Error(`Non-image response (${ct}) from ${url}`)
      const buf = Buffer.from(await res.arrayBuffer())
      const ext = path.extname(im.image_path) || '.webp'
      const safeName = `${im.file_name || im.id}${ext}`.replace(/[<>:"/\\|?*]/g, '_')
      const dest = path.join(outDir, safeName)
      fs.writeFileSync(dest, buf)
      results.push({ file: dest, bytes: buf.length, content_type: ct, source_url: url })
    }
  }
  return { work_id: id, source, downloaded: results }
}

async function cmdDownload(args, flags) {
  if (!args.length) {
    throw new Error('Usage: aitag-cli.mjs download <id-or-url> [id2 ...] [--source gallery|original] [--out <dir>] [--index 0 | --all]')
  }
  const cfg = await getConfig()
  const out = []
  for (let i = 0; i < args.length; i++) {
    out.push(await downloadOneWork(args[i], flags, cfg))
    if (i + 1 < args.length) await sleep(BATCH_DELAY_MS)
  }
  console.log(JSON.stringify(out.length === 1 ? out[0] : { works: out }, null, 2))
}

async function main() {
  const { cmd, args, flags } = parseArgs(process.argv.slice(2))
  if (cmd === 'search') return cmdSearch(args, flags)
  if (cmd === 'author') return cmdAuthor(args, flags)
  if (cmd === 'rank') return cmdRank(flags)
  if (cmd === 'tags') return cmdTags(args, flags)
  if (cmd === 'work') return cmdWork(args, flags)
  if (cmd === 'download') return cmdDownload(args, flags)
  console.error(
    [
      'Usage:',
      '  node aitag-cli.mjs search <query> [--prompt <p>] [--type NAI|SD|ComfyUI] [--r18 0|1|all] [--limit 10] [--with-prompt [N]]',
      '  node aitag-cli.mjs author <userId-or-userName> [--exact] [--type NAI|SD|ComfyUI] [--r18 0|1|all] [--sort bookmarks|views|new] [--max-pages 5] [--limit 20] [--with-prompt [N]]',
      '  node aitag-cli.mjs rank [--mode real|fixed|monthly] [--month YYYY-MM|older] [--type NAI|SD|ComfyUI] [--r18 0|1|all] [--limit 10] [--with-prompt [N]]',
      '  node aitag-cli.mjs tags [query] [--source rank|search|author] [--type NAI|SD|ComfyUI] [--r18 0|1|all] [--sample 8] [--top 40]',
      '  node aitag-cli.mjs work <id-or-url> [--index 0] [--all-images] [--raw]',
      '  node aitag-cli.mjs download <id-or-url> [id2 ...] [--source gallery|original] [--out <dir>] [--index 0 | --all]',
    ].join('\n'),
  )
  process.exit(1)
}

main().catch((err) => {
  console.error('ERROR:', err && err.message ? err.message : err)
  process.exit(1)
})
