import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import {
  DEFAULT_FILE_EXPLORER_SORT_ORDER,
  fileExplorerSortOrdersEqual,
  isTimeSortBy,
  sanitizeFileExplorerSortOrder,
  type FileExplorerSortBy,
  type FileExplorerSortOrder
} from '../../../../../../shared/file-listing/file-explorer-sort'
import type { DirCache } from './file-explorer-types'

const SORT_ORDER_STORAGE_KEY = 'orca.fileExplorer.sortOrder'

const listeners = new Set<() => void>()
let cachedSortOrder: FileExplorerSortOrder | null = null

function readStoredSortOrder(): FileExplorerSortOrder {
  if (typeof window === 'undefined') {
    return DEFAULT_FILE_EXPLORER_SORT_ORDER
  }
  try {
    const raw = window.localStorage.getItem(SORT_ORDER_STORAGE_KEY)
    if (!raw) {
      return DEFAULT_FILE_EXPLORER_SORT_ORDER
    }
    return sanitizeFileExplorerSortOrder(JSON.parse(raw))
  } catch {
    return DEFAULT_FILE_EXPLORER_SORT_ORDER
  }
}

function getSnapshot(): FileExplorerSortOrder {
  if (cachedSortOrder === null) {
    cachedSortOrder = readStoredSortOrder()
  }
  return cachedSortOrder
}

function emitChange(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== SORT_ORDER_STORAGE_KEY) {
      return
    }
    const next = readStoredSortOrder()
    if (!fileExplorerSortOrdersEqual(getSnapshot(), next)) {
      cachedSortOrder = next
      emitChange()
    }
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage)
  }
  return () => {
    listeners.delete(listener)
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage)
    }
  }
}

export function setFileExplorerSortOrder(next: FileExplorerSortOrder): void {
  const sanitized = sanitizeFileExplorerSortOrder(next)
  if (fileExplorerSortOrdersEqual(getSnapshot(), sanitized)) {
    return
  }
  cachedSortOrder = sanitized
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SORT_ORDER_STORAGE_KEY, JSON.stringify(sanitized))
    } catch {
      // Storage quota or restricted contexts still apply the in-memory preference.
    }
  }
  emitChange()
}

export function resetFileExplorerSortOrderCacheForTests(): void {
  cachedSortOrder = null
}

export function useFileExplorerSortOrder(): [
  FileExplorerSortOrder,
  (next: FileExplorerSortOrder) => void
] {
  const sortOrder = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => DEFAULT_FILE_EXPLORER_SORT_ORDER
  )
  const setSortOrder = useCallback((next: FileExplorerSortOrder) => {
    setFileExplorerSortOrder(next)
  }, [])
  return [sortOrder, setSortOrder]
}

/** Triggers one quiet refresh if time sort activates while cached root rows lack timestamps. */
export function useFileExplorerSortTimestampRefresh(
  sortBy: FileExplorerSortBy,
  displayRootPath: string | null,
  dirCache: Readonly<Record<string, DirCache>>,
  refreshTree: () => Promise<unknown>
): void {
  const refreshKeyRef = useRef<string | null>(null)
  const rootChildren = displayRootPath ? dirCache[displayRootPath]?.children : undefined
  const missingTimestamps =
    isTimeSortBy(sortBy) &&
    Boolean(rootChildren?.length) &&
    rootChildren!.every((child) => child.mtimeMs === undefined)
  useEffect(() => {
    if (!missingTimestamps || !displayRootPath) {
      return
    }
    const refreshKey = `${displayRootPath}\0${sortBy}`
    if (refreshKeyRef.current === refreshKey) {
      return
    }
    refreshKeyRef.current = refreshKey
    void refreshTree()
  }, [missingTimestamps, displayRootPath, sortBy, refreshTree])
}
