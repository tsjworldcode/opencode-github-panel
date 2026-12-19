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

export interface Outgoing {
  unpushed: Commit[]
  base: string | null
  ahead: number
}

export interface InboxEntry {
  thread: string | null
  repo: string
  number: number | null
  kind: "issue" | "pr" | "other"
  title: string
  reason: string
  updated: string
  unread: boolean
  url: string
}

export interface Inbox {
  error: string | null
  notifications: InboxEntry[]
  reviews: InboxEntry[]
  assigned: InboxEntry[]
  authored: InboxEntry[]
}

export interface RepoDefaults {
  title: string
  body: string
  template?: string
}

export type DraftEvent = "COMMENT" | "APPROVE" | "REQUEST_CHANGES"

export interface DraftComment {
  id: string
  path: string
  line: number
  side: "LEFT" | "RIGHT"
  startLine: number | null
  body: string
  source: "agent" | "user"
  edited: boolean
}

export interface DraftReview {
  sessionID: string
  repo: string
  number: number
  sha: string
  summary: string
  event: DraftEvent
  note: string
  source: "agent" | "user"
  comments: DraftComment[]
  createdAt: number
  updatedAt: number
}

export interface ReviewSubmitResult {
  submitted: boolean
  url: string | null
  moved: DraftComment[]
  message: string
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

export interface ChangedFile {
  path: string
  previous: string | null
  status: string
  additions: number
  deletions: number
  patch: string | null
}

export interface ThreadComment {
  id: string
  author: string
  body: string
  created: string
  hunk: string
}

export interface Thread {
  id: string
  resolved: boolean
  outdated: boolean
  path: string
  line: number | null
  side: string
  comments: ThreadComment[]
}

export interface Review {
  id: string
  author: string
  state: string
  body: string
  submitted: string | null
}

export interface Reviews {
  reviews: Review[]
  threads: Thread[]
  mine: boolean
}

export interface Step {
  number: number
  name: string
  status: string
  conclusion: string
}

export interface Job {
  id: number
  name: string
  status: string
  conclusion: string
  started: string | null
  completed: string | null
  steps: Step[]
}

export interface Run {
  id: number
  title: string
  workflow: string
  status: string
  conclusion: string
  branch: string
  event: string
  sha: string
  created: string
  url: string
  attempt: number
}

export interface RunDetails {
  run: Run
  jobs: Job[]
}

export interface SearchItem {
  kind: "issue" | "pr"
  repo: string
  number: number
  title: string
  state: "OPEN" | "CLOSED" | "MERGED"
  reason?: string
  draft: boolean
  url: string
  author: string
  labels: Label[]
  comments: number
  created: string
  updated: string
  head: string | null
  base: string | null
  review: string | null
  checks: "success" | "failure" | "pending" | "none"
  can?: { close: boolean; reopen: boolean; merge: boolean }
}

export interface SearchPage {
  total: number
  items: SearchItem[]
  cursor: string | null
}

export interface Stash {
  selector: string
  message: string
  date: string
}

export interface Worktree {
  path: string
  branch: string | null
  head: string
  bare: boolean
  detached: boolean
  locked: boolean
  prunable: boolean
  current: boolean
}

export interface Tag {
  name: string
  target: string
  date: string
  subject: string
}

export interface RemoteInfo {
  name: string
  url: string
  pushUrl: string
  web: string | null
}

export interface StashPreview {
  selector: string
  stat: string
  patch: string
}

export interface AgentPayload {
  body?: string
  reason?: string
  duplicateOf?: number
  add?: string[]
  remove?: string[]
  commentId?: number
  command?: string
}

export interface AgentResult {
  commentId?: number
  url?: string
  reason?: string
  added?: string[]
  removed?: string[]
  noop?: boolean
}

export interface AgentAction {
  id: string
  sessionID: string
  batch: string
  repo: string
  number: number
  item: "issue" | "pr" | null
  title: string
  kind: string
  payload: AgentPayload
  note: string
  status: string
  error: string | null
  result: AgentResult | null
  source: "tool" | "shell" | "user"
  undoOf: string | null
  undoneBy: string | null
  edited?: boolean
  original?: AgentPayload
  round?: number
  createdAt: number
  updatedAt: number
}

export interface AgentQueue {
  auto: boolean
  actions: AgentAction[]
  triage?: unknown
}
