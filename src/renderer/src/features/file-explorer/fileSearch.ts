import type { FileNode } from './types'

/**
 * Walk a workspace tree and return every file (not directory) along with
 * its name + path + workspace-root-relative path. The relative path is what
 * we score against — matching `src/foo.ts` is what users actually type
 * after `@`, not the absolute path.
 */
export function flattenWorkspaceFiles(
  trees: readonly FileNode[],
): { path: string; name: string; relPath: string }[] {
  const out: { path: string; name: string; relPath: string }[] = []
  for (const root of trees) {
    walk(root, root.path, out)
  }
  return out
}

function walk(
  node: FileNode,
  rootPath: string,
  out: { path: string; name: string; relPath: string }[],
): void {
  if (node.kind === 'file') {
    const rel = node.path.startsWith(rootPath) ? node.path.slice(rootPath.length).replace(/^[\\/]+/, '') : node.name
    out.push({ path: node.path, name: node.name, relPath: rel })
    return
  }
  for (const child of node.children ?? []) walk(child, rootPath, out)
}

/**
 * Score a file against a query. Higher is better.
 *  - Exact name match → 100
 *  - Name starts with query → 50 + (1 / name.length)  (shorter names win on ties)
 *  - Query is a substring of relPath → 10
 *  - Otherwise → 0 (filtered out)
 *
 * Query is matched case-insensitively. This is intentionally simple — Cursor
 * uses a fancier subsequence match but for ~1000 files the difference is
 * imperceptible and we sidestep the maintenance burden.
 */
export function scoreFileMatch(query: string, relPath: string, name: string): number {
  if (query.length === 0) return 1 // show everything when query is empty
  const q = query.toLowerCase()
  const n = name.toLowerCase()
  const r = relPath.toLowerCase()
  if (n === q) return 100
  if (n.startsWith(q)) return 50 + 1 / Math.max(name.length, 1)
  if (r.includes(q) || n.includes(q)) return 10
  return 0
}
