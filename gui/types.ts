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

export interface Label {
  name: string
  color: string
}

export interface PullRequest {
  number: number
  title: string
  state: "OPEN" | "CLOSED" | "MERGED"
  draft: boolean
  url: string
  head: string
  cross: boolean
  base: string
  author: string
  review: string | null
  checks: "success" | "failure" | "pending" | "none"
  updated: string
  sha?: string
}

export interface Pulls {
  error: string | null
  items: PullRequest[]
}

export interface Issue {
  number: number
  title: string
  state: "OPEN" | "CLOSED"
  url: string
  author: string
  labels: Label[]
  assignees: string[]
  updated: string
}

export interface Issues {
  error: string | null
  items: Issue[]
}

export interface ItemComment {
  author: string
  body: string
  created: string
}

export interface Check {
  name: string
  state: "success" | "failure" | "pending" | "skipped"
  url: string | null
}

export interface ItemDetail {
  kind: "issue" | "pr"
  repo: string
  number: number
  title: string
  state: "OPEN" | "CLOSED" | "MERGED"
  reason?: string
  draft: boolean
  url: string
  author: string
  body: string
  labels: Label[]
  assignees: string[]
  milestone: string | null
  created: string
  updated: string
  comments: ItemComment[]
  pr: {
    head: string
    sha: string
    requested: string[]
    base: string
    cross: boolean
    additions: number
    deletions: number
    files: number
    review: string | null
    mergeable: string
    checks: Check[]
  } | null
  links?: { repo: string; number: number }[]
  can?: { close: boolean; reopen: boolean; merge: boolean }
}
