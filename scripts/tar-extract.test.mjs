/**
 * tar-extract.mjs —— macOS 版 Codex 等运行时资产是 tar.gz,抓取脚本靠它取出里面唯一的可执行文件。
 * 取错文件 = 打进安装包的是别的东西,所以「歧义就报错、残缺就报错」是核心不变式。
 *
 * 用合成 tar 覆盖:普通文件、ustar prefix、GNU 长名(L)、PAX(x / g)、macOS AppleDouble(`._x`)、
 * 目录 / 符号链接不被误取、多匹配拒绝、无匹配报出内容清单、截断、校验和损坏。
 *
 * 跑法:node --test scripts/tar-extract.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'

import { extractFileFromTarGz, listTarEntries } from './tar-extract.mjs'

const BLOCK = 512

function octal(value, length) {
  return value.toString(8).padStart(length - 1, '0') + '\0'
}

/** Build one 512-byte ustar header (checksum filled in). */
function header({ name, size = 0, type = '0', prefix = '', ustar = true }) {
  const buf = Buffer.alloc(BLOCK)
  buf.write(name, 0, 100, 'utf8')
  buf.write(octal(0o755, 8), 100, 8, 'latin1')
  buf.write(octal(0, 8), 108, 8, 'latin1')
  buf.write(octal(0, 8), 116, 8, 'latin1')
  buf.write(octal(size, 12), 124, 12, 'latin1')
  buf.write(octal(0, 12), 136, 12, 'latin1')
  buf.write('        ', 148, 8, 'latin1') // checksum placeholder = 8 spaces
  buf.write(type, 156, 1, 'latin1')
  if (ustar) {
    buf.write('ustar\0', 257, 6, 'latin1')
    buf.write('00', 263, 2, 'latin1')
    if (prefix) buf.write(prefix, 345, 155, 'utf8')
  }
  let sum = 0
  for (const byte of buf) sum += byte
  buf.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1')
  return buf
}

function padded(data) {
  const out = Buffer.alloc(Math.ceil(data.length / BLOCK) * BLOCK)
  data.copy(out)
  return out
}

function entry(spec, data = Buffer.alloc(0)) {
  return Buffer.concat([header({ ...spec, size: data.length }), padded(data)])
}

const END = Buffer.alloc(BLOCK * 2)
const tarOf = (...parts) => Buffer.concat([...parts, END])
const gz = (tar) => gzipSync(tar)
const bin = (text) => Buffer.from(text, 'utf8')
const is = (name) => (base) => base === name

test('取出唯一匹配的普通文件,内容逐字节一致(含非 UTF-8 字节、跨块)', () => {
  const payload = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0xff, 0x00, 0xfe]), Buffer.alloc(1300, 0xab)])
  const out = extractFileFromTarGz(gz(tarOf(entry({ name: 'codex-aarch64-apple-darwin' }, payload))), is('codex-aarch64-apple-darwin'))
  assert.ok(out.equals(payload))
})

test('size 恰好是 512 的整数倍 / 0 字节文件都能正确定位下一条', () => {
  const exact = Buffer.alloc(BLOCK, 7)
  const tar = tarOf(
    entry({ name: 'a' }, exact),
    entry({ name: 'empty' }),
    entry({ name: 'target' }, bin('payload')),
  )
  assert.equal(extractFileFromTarGz(gz(tar), is('target')).toString(), 'payload')
  assert.equal(extractFileFromTarGz(gz(tar), is('empty')).length, 0)
  assert.ok(extractFileFromTarGz(gz(tar), is('a')).equals(exact))
})

test('只按 basename 匹配;目录前缀(./、dir/)不影响', () => {
  const tar = tarOf(
    entry({ name: './', type: '5' }),
    entry({ name: './bin/codex-x' }, bin('X')),
  )
  assert.equal(extractFileFromTarGz(gz(tar), is('codex-x')).toString(), 'X')
})

test('ustar prefix 字段会拼进路径', () => {
  const tar = tarOf(entry({ name: 'file', prefix: 'some/long/dir' }, bin('P')))
  const [e] = listTarEntries(Buffer.concat([tar]))
  assert.equal(e.name, 'some/long/dir/file')
  assert.equal(extractFileFromTarGz(gz(tar), is('file')).toString(), 'P')
})

test('GNU 长名(L)作用于下一条,且不会泄漏到再下一条', () => {
  const longName = `${'d/'.repeat(80)}real-name`
  const tar = tarOf(
    entry({ name: '././@LongLink', type: 'L' }, Buffer.concat([bin(longName), Buffer.from([0])])),
    entry({ name: 'truncated-placeholder' }, bin('A')),
    entry({ name: 'next' }, bin('B')),
  )
  const names = listTarEntries(tar).map((e) => e.name)
  assert.deepEqual(names, [longName, 'next'])
  assert.equal(extractFileFromTarGz(gz(tar), is('real-name')).toString(), 'A')
})

test('PAX 扩展头(x)的 path 生效;全局头(g)被跳过', () => {
  const record = (key, value) => {
    const body = ` ${key}=${value}\n`
    let len = body.length + 1
    while (`${len}${body}`.length !== len) len += 1
    return `${len}${body}`
  }
  const tar = tarOf(
    entry({ name: 'pax-global', type: 'g' }, bin(record('comment', 'hi'))),
    entry({ name: 'PaxHeader/x', type: 'x' }, bin(record('path', 'deep/er/the-real-one'))),
    entry({ name: 'short' }, bin('Z')),
  )
  assert.deepEqual(listTarEntries(tar).map((e) => e.name), ['deep/er/the-real-one'])
  assert.equal(extractFileFromTarGz(gz(tar), is('the-real-one')).toString(), 'Z')
})

test('macOS AppleDouble(`._name`)旁路文件不算匹配', () => {
  const tar = tarOf(
    entry({ name: '._codex' }, bin('junk-metadata')),
    entry({ name: 'codex' }, bin('REAL')),
  )
  assert.equal(extractFileFromTarGz(gz(tar), (b) => b === 'codex' || b === '._codex').toString(), 'REAL')
})

test('符号链接 / 目录 / 硬链接即使名字匹配也不会被取出', () => {
  const tar = tarOf(
    entry({ name: 'codex', type: '2' }), // symlink
    entry({ name: 'codex-dir', type: '5' }),
    entry({ name: 'codex-hard', type: '1' }),
  )
  assert.throws(() => extractFileFromTarGz(gz(tar), () => true), /no matching file/)
})

test('多个匹配 → 拒绝猜测', () => {
  const tar = tarOf(entry({ name: 'a/codex' }, bin('1')), entry({ name: 'b/codex' }, bin('2')))
  assert.throws(() => extractFileFromTarGz(gz(tar), is('codex')), /2 files match.*refusing to guess/)
})

test('无匹配 → 报错里列出归档实际内容,方便看出上游改了布局', () => {
  const tar = tarOf(entry({ name: 'something-else' }, bin('x')))
  assert.throws(() => extractFileFromTarGz(gz(tar), is('codex')), /no matching file.*something-else/)
})

test('空归档 → 明确报「无匹配」,不是崩溃', () => {
  assert.throws(() => extractFileFromTarGz(gz(END), is('codex')), /no matching file.*<empty>/)
})

test('数据被截断 → 报错而不是返回半个文件', () => {
  const full = tarOf(entry({ name: 'codex' }, Buffer.alloc(3000, 1)))
  const truncated = full.subarray(0, BLOCK + 1000)
  assert.throws(() => extractFileFromTarGz(gz(truncated), is('codex')), /runs past the end|truncated/)
})

test('头部校验和损坏 → 报错', () => {
  const tar = tarOf(entry({ name: 'codex' }, bin('x')))
  tar[10] ^= 0xff // flip a byte inside the name
  assert.throws(() => extractFileFromTarGz(gz(tar), is('codex')), /checksum mismatch/)
})

test('不是 gzip → 由 zlib 抛错,不吞掉', () => {
  assert.throws(() => extractFileFromTarGz(Buffer.from('definitely not gzip'), () => true))
})

test('size 字段用 GNU base-256 编码(高位置 1)也能读', () => {
  const payload = bin('base256')
  const h = header({ name: 'big', size: 0 })
  const field = Buffer.alloc(12)
  field[0] = 0x80
  field.writeUIntBE(payload.length, 6, 6)
  field.copy(h, 124)
  // checksum must be recomputed after editing the header
  h.write('        ', 148, 8, 'latin1')
  let sum = 0
  for (const byte of h) sum += byte
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1')
  const tar = tarOf(Buffer.concat([h, padded(payload)]))
  assert.equal(extractFileFromTarGz(gz(tar), is('big')).toString(), 'base256')
})
