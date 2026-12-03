#!/usr/bin/env node
/**
 * aitag.win CLI: search / author / rank / work (NAI, SD, ComfyUI metadata parser) / download
 * Zero external dependencies (Node >= 18).
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ORIGIN = 'https://aitag.win'
const DEFAULT_POLICY = '260902a'
const DEFAULT_ASSET_BASE = 'https://ai-img.10118899.xyz/'

const BASE_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
  Referer: `${ORIGIN}/`,
  Origin: ORIGIN,
}

let cachedConfig = null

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

  const posChars =
    (v4p && v4p.caption && Array.isArray(v4p.caption.char_captions) && v4p.caption.char_captions) || []
  const negChars =
    (v4n && v4n.caption && Array.isArray(v4n.caption.char_captions) && v4n.caption.char_captions) || []
  const charCount = Math.max(posChars.length, negChars.length)
  const characters = []
  for (let i = 0; i < charCount; i++) {
    characters.push({
      index: i + 1,
      prompt: posChars[i]?.char_caption || '',
      negative: negChars[i]?.char_caption || '',
      centers: posChars[i]?.centers || negChars[i]?.centers || [],
    })
  }

  return {
    format: 'NAI',
    version,
    model: source || comment.model_name || fallbackModel || null,
    prompt: basePrompt,
    negative_prompt: baseNegative,
    characters,
    use_coords: v4p ? Boolean(v4p.use_coords) : null,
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
    parsed,
  }
  if (includeRaw) out.raw_ai_json = im.ai_json || null
  return out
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

async function cmdSearch(args, flags) {
  const cfg = await getConfig()
  const params = new URLSearchParams()
  if (args[0]) params.set('q', args[0])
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
  console.log(
    JSON.stringify(
      {
        endpoint: 'ai_works_search',
        total: data.total,
        page: data.page,
        returned: filtered.length,
        items: filtered,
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
      'Usage: aitag-cli.mjs author <userId-or-userName> [--exact] [--type NAI|SD|ComfyUI] [--r18 0|1|all] [--sort bookmarks|views|new] [--max-pages 5] [--limit 20]',
    )
  }
  const cfg = await getConfig()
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
  const sliced = filtered.slice(0, limit)

  console.log(
    JSON.stringify(
      {
        endpoint: 'ai_works_search (author)',
        query,
        sort: sortBy,
        pages_fetched: pagesFetched,
        total_reported: totalReported,
        matched_author_works: filtered.length,
        returned: sliced.length,
        items: sliced,
      },
      null,
      2,
    ),
  )
}

async function cmdRank(flags) {
  const cfg = await getConfig()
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
  if (data.error) {
    console.log(JSON.stringify(data, null, 2))
    return
  }
  const limit = Math.max(1, Number(flags.limit) || 10)
  const summarized = (data.items || []).map((it) => summarizeListItem(it))
  const filtered = filterItems(summarized, { type: flags.type, r18: flags.r18, limit })
  console.log(
    JSON.stringify(
      {
        endpoint,
        total: data.total,
        page: data.page,
        returned: filtered.length,
        items: filtered,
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

async function cmdDownload(args, flags) {
  const id = parseWorkId(args[0])
  const cfg = await getConfig()
  const data = await fetchJson(`${ORIGIN}/api/work/${id}`)
  const allImages = Array.isArray(data.images) ? data.images : []
  if (!allImages.length) throw new Error(`No images found for work ${id}`)

  const targets = flags.all ? allImages : [allImages[Number(flags.index) || 0]].filter(Boolean)
  const outDir = path.resolve(String(flags.out || path.join(os.tmpdir(), 'aitag-downloads', id)))
  fs.mkdirSync(outDir, { recursive: true })

  const results = []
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

  console.log(JSON.stringify({ work_id: id, downloaded: results }, null, 2))
}

async function main() {
  const { cmd, args, flags } = parseArgs(process.argv.slice(2))
  if (cmd === 'search') return cmdSearch(args, flags)
  if (cmd === 'author') return cmdAuthor(args, flags)
  if (cmd === 'rank') return cmdRank(flags)
  if (cmd === 'work') return cmdWork(args, flags)
  if (cmd === 'download') return cmdDownload(args, flags)
  console.error(
    [
      'Usage:',
      '  node aitag-cli.mjs search <query> [--prompt <p>] [--type NAI|SD|ComfyUI] [--r18 0|1|all] [--limit 10]',
      '  node aitag-cli.mjs author <userId-or-userName> [--exact] [--type NAI|SD|ComfyUI] [--r18 0|1|all] [--sort bookmarks|views|new] [--max-pages 5] [--limit 20]',
      '  node aitag-cli.mjs rank [--mode real|fixed|monthly] [--month YYYY-MM|older] [--type NAI|SD|ComfyUI] [--r18 0|1|all] [--limit 10]',
      '  node aitag-cli.mjs work <id-or-url> [--index 0] [--all-images] [--raw]',
      '  node aitag-cli.mjs download <id-or-url> [--out <dir>] [--index 0 | --all]',
    ].join('\n'),
  )
  process.exit(1)
}

main().catch((err) => {
  console.error('ERROR:', err && err.message ? err.message : err)
  process.exit(1)
})
