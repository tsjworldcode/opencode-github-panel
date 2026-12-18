// Minimal shapes returned by the existing server part (src/schemas.ts). Kept here so the V2 GUI folder loads on its
// own without importing server/node modules.

export interface Ref {
  name: string
  kind: "head" | "local" | "remote" | "tag"
}

export interface Commit {
  hash: string
  parents: string[]
  author: string
  email: string
  date: number
  subject: string
  refs: Ref[]
}

export interface CommitDetails {
  hash: string
  author: string
  email: string
  date: number
  body: string
  files: { status: string; path: string }[]
}

export interface FileChange {
  path: string
  origPath: string | null
  /** Porcelain v2 index status: M, A, D, R, C, T, U or "." for unchanged. */
  index: string
  /** Porcelain v2 work tree status, with "?" for untracked files. */
  worktree: string
  conflicted: boolean
  untracked: boolean
}

export interface Remote {
  name: string
  owner: string
  repo: string
  web: string
}

export interface Overview {
  root: string
  name: string
  branch: string | null
  head: string | null
  upstream: string | null
  ahead: number
  behind: number
  remote: Remote | null
  defaultBranch: string | null
  operation: string | null
  stashes: number
  files: FileChange[]
}

export interface Branch {
  name: string
  remote: boolean
  current: boolean
  upstream: string | null
  ahead: number
  behind: number
  gone: boolean
  sha: string
  date: number
  subject: string
  worktree?: string
}
