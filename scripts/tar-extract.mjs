/**
 * Minimal, dependency-free tar(.gz) reader for the runtime-asset fetchers.
 *
 * Why this exists: Codex ships its macOS binaries as `codex-<triple>.tar.gz`
 * (each archive holds exactly one executable). `fetch-codex.ts` has to run on a
 * Windows dev box and on the Windows release runner as well as on macOS, and the
 * system `tar` is not a contract we can lean on there (Windows' bsdtar chokes on
 * some Unix modes/paths, and a missing binary would only show up at build time).
 * Reading the archive in Node keeps the result identical on every host.
 *
 * Scope is deliberately narrow: we read archives that the upstream release
 * pipeline produced and whose SHA-256 was already verified by the caller. This is
 * a reader for "pull one regular file out", not a general extractor — it never
 * writes to disk, never follows links, and refuses anything it does not
 * understand instead of guessing.
 *
 * Supported: ustar headers (incl. the `prefix` field), GNU long names (`L`), PAX
 * extended headers (`x`, `path` / `size` keys; `g` global headers are skipped).
 */
import { gunzipSync } from 'node:zlib'

const BLOCK = 512

function readCString(buf, start, length) {
  let end = start
  const limit = start + length
  while (end < limit && buf[end] !== 0) end += 1
  return buf.toString('utf8', start, end)
}

function readNumber(buf, start, length) {
  // GNU base-256 (high bit set) for sizes that do not fit the octal field.
  if (buf[start] & 0x80) {
    let value = buf[start] & 0x7f
    for (let i = start + 1; i < start + length; i += 1) value = value * 256 + buf[i]
    if (!Number.isSafeInteger(value)) throw new Error('tar: numeric field out of range')
    return value
  }
  const text = readCString(buf, start, length).trim()
  if (text === '') return 0
  if (!/^[0-7]+$/.test(text)) throw new Error(`tar: invalid octal field "${text}"`)
  return Number.parseInt(text, 8)
}

function isZeroBlock(buf, offset) {
  for (let i = offset; i < offset + BLOCK; i += 1) if (buf[i] !== 0) return false
  return true
}

function checksumOk(buf, offset) {
  const stored = readNumber(buf, offset + 148, 8)
  let sum = 0
  for (let i = 0; i < BLOCK; i += 1) {
    sum += i >= 148 && i < 156 ? 0x20 : buf[offset + i]
  }
  return sum === stored
}

/** Parse PAX `<len> <key>=<value>\n` records. */
function parsePax(data) {
  const out = {}
  let pos = 0
  while (pos < data.length) {
    const space = data.indexOf(0x20, pos)
    if (space === -1) break
    const length = Number.parseInt(data.toString('utf8', pos, space), 10)
    if (!Number.isInteger(length) || length <= 0 || pos + length > data.length) {
      throw new Error('tar: malformed PAX record')
    }
    const record = data.toString('utf8', space + 1, pos + length - 1) // drop trailing \n
    const eq = record.indexOf('=')
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1)
    pos += length
  }
  return out
}

/**
 * Walk an uncompressed tar buffer.
 * @returns {Array<{ name: string, size: number, type: string, start: number }>}
 *   `start` is the offset of the entry's data inside `tar`.
 */
export function listTarEntries(tar) {
  const entries = []
  let offset = 0
  let longName = null
  let pax = null

  while (offset + BLOCK <= tar.length) {
    if (isZeroBlock(tar, offset)) break
    if (!checksumOk(tar, offset)) {
      throw new Error(`tar: header checksum mismatch at offset ${offset}`)
    }
    const type = String.fromCharCode(tar[offset + 156] || 0x30) // NUL means regular file
    let size = readNumber(tar, offset + 124, 12)
    let name = readCString(tar, offset, 100)
    const isUstar = tar.toString('latin1', offset + 257, offset + 262) === 'ustar'
    if (isUstar) {
      const prefix = readCString(tar, offset + 345, 155)
      if (prefix) name = `${prefix}/${name}`
    }
    const start = offset + BLOCK
    if (pax?.size !== undefined) size = Number.parseInt(pax.size, 10)
    if (!Number.isSafeInteger(size) || size < 0 || start + size > tar.length) {
      throw new Error(`tar: entry "${name}" runs past the end of the archive (truncated?)`)
    }
    const next = start + Math.ceil(size / BLOCK) * BLOCK

    if (type === 'L') {
      longName = readCString(tar, start, size)
    } else if (type === 'x') {
      pax = parsePax(tar.subarray(start, start + size))
    } else if (type === 'g') {
      // global PAX header: nothing we need
    } else {
      if (pax?.path) name = pax.path
      else if (longName) name = longName
      entries.push({ name, size, type, start })
      longName = null
      pax = null
    }
    offset = next
  }
  return entries
}

/**
 * Pull the single regular file whose basename satisfies `matchBasename` out of a
 * `.tar.gz` (or `.tgz`) buffer.
 *
 * Throws when there is no match or more than one: an ambiguous archive means the
 * upstream layout changed, and picking "the first one" would ship the wrong file.
 * macOS AppleDouble sidecars (`._name`) and directories are ignored.
 *
 * @param {Buffer} gzBytes
 * @param {(basename: string) => boolean} matchBasename
 * @returns {Buffer}
 */
export function extractFileFromTarGz(gzBytes, matchBasename) {
  const tar = gunzipSync(gzBytes)
  const matches = listTarEntries(tar).filter((entry) => {
    if (entry.type !== '0') return false // regular files only: no links, dirs, devices
    const base = entry.name.split('/').pop() ?? ''
    if (base.startsWith('._')) return false
    return matchBasename(base)
  })
  if (matches.length === 0) {
    const have = listTarEntries(tar).map((entry) => entry.name).join(', ') || '<empty>'
    throw new Error(`tar: no matching file in archive (contains: ${have})`)
  }
  if (matches.length > 1) {
    throw new Error(`tar: ${matches.length} files match (${matches.map((m) => m.name).join(', ')}); refusing to guess`)
  }
  const [entry] = matches
  return Buffer.from(tar.subarray(entry.start, entry.start + entry.size))
}
