import manifestData from './vscodeIconsManifest.json'

type VscodeIconsManifest = {
  defaultFile: string
  defaultFolder: string
  defaultFolderOpened: string
  defaultRootFolder: string
  defaultRootFolderOpened: string
  folderNames: Record<string, string>
  folderNamesExpanded: Record<string, string>
  fileNames: Record<string, string>
  fileExtensions: Record<string, string>
}

const manifest = manifestData as VscodeIconsManifest

export const VSCODE_ICONS_BASE_PATH = './vscode-icons/'

export type ResolveIconOptions = {
  name: string
  kind: 'file' | 'dir'
  open?: boolean
  isRoot?: boolean
  path?: string
}

/**
 * Resolve a file or directory entry to its `vscode-icons` SVG filename using
 * VS Code's standard precedence:
 *  - Directories: synthetic `__attachments__` → workspace root folder icon →
 *    exact lowercase folder name (closed/opened) → default folder icon.
 *  - Files: exact lowercase filename → longest compound extension →
 *    single extension → default file icon.
 */
export function resolveVscodeIconFilename(opts: ResolveIconOptions): string {
  const lower = opts.name.trim().toLowerCase()

  if (opts.kind === 'dir') {
    if (opts.path === '__attachments__') {
      const icon = opts.open
        ? manifest.folderNamesExpanded.attachments
        : manifest.folderNames.attachments
      if (icon) return icon
      return opts.open ? manifest.defaultFolderOpened : manifest.defaultFolder
    }

    if (opts.isRoot) {
      return opts.open ? manifest.defaultRootFolderOpened : manifest.defaultRootFolder
    }

    const named = opts.open ? manifest.folderNamesExpanded[lower] : manifest.folderNames[lower]
    if (named) return named
    return opts.open ? manifest.defaultFolderOpened : manifest.defaultFolder
  }

  if (lower.length > 0) {
    const exact = manifest.fileNames[lower]
    if (exact) return exact

    let dot = lower.indexOf('.')
    while (dot !== -1 && dot < lower.length - 1) {
      const ext = lower.slice(dot + 1)
      const byExt = manifest.fileExtensions[ext]
      if (byExt) return byExt
      dot = lower.indexOf('.', dot + 1)
    }
  }

  return manifest.defaultFile
}

export function getVscodeIconUrl(opts: ResolveIconOptions): string {
  return `${VSCODE_ICONS_BASE_PATH}${resolveVscodeIconFilename(opts)}`
}

export function VscodeIcon({
  name,
  kind,
  open,
  isRoot,
  path,
  className = 'h-4 w-4 shrink-0 select-none',
}: ResolveIconOptions & { className?: string }) {
  const filename = resolveVscodeIconFilename({ name, kind, open, isRoot, path })
  return (
    <img
      src={`${VSCODE_ICONS_BASE_PATH}${filename}`}
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="async"
      data-vscode-icon={filename}
      className={className}
    />
  )
}
