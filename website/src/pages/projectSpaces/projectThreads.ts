/**
 * Which threads and folders belong to a project: everything filed under its own
 * chat folder, at any depth. Pure functions over the sidebar's folder list and the
 * dashboard's slot list, so the project page and the sidebar cannot disagree.
 */
import type { ChatFolder, ChatSlot } from '../../types'

/** *rootId* and every folder beneath it. A cycle in hand-edited data stops the walk. */
export function folderSubtree(folders: readonly ChatFolder[], rootId: string): Set<string> {
  const out = new Set<string>()
  if (!rootId) return out
  const children = new Map<string, string[]>()
  for (const f of folders) {
    const parent = f.parent_id || ''
    children.set(parent, [...(children.get(parent) ?? []), f.id])
  }
  const queue = [rootId]
  while (queue.length) {
    const id = queue.shift() as string
    if (out.has(id)) continue
    out.add(id)
    queue.push(...(children.get(id) ?? []))
  }
  return out
}

/** The project's threads, newest activity first. */
export function projectThreads(slots: readonly ChatSlot[], subtree: ReadonlySet<string>): ChatSlot[] {
  const mine = slots.filter(s => !!s.folder_id && subtree.has(s.folder_id))
  // Timestamps are ISO strings from one clock, so byte order is time order.
  return mine.sort((a, b) => {
    const ta = a.last_ts || a.created || ''
    const tb = b.last_ts || b.created || ''
    return ta < tb ? 1 : ta > tb ? -1 : 0
  })
}
