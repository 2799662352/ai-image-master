import { useEffect, useCallback, useRef } from 'react'
import { FolderPlus } from 'lucide-react'
import { useFileExplorerStore } from './store'
import { FileTreeNode } from './FileTreeNode'
import { CloseIcon, FolderIcon, FileIcon } from './icons'
import type { FileNode } from './types'

function NewFileGlyph() {
  return <FileIcon className="opacity-70" />
}
function NewFolderGlyph() {
  return <FolderIcon className="opacity-70" />
}
function CollapseAllGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
      <path d="M3 5 L7 9 L11 5" />
      <path d="M3 9 L7 13 L11 9" opacity="0.5" />
    </svg>
  )
}

function RefreshGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4">
      <path d="M12 7a5 5 0 1 1-1.5-3.5" strokeLinecap="round" />
      <path d="M12 1.5 V4.5 H9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function FileTree() {
  const workspaceRoot = useFileExplorerStore((s) => s.workspaceRoot)
  const workspaceTree = useFileExplorerStore((s) => s.workspaceTree)
  const attachmentsTree = useFileExplorerStore((s) => s.attachmentsTree)
  const loadWorkspaceFolders = useFileExplorerStore((s) => s.loadWorkspaceFolders)
  const pickWorkspaceFolder = useFileExplorerStore((s) => s.pickWorkspaceFolder)
  const removeWorkspaceFolder = useFileExplorerStore((s) => s.removeWorkspaceFolder)
  const refreshAttachmentsTree = useFileExplorerStore((s) => s.refreshAttachmentsTree)
  const refreshTree = useFileExplorerStore((s) => s.refreshTree)
  const collapseAllDirs = useFileExplorerStore((s) => s.collapseAllDirs)
  const treeScrollTop = useFileExplorerStore((s) => s.treeScrollTop)
  const treeRestoreToken = useFileExplorerStore((s) => s.treeRestoreToken)
  const setTreeScrollTop = useFileExplorerStore((s) => s.setTreeScrollTop)
  const ensureSubscriptions = useFileExplorerStore((s) => s.ensureSubscriptions)
  const startNewNode = useFileExplorerStore((s) => s.startNewNode)
  const selectedPaths = useFileExplorerStore((s) => s.selectedPaths)
  const clipboard = useFileExplorerStore((s) => s.clipboard)

  const treeScrollRef = useRef<HTMLDivElement>(null)
  const lastScrollTopRef = useRef<number>(treeScrollTop)
  const scrollSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const restoredTokenRef = useRef<number>(-1)

  useEffect(() => {
    // First-paint pull. After this, the live attachments:changed IPC bridge
    // (set up by ensureSubscriptions) keeps the panel in sync. Without that
    // bridge the panel froze on whatever was visible at mount and never
    // reflected new chat uploads — the bug being fixed here.
    ensureSubscriptions()
    void refreshAttachmentsTree().catch(() => {
      // A delayed attachment index must not prevent browsing workspace files.
    })
  }, [ensureSubscriptions, refreshAttachmentsTree])

  useEffect(() => {
    if (workspaceRoot && workspaceTree.length === 0) void loadWorkspaceFolders()
  }, [loadWorkspaceFolders, workspaceRoot, workspaceTree.length])

  // Restore saved scroll position once tree content is mounted or after
  // loadWorkspaceFolders finishes hydrating persisted expanded subtrees.
  // Mark `restoredTokenRef` ONLY inside `apply()` so if a fast state update
  // (like `refreshAttachmentsTree`) cancels the pending rAF before it fires,
  // the re-run still applies the saved scroll offset.
  useEffect(() => {
    if (workspaceTree.length === 0 && attachmentsTree.length === 0) return
    if (restoredTokenRef.current === treeRestoreToken) return
    const saved = useFileExplorerStore.getState().treeScrollTop
    if (saved <= 0) {
      restoredTokenRef.current = treeRestoreToken
      return
    }
    const apply = (): void => {
      if (treeScrollRef.current) {
        treeScrollRef.current.scrollTop = saved
        lastScrollTopRef.current = saved
        restoredTokenRef.current = treeRestoreToken
      }
    }
    if (typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(apply)
      return () => cancelAnimationFrame(id)
    }
    apply()
    return undefined
  }, [treeRestoreToken, workspaceTree.length, attachmentsTree.length])

  // Flush the latest scroll position on unmount and before app/window close so
  // exiting right after scrolling never loses the user's position.
  useEffect(() => {
    const flushScroll = (): void => {
      if (scrollSaveTimerRef.current) {
        clearTimeout(scrollSaveTimerRef.current)
        scrollSaveTimerRef.current = null
      }
      const el = treeScrollRef.current
      const current = el ? el.scrollTop : lastScrollTopRef.current
      if (current !== useFileExplorerStore.getState().treeScrollTop) {
        setTreeScrollTop(current)
      }
    }
    window.addEventListener('beforeunload', flushScroll)
    window.addEventListener('pagehide', flushScroll)
    return () => {
      window.removeEventListener('beforeunload', flushScroll)
      window.removeEventListener('pagehide', flushScroll)
      flushScroll()
    }
  }, [setTreeScrollTop])

  const onTreeScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const top = e.currentTarget.scrollTop
      lastScrollTopRef.current = top
      if (scrollSaveTimerRef.current) clearTimeout(scrollSaveTimerRef.current)
      scrollSaveTimerRef.current = setTimeout(() => {
        scrollSaveTimerRef.current = null
        setTreeScrollTop(top)
      }, 120)
    },
    [setTreeScrollTop],
  )

  const startAtRoot = useCallback(
    (kind: 'file' | 'dir') => {
      // 优先在选中的目录下创建；否则在第一个 workspace 根目录下
      const sel = selectedPaths[0]
      let parent: string | null = null
      let source: 'workspace' | 'attachments' = 'workspace'
      if (sel) {
        const node = findNode(workspaceTree, sel) ?? findNode(attachmentsTree, sel)
        if (node) {
          source = node.source
          parent = node.kind === 'dir' ? node.path : parentDir(node.path)
        }
      }
      if (!parent && workspaceTree[0]) {
        parent = workspaceTree[0].path
        source = 'workspace'
      }
      if (parent) void startNewNode(parent, kind, source)
    },
    [selectedPaths, workspaceTree, attachmentsTree, startNewNode],
  )

  return (
    <div
      ref={treeScrollRef}
      role="tree"
      onScroll={onTreeScroll}
      className="@container flex h-full flex-col gap-2 overflow-auto py-2 text-cyan-100/80"
    >
      <div>
        <div className="flex items-center justify-between px-2 text-xs uppercase tracking-wider text-zinc-400 @max-[240px]:px-1 @max-[240px]:tracking-normal">
          <span>Workspace</span>
          <div className="flex items-center gap-1 normal-case tracking-normal @max-[240px]:gap-0">
            <button
              type="button"
              onClick={() => startAtRoot('file')}
              title="新建文件"
              aria-label="新建文件"
              className="rounded p-1 text-cyan-200/70 hover:bg-cyan-500/10 hover:text-cyan-100"
            >
              <NewFileGlyph />
            </button>
            <button
              type="button"
              onClick={() => startAtRoot('dir')}
              title="新建文件夹"
              aria-label="新建文件夹"
              className="rounded p-1 text-cyan-200/70 hover:bg-cyan-500/10 hover:text-cyan-100"
            >
              <NewFolderGlyph />
            </button>
            <button
              type="button"
              onClick={() => collapseAllDirs()}
              title="折叠全部"
              aria-label="折叠全部"
              className="rounded p-1 text-cyan-200/70 hover:bg-cyan-500/10 hover:text-cyan-100"
            >
              <CollapseAllGlyph />
            </button>
            {/*
              手动刷新。文件监视会漏事件(网络盘、某些移动方式、被排除的目录),
              漏了之后树就静默地停在旧状态。焦点/可见时的自动刷新覆盖了绝大多数
              情况,但用户仍然需要一个「我现在就要它是对的」的出口 —— VS Code 的
              资源管理器标题栏也一直有这个按钮,原因相同。
            */}
            <button
              type="button"
              onClick={() => void refreshTree()}
              title="刷新"
              aria-label="刷新"
              className="rounded p-1 text-cyan-200/70 hover:bg-cyan-500/10 hover:text-cyan-100"
            >
              <RefreshGlyph />
            </button>
            {workspaceTree.length > 0 && (
              <button
                type="button"
                onClick={() => void pickWorkspaceFolder()}
                title="添加工作区文件夹"
                className="rounded border border-cyan-500/20 px-1.5 py-0.5 text-cyan-200 hover:bg-cyan-500/10"
              >
                <FolderPlus size={14} aria-hidden className="@[300px]:hidden" />
                <span className="@max-[300px]:sr-only">Add folder…</span>
              </button>
            )}
          </div>
        </div>
        {/* 剪贴板提示 */}
        {clipboard && (
          <div className="mx-2 my-1 rounded border border-cyan-500/15 bg-cyan-500/5 px-2 py-1 text-[10px] text-cyan-300/70">
            剪贴板：{clipboard.mode === 'cut' ? '已剪切' : '已复制'} {clipboard.paths.length} 项
          </div>
        )}
        {workspaceRoot && workspaceTree.length > 0 ? (
          <>
            {workspaceTree.map((n) => (
              <div key={n.path} className="group/root relative">
                <FileTreeNode node={n} depth={0} />
                <button
                  type="button"
                  aria-label={`Remove folder ${n.name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    removeWorkspaceFolder(n.path)
                  }}
                  className="absolute right-1 top-0.5 rounded p-0.5 text-cyan-300/30 opacity-0 hover:bg-white/10 hover:text-cyan-100 group-hover/root:opacity-100"
                >
                  <CloseIcon />
                </button>
              </div>
            ))}
            {/*
              All inline new-node inputs are owned by FileTreeNode (it knows
              the correct depth + parent context for both root nodes and
              arbitrarily-deep subdirs). A previous fallback here used
              `workspaceTree.every(n => n.path !== parentPath)`, which only
              compared root paths and therefore matched ANY subdirectory —
              spawning a second NewNodeRow at the panel bottom. Its empty
              <input> stole focus, triggered onBlur on the real input, which
              fired commitNewNode('') and silently cleared pendingNewNode,
              so creating files/folders in subdirectories appeared broken.
              VS Code's tree puts the input at the exact target node; we
              match that here by deleting the fallback entirely.
            */}
          </>
        ) : (
          <div className="flex flex-col items-center gap-2 py-6 text-xs text-cyan-300/40">
            <FolderIcon className="opacity-50" />
            <div>No folder open</div>
            <button
              type="button"
              onClick={() => void pickWorkspaceFolder()}
              className="rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-1 text-cyan-200 hover:bg-cyan-500/20"
            >
              Open folder…
            </button>
          </div>
        )}
      </div>

      <div>
        <div className="px-2 text-xs uppercase tracking-wider text-cyan-300/50">Attachments</div>
        {attachmentsTree.map((n) => <FileTreeNode key={n.path} node={n} depth={0} />)}
      </div>
    </div>
  )
}

function findNode(tree: FileNode[], target: string): FileNode | null {
  for (const n of tree) {
    if (n.path === target) return n
    if (n.children) {
      const inner = findNode(n.children, target)
      if (inner) return inner
    }
  }
  return null
}

function parentDir(p: string): string {
  const idx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return idx > 0 ? p.slice(0, idx) : p
}
