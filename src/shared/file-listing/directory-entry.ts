import type { LocalFileAccess } from '../file-access/local-file-access'

export type ReadDirArgs = {
  dirPath: string
  connectionId?: string
  followSymlinks?: boolean
  /** Collect entry timestamps (mtimeMs/birthtimeMs) only when time-based sorting needs them. */
  includeMetadata?: boolean
  /** A user act (open or Retry); may start a stopped WSL distro. */
  wakeWslDistro?: boolean
  access?: LocalFileAccess
}

export type DirEntry = {
  name: string
  isDirectory: boolean
  isSymlink: boolean
  /** Last modified timestamp in epoch milliseconds when available from the host filesystem. */
  mtimeMs?: number
  /** Creation timestamp in epoch milliseconds when available from the host filesystem. */
  birthtimeMs?: number
}
