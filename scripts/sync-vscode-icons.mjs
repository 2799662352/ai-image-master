import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const vsixPath = process.argv[2]

if (!vsixPath) {
  console.error('Usage: node scripts/sync-vscode-icons.mjs <path-to-vscode-icons.vsix>')
  process.exit(1)
}

const outIconsDir = path.join(repoRoot, 'src/renderer/public/vscode-icons')
const outManifestPath = path.join(
  repoRoot,
  'src/renderer/src/features/file-explorer/vscodeIconsManifest.json',
)

const buf = fs.readFileSync(vsixPath)
const zip = await JSZip.loadAsync(buf)

const vsTheme = JSON.parse(
  await zip.file('extension/dist/src/vsicons-icon-theme.json').async('string'),
)
const zedThemeRaw = JSON.parse(
  await zip.file('extension/dist/src/vsicons-icon-theme-zed.json').async('string'),
)
const darkZed = zedThemeRaw.themes.find((t) => t.appearance === 'dark')
const defs = vsTheme.iconDefinitions

function resolveSvgFilename(iconId) {
  if (!iconId) return null
  const def = defs[iconId]
  if (!def || !def.iconPath) return null
  return path.posix.basename(def.iconPath)
}

function buildMap(source) {
  const out = {}
  for (const [key, iconId] of Object.entries(source || {})) {
    const svg = resolveSvgFilename(iconId)
    if (svg) out[key.toLowerCase()] = svg
  }
  return out
}

// Start from Zed's full language-resolved file_suffixes so VS Code languageId-backed
// extensions (.md, .ts, .tsx, .js, .json, .py, .yml, .sh, .ps1, etc.) are covered,
// then layer VS Code's authoritative fileExtensions + languageId overrides on top.
const fileExtensions = {
  ...buildMap(darkZed?.file_suffixes),
  ...buildMap(vsTheme.fileExtensions),
}

// Fix Zed manifest quirks where VS Code languageIds are authoritative
for (const langKey of ['css', 'postcss']) {
  const svg = resolveSvgFilename(vsTheme.languageIds?.[langKey])
  if (svg) fileExtensions[langKey] = svg
}

// Extra common media/data extensions that users encounter in CATIMATION workspaces
const extraExtensionFallbacks = {
  jsonl: resolveSvgFilename(vsTheme.languageIds?.json),
  avif: resolveSvgFilename(vsTheme.fileExtensions?.webp),
  heic: resolveSvgFilename(vsTheme.fileExtensions?.jpg),
  heif: resolveSvgFilename(vsTheme.fileExtensions?.jpg),
  m4a: resolveSvgFilename(vsTheme.fileExtensions?.mp3),
  flac: resolveSvgFilename(vsTheme.fileExtensions?.mp3),
  aac: resolveSvgFilename(vsTheme.fileExtensions?.mp3),
  opus: resolveSvgFilename(vsTheme.fileExtensions?.mp3),
  mkv: resolveSvgFilename(vsTheme.fileExtensions?.mp4),
  m4v: resolveSvgFilename(vsTheme.fileExtensions?.mp4),
  tsv: resolveSvgFilename(vsTheme.fileExtensions?.csv),
  cmd: resolveSvgFilename(vsTheme.languageIds?.bat),
  psm1: resolveSvgFilename(vsTheme.languageIds?.powershell),
  psd1: resolveSvgFilename(vsTheme.languageIds?.powershell),
}
for (const [ext, svg] of Object.entries(extraExtensionFallbacks)) {
  if (svg && !fileExtensions[ext]) fileExtensions[ext] = svg
}

const fileNames = {
  ...buildMap(darkZed?.file_stems),
  ...buildMap(vsTheme.fileNames),
}

const folderNames = buildMap(vsTheme.folderNames)
const folderNamesExpanded = buildMap(vsTheme.folderNamesExpanded)

// Attachments pseudo-root uses the assets folder icon for clear visual distinction
const assetFolder = folderNames.assets
const assetFolderOpen = folderNamesExpanded.assets
if (assetFolder && !folderNames.attachments) folderNames.attachments = assetFolder
if (assetFolderOpen && !folderNamesExpanded.attachments) {
  folderNamesExpanded.attachments = assetFolderOpen
}

function sortKeys(obj) {
  const sorted = {}
  for (const k of Object.keys(obj).sort()) sorted[k] = obj[k]
  return sorted
}

const manifest = {
  defaultFile: resolveSvgFilename(vsTheme.file),
  defaultFolder: resolveSvgFilename(vsTheme.folder),
  defaultFolderOpened: resolveSvgFilename(vsTheme.folderExpanded),
  defaultRootFolder: resolveSvgFilename(vsTheme.rootFolder),
  defaultRootFolderOpened: resolveSvgFilename(vsTheme.rootFolderExpanded),
  folderNames: sortKeys(folderNames),
  folderNamesExpanded: sortKeys(folderNamesExpanded),
  fileNames: sortKeys(fileNames),
  fileExtensions: sortKeys(fileExtensions),
}

const referencedSvgs = new Set([
  manifest.defaultFile,
  manifest.defaultFolder,
  manifest.defaultFolderOpened,
  manifest.defaultRootFolder,
  manifest.defaultRootFolderOpened,
  ...Object.values(manifest.folderNames),
  ...Object.values(manifest.folderNamesExpanded),
  ...Object.values(manifest.fileNames),
  ...Object.values(manifest.fileExtensions),
])

fs.rmSync(outIconsDir, { recursive: true, force: true })
fs.mkdirSync(outIconsDir, { recursive: true })

let written = 0
let totalBytes = 0
for (const svgName of [...referencedSvgs].sort()) {
  const entry = zip.file(`extension/icons/${svgName}`)
  if (!entry) {
    throw new Error(`Missing SVG in VSIX: extension/icons/${svgName}`)
  }
  const data = await entry.async('nodebuffer')
  fs.writeFileSync(path.join(outIconsDir, svgName), data)
  written += 1
  totalBytes += data.length
}

const licenseEntry = zip.file('extension/LICENSE.txt')
if (licenseEntry) {
  const lic = await licenseEntry.async('nodebuffer')
  fs.writeFileSync(path.join(outIconsDir, 'LICENSE.txt'), lic)
}

fs.writeFileSync(outManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

console.log(
  `Synced vscode-icons: ${written} SVGs (${(totalBytes / 1024 / 1024).toFixed(2)} MB), ` +
    `${Object.keys(manifest.folderNames).length} folders, ` +
    `${Object.keys(manifest.fileNames).length} fileNames, ` +
    `${Object.keys(manifest.fileExtensions).length} fileExtensions.`,
)
