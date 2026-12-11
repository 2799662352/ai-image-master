import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FileTree } from '../FileTree'
import {
  __resetSubscriptionsForTesting,
  isDirExpanded,
  useFileExplorerStore,
} from '../store'
import type { FileNode } from '../types'

const FX_WORKSPACE_KEY = 'agent-chat:fx-workspace-root'
const FX_EXPANDED_PATHS_KEY = 'agent-chat:fx-expanded-paths'
const FX_TREE_SCROLL_TOP_KEY = 'agent-chat:fx-tree-scroll-top'

const listDirMock = vi.fn()
const listAttachmentsMock = vi.fn()
const setAllowedRootsMock = vi.fn()
const watchStartMock = vi.fn()
const watchStopMock = vi.fn()
const renameMock = vi.fn()
const trashMock = vi.fn()

beforeEach(() => {
  cleanup()
  localStorage.clear()
  listDirMock.mockReset().mockResolvedValue([])
  listAttachmentsMock.mockReset().mockResolvedValue([])
  setAllowedRootsMock.mockReset().mockResolvedValue([])
  watchStartMock.mockReset().mockResolvedValue(undefined)
  watchStopMock.mockReset().mockResolvedValue(undefined)
  renameMock.mockReset()
  trashMock.mockReset()

  Object.defineProperty(window, 'electronAPI', {
    value: {
      agent: { setAllowedRoots: setAllowedRootsMock },
      fs: {
        listDir: listDirMock,
        readText: vi.fn(),
        writeText: vi.fn(),
        stat: vi.fn(),
        pickFolder: vi.fn(),
        watchStart: watchStartMock,
        watchStop: watchStopMock,
        rename: renameMock,
        trash: trashMock,
        onWatchEvent: vi.fn(() => () => undefined),
      },
      attachments: {
        listTree: listAttachmentsMock,
        onChanged: vi.fn(() => () => undefined),
      },
    },
    configurable: true,
  })

  __resetSubscriptionsForTesting()
  useFileExplorerStore.setState(useFileExplorerStore.getInitialState(), true)
  useFileExplorerStore.setState({
    expandedPaths: {},
    treeScrollTop: 0,
    treeRestoreToken: 0,
    workspaceRoot: null,
    workspaceTree: [],
    attachmentsTree: [],
  })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('__attachments__ default collapsed + persisted choice', () => {
  it('defaults to collapsed even when attachments exist, and remembers user toggle across remounts', async () => {
    listAttachmentsMock.mockResolvedValue([
      { path: 'C:/uploads/a.png', name: 'a.png', kind: 'file', source: 'attachments' },
      { path: 'C:/uploads/b.pdf', name: 'b.pdf', kind: 'file', source: 'attachments' },
    ])

    const first = render(<FileTree />)
    await waitFor(() => expect(useFileExplorerStore.getState().attachmentsTree.length).toBe(1))

    // Collapsed by default — children must NOT be rendered automatically
    const attachmentsRow = screen.getByRole('treeitem', { name: /Attachments/ })
    expect(attachmentsRow.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('a.png')).toBeNull()
    expect(screen.queryByText('b.pdf')).toBeNull()

    // Click to open → children appear and choice is persisted
    await act(async () => {
      fireEvent.click(attachmentsRow)
    })
    expect(screen.getByText('a.png')).toBeTruthy()
    expect(screen.getByText('b.pdf')).toBeTruthy()
    expect(JSON.parse(localStorage.getItem(FX_EXPANDED_PATHS_KEY) ?? '{}')).toEqual({
      __attachments__: true,
    })

    // Refreshing attachments tree must NOT alter user's expanded state
    await act(async () => {
      await useFileExplorerStore.getState().refreshAttachmentsTree()
    })
    expect(screen.getByText('a.png')).toBeTruthy()

    // Unmount and remount: stays expanded
    first.unmount()
    const second = render(<FileTree />)
    await waitFor(() => expect(screen.getByText('a.png')).toBeTruthy())

    // Click to collapse → children hidden and choice is persisted
    await act(async () => {
      fireEvent.click(screen.getByRole('treeitem', { name: /Attachments/ }))
    })
    expect(screen.queryByText('a.png')).toBeNull()
    expect(JSON.parse(localStorage.getItem(FX_EXPANDED_PATHS_KEY) ?? '{}')).toEqual({})

    // Remount again: stays collapsed
    second.unmount()
    render(<FileTree />)
    await waitFor(() => expect(useFileExplorerStore.getState().attachmentsTree.length).toBe(1))
    expect(screen.queryByText('a.png')).toBeNull()
  })
})

describe('workspace tree never auto-expands and restores exit state', () => {
  it('keeps workspace root collapsed on load when not persisted as expanded', async () => {
    localStorage.setItem(FX_WORKSPACE_KEY, JSON.stringify(['D:/ws']))
    listDirMock.mockResolvedValue([
      { path: 'D:/ws/output', name: 'output', kind: 'dir', source: 'workspace', childrenLoaded: false },
      { path: 'D:/ws/readme.md', name: 'readme.md', kind: 'file', source: 'workspace' },
    ])

    await useFileExplorerStore.getState().loadWorkspaceFolders()

    render(<FileTree />)
    const rootRow = screen.getByRole('treeitem', { name: 'ws' })
    expect(rootRow.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('output')).toBeNull()
    expect(screen.queryByText('readme.md')).toBeNull()
  })

  it('hydrates ONLY previously expanded nested subdirs on startup and keeps collapsed siblings closed', async () => {
    localStorage.setItem(FX_WORKSPACE_KEY, JSON.stringify(['D:/ws']))
    localStorage.setItem(
      FX_EXPANDED_PATHS_KEY,
      JSON.stringify({
        'D:/ws': true,
        'D:/ws/output': true,
        'D:/ws/output/edgerunners': true,
      }),
    )

    listDirMock.mockImplementation(async (p: string): Promise<FileNode[]> => {
      if (p === 'D:/ws') {
        return [
          { path: 'D:/ws/_crop', name: '_crop', kind: 'dir', source: 'workspace', childrenLoaded: false },
          { path: 'D:/ws/output', name: 'output', kind: 'dir', source: 'workspace', childrenLoaded: false },
        ]
      }
      if (p === 'D:/ws/output') {
        return [
          {
            path: 'D:/ws/output/edgerunners',
            name: 'edgerunners',
            kind: 'dir',
            source: 'workspace',
            childrenLoaded: false,
          },
          {
            path: 'D:/ws/output/edgerunners_v3',
            name: 'edgerunners_v3',
            kind: 'dir',
            source: 'workspace',
            childrenLoaded: false,
          },
        ]
      }
      if (p === 'D:/ws/output/edgerunners') {
        return [{ path: 'D:/ws/output/edgerunners/S01.png', name: 'S01.png', kind: 'file', source: 'workspace' }]
      }
      throw new Error(`unexpected listDir: ${p}`)
    })

    await useFileExplorerStore.getState().loadWorkspaceFolders()

    // _crop and edgerunners_v3 were NOT expanded → must never be listed
    expect(listDirMock.mock.calls.map(([p]) => p)).toEqual([
      'D:/ws',
      'D:/ws/output',
      'D:/ws/output/edgerunners',
    ])

    render(<FileTree />)
    expect(screen.getByText('_crop')).toBeTruthy()
    expect(screen.getByText('output')).toBeTruthy()
    expect(screen.getByText('edgerunners')).toBeTruthy()
    expect(screen.getByText('S01.png')).toBeTruthy()
    expect(screen.getByRole('treeitem', { name: '_crop' }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('treeitem', { name: 'edgerunners_v3' }).getAttribute('aria-expanded')).toBe('false')

    // Verify vscode-icons rendered for key items
    const s01Row = screen.getByRole('treeitem', { name: 'S01.png' })
    expect(s01Row.querySelector('[data-vscode-icon="file_type_image.svg"]')).toBeTruthy()
    const outputRow = screen.getByRole('treeitem', { name: 'output' })
    expect(outputRow.querySelector('[data-vscode-icon="folder_type_dist_opened.svg"]')).toBeTruthy()
  })

  it('collapseAllDirs persists collapsed state and collectVisiblePaths omits collapsed children', () => {
    useFileExplorerStore.setState({
      workspaceRoot: 'D:/ws',
      expandedPaths: { 'D:/ws': true, 'D:/ws/docs': true },
      workspaceTree: [
        {
          path: 'D:/ws',
          name: 'ws',
          kind: 'dir',
          source: 'workspace',
          childrenLoaded: true,
          children: [
            {
              path: 'D:/ws/docs',
              name: 'docs',
              kind: 'dir',
              source: 'workspace',
              childrenLoaded: true,
              children: [{ path: 'D:/ws/docs/a.md', name: 'a.md', kind: 'file', source: 'workspace' }],
            },
          ],
        },
      ],
    })

    expect(useFileExplorerStore.getState().collectVisiblePaths()).toEqual([
      'D:/ws',
      'D:/ws/docs',
      'D:/ws/docs/a.md',
    ])

    useFileExplorerStore.getState().collapseAllDirs()
    expect(useFileExplorerStore.getState().expandedPaths).toEqual({})
    expect(JSON.parse(localStorage.getItem(FX_EXPANDED_PATHS_KEY) ?? 'null')).toEqual({})
    expect(useFileExplorerStore.getState().collectVisiblePaths()).toEqual(['D:/ws'])
  })

  it('prunes expandedPaths on removeWorkspaceFolder / trashFile and remaps on renameFile', async () => {
    useFileExplorerStore.setState({
      workspaceRoot: 'D:/ws',
      expandedPaths: {
        'D:/ws': true,
        'D:/ws/docs': true,
        'D:/ws/docs/sub': true,
        __attachments__: true,
      },
      workspaceTree: [
        {
          path: 'D:/ws',
          name: 'ws',
          kind: 'dir',
          source: 'workspace',
          childrenLoaded: true,
          children: [
            {
              path: 'D:/ws/docs',
              name: 'docs',
              kind: 'dir',
              source: 'workspace',
              childrenLoaded: true,
              children: [
                { path: 'D:/ws/docs/sub', name: 'sub', kind: 'dir', source: 'workspace', childrenLoaded: true, children: [] },
              ],
            },
          ],
        },
      ],
    })

    renameMock.mockResolvedValue({ ok: true, newPath: 'D:/ws/guides' })
    await useFileExplorerStore.getState().renameFile('D:/ws/docs', 'guides')
    expect(isDirExpanded(useFileExplorerStore.getState().expandedPaths, 'D:/ws/docs')).toBe(false)
    expect(isDirExpanded(useFileExplorerStore.getState().expandedPaths, 'D:/ws/guides')).toBe(true)
    expect(isDirExpanded(useFileExplorerStore.getState().expandedPaths, 'D:/ws/guides/sub')).toBe(true)

    trashMock.mockResolvedValue({ ok: true })
    await useFileExplorerStore.getState().trashFile('D:/ws/guides')
    expect(isDirExpanded(useFileExplorerStore.getState().expandedPaths, 'D:/ws/guides')).toBe(false)
    expect(isDirExpanded(useFileExplorerStore.getState().expandedPaths, 'D:/ws/guides/sub')).toBe(false)

    useFileExplorerStore.getState().removeWorkspaceFolder('D:/ws')
    expect(isDirExpanded(useFileExplorerStore.getState().expandedPaths, 'D:/ws')).toBe(false)
    expect(isDirExpanded(useFileExplorerStore.getState().expandedPaths, '__attachments__')).toBe(true)
  })

  it('persists and restores FileTree scroll position across unmount/remount', async () => {
    useFileExplorerStore.setState({
      workspaceRoot: 'D:/ws',
      expandedPaths: { 'D:/ws': true },
      workspaceTree: [
        {
          path: 'D:/ws',
          name: 'ws',
          kind: 'dir',
          source: 'workspace',
          childrenLoaded: true,
          children: [{ path: 'D:/ws/a.png', name: 'a.png', kind: 'file', source: 'workspace' }],
        },
      ],
    })

    const first = render(<FileTree />)
    const treeEl = screen.getByRole('tree')
    Object.defineProperty(treeEl, 'scrollTop', { value: 275, writable: true, configurable: true })
    fireEvent.scroll(treeEl)

    // Unmount flushes scrollTop immediately without waiting for debounce
    first.unmount()
    expect(localStorage.getItem(FX_TREE_SCROLL_TOP_KEY)).toBe('275')
    expect(useFileExplorerStore.getState().treeScrollTop).toBe(275)

    // Remount restores saved scrollTop
    render(<FileTree />)
    const remountedTree = screen.getByRole('tree')
    await waitFor(() => expect(remountedTree.scrollTop).toBe(275))
  })
})
