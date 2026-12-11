import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import manifest from '../vscodeIconsManifest.json'
import { resolveVscodeIconFilename, getVscodeIconUrl, VSCODE_ICONS_BASE_PATH } from '../vscodeIcons'

describe('vscodeIcons resolver', () => {
  it('resolves named directories for both closed and opened states', () => {
    expect(resolveVscodeIconFilename({ name: 'docs', kind: 'dir', open: false })).toBe('folder_type_docs.svg')
    expect(resolveVscodeIconFilename({ name: 'docs', kind: 'dir', open: true })).toBe('folder_type_docs_opened.svg')
    expect(resolveVscodeIconFilename({ name: 'exports', kind: 'dir', open: false })).toBe('folder_type_dist.svg')
    expect(resolveVscodeIconFilename({ name: 'output', kind: 'dir', open: true })).toBe('folder_type_dist_opened.svg')
    expect(resolveVscodeIconFilename({ name: 'electron', kind: 'dir', open: false })).toBe('folder_type_electron.svg')
    expect(resolveVscodeIconFilename({ name: 'e2e', kind: 'dir', open: false })).toBe('folder_type_e2e.svg')
    expect(resolveVscodeIconFilename({ name: 'SRC', kind: 'dir', open: false })).toBe('folder_type_src.svg')
  })

  it('resolves unknown directories to default warm folder icons', () => {
    expect(resolveVscodeIconFilename({ name: '新建文件夹', kind: 'dir', open: false })).toBe('default_folder.svg')
    expect(resolveVscodeIconFilename({ name: '新建文件夹', kind: 'dir', open: true })).toBe('default_folder_opened.svg')
    expect(resolveVscodeIconFilename({ name: '_crop', kind: 'dir', open: false })).toBe('default_folder.svg')
  })

  it('resolves workspace root directories to root folder icons', () => {
    expect(resolveVscodeIconFilename({ name: '新建文件夹', kind: 'dir', open: false, isRoot: true })).toBe(
      'default_root_folder.svg',
    )
    expect(resolveVscodeIconFilename({ name: '新建文件夹', kind: 'dir', open: true, isRoot: true })).toBe(
      'default_root_folder_opened.svg',
    )
  })

  it('resolves the synthetic __attachments__ root to asset folder icons', () => {
    expect(
      resolveVscodeIconFilename({ name: 'Attachments', kind: 'dir', open: false, path: '__attachments__' }),
    ).toBe('folder_type_asset.svg')
    expect(
      resolveVscodeIconFilename({ name: 'Attachments', kind: 'dir', open: true, path: '__attachments__' }),
    ).toBe('folder_type_asset_opened.svg')
  })

  it('resolves exact fileNames before extension fallback', () => {
    expect(resolveVscodeIconFilename({ name: 'package.json', kind: 'file' })).toBe('file_type_npm.svg')
    expect(resolveVscodeIconFilename({ name: 'tsconfig.json', kind: 'file' })).toBe('file_type_tsconfig.svg')
    expect(resolveVscodeIconFilename({ name: '.gitignore', kind: 'file' })).toBe('file_type_git.svg')
    expect(resolveVscodeIconFilename({ name: 'Dockerfile', kind: 'file' })).toBe('file_type_docker.svg')
  })

  it('resolves compound extensions before single extensions', () => {
    expect(resolveVscodeIconFilename({ name: 'types.d.ts', kind: 'file' })).toBe('file_type_typescriptdef.svg')
    expect(resolveVscodeIconFilename({ name: 'App.test.ts', kind: 'file' })).toBe('file_type_testts.svg')
    expect(resolveVscodeIconFilename({ name: 'Widget.spec.tsx', kind: 'file' })).toBe('file_type_testts.svg')
  })

  it('resolves common code, document, and media extensions accurately', () => {
    expect(resolveVscodeIconFilename({ name: 'BUILDING.md', kind: 'file' })).toBe('file_type_markdown.svg')
    expect(resolveVscodeIconFilename({ name: 'report.pdf', kind: 'file' })).toBe('file_type_pdf.svg')
    expect(resolveVscodeIconFilename({ name: 'spec.docx', kind: 'file' })).toBe('file_type_word.svg')
    expect(resolveVscodeIconFilename({ name: 'pricing.xlsx', kind: 'file' })).toBe('file_type_excel.svg')
    expect(resolveVscodeIconFilename({ name: 'bundle.zip', kind: 'file' })).toBe('file_type_zip.svg')
    expect(resolveVscodeIconFilename({ name: 'S01.png', kind: 'file' })).toBe('file_type_image.svg')
    expect(resolveVscodeIconFilename({ name: '_master.jpg', kind: 'file' })).toBe('file_type_image.svg')
    expect(resolveVscodeIconFilename({ name: 'shot.mp4', kind: 'file' })).toBe('file_type_video.svg')
    expect(resolveVscodeIconFilename({ name: 'bgm.mp3', kind: 'file' })).toBe('file_type_audio.svg')
    expect(resolveVscodeIconFilename({ name: 'index.ts', kind: 'file' })).toBe('file_type_typescript.svg')
    expect(resolveVscodeIconFilename({ name: 'App.tsx', kind: 'file' })).toBe('file_type_reactts.svg')
    expect(resolveVscodeIconFilename({ name: 'styles.css', kind: 'file' })).toBe('file_type_css.svg')
    expect(resolveVscodeIconFilename({ name: 'data.json', kind: 'file' })).toBe('file_type_json.svg')
    expect(resolveVscodeIconFilename({ name: 'data.jsonl', kind: 'file' })).toBe('file_type_json.svg')
    expect(resolveVscodeIconFilename({ name: 'script.py', kind: 'file' })).toBe('file_type_python.svg')
    expect(resolveVscodeIconFilename({ name: 'deploy.yml', kind: 'file' })).toBe('file_type_yaml.svg')
    expect(resolveVscodeIconFilename({ name: 'run.ps1', kind: 'file' })).toBe('file_type_powershell.svg')
  })

  it('falls back to default_file.svg for unknown extensions and builds relative public URLs', () => {
    expect(resolveVscodeIconFilename({ name: 'mystery.unknownext123', kind: 'file' })).toBe('default_file.svg')
    expect(resolveVscodeIconFilename({ name: 'NO_EXTENSION_FILE', kind: 'file' })).toBe('default_file.svg')
    expect(getVscodeIconUrl({ name: 'README.md', kind: 'file' })).toBe(
      `${VSCODE_ICONS_BASE_PATH}file_type_markdown.svg`,
    )
  })

  it('ships every SVG referenced by vscodeIconsManifest.json under src/renderer/public/vscode-icons', () => {
    const publicDir = path.resolve(__dirname, '../../../../public/vscode-icons')
    const allReferenced = new Set<string>([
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

    const missing: string[] = []
    for (const filename of allReferenced) {
      if (!fs.existsSync(path.join(publicDir, filename))) {
        missing.push(filename)
      }
    }
    expect(missing).toEqual([])
    expect(fs.existsSync(path.join(publicDir, 'LICENSE.txt'))).toBe(true)
  })
})
