import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { layout, type GraphRow } from "./graph"
import type {
  AgentAction,
  AgentQueue,
  Branch,
  ChangedFile,
  Commit,
  CommitDetails,
  DraftComment,
  DraftEvent,
  DraftReview,
  FileChange,
  Inbox,
  InboxEntry,
  Issues,
  ItemDetail,
  Job,
  Outgoing,
  Overview,
  Pulls,
  Ref,
  RemoteInfo,
  RepoDefaults,
  ReviewSubmitResult,
  Reviews,
  Run,
  RunDetails,
  SearchItem,
  SearchPage,
  Stash,
  StashPreview,
  Tag,
  Worktree,
} from "./types"

// Minimal V2 (Psychoscript) GUI for the existing github-panel server part.
// Read-only by design: history, branches and working-tree changes come from the server's `github-panel` RPC.

const COMMIT_LIMIT = 80
const DIFF_PREVIEW_LINES = 400
const REFRESH_AFTER_MS = 10_000

type Tab = "changes" | "history" | "branches" | "repo" | "pulls" | "issues" | "agent"
type Scope = "current" | "local" | "all"
type IssuesFilter = "open" | "closed" | "all"
type Section = "conflict" | "staged" | "unstaged"
type ReviewEvent = "COMMENT" | "APPROVE" | "REQUEST_CHANGES"
type MergeMethod = "merge" | "squash" | "rebase"
type GitAction = "fetch" | "pull" | "push"

interface Notice {
  tone: "success" | "danger"
  text: string
}

const ACTION_LABEL: Record<GitAction, string> = {
  fetch: "获取",
  pull: "拉取",
  push: "推送",
}

function operationLabel(operation: string): string {
  switch (operation) {
    case "merge":
      return "合并"
    case "rebase":
      return "变基"
    case "am":
      return "应用补丁"
    case "cherry-pick":
      return "拣选提交"
    case "revert":
      return "回滚提交"
    default:
      return operation
  }
}

const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: "changes", label: "变更", icon: "file-document" },
  { id: "history", label: "历史", icon: "branch" },
  { id: "branches", label: "分支", icon: "branch-out" },
  { id: "repo", label: "仓库", icon: "folder" },
]

const GITHUB_TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: "pulls", label: "PR", icon: "review" },
  { id: "issues", label: "Issue", icon: "bubble-5" },
  { id: "agent", label: "审批", icon: "checklist" },
]

const SCOPES: { id: Scope; label: string }[] = [
  { id: "current", label: "当前分支" },
  { id: "local", label: "本地" },
  { id: "all", label: "全部" },
]

const ISSUES_FILTERS: { id: IssuesFilter; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
  { id: "all", label: "全部" },
]

function isGithubTab(tab: Tab): tab is "pulls" | "issues" | "agent" {
  return tab === "pulls" || tab === "issues" || tab === "agent"
}

const LANE_COLORS: Color[] = [
  "#4f8cff",
  "#f59e0b",
  "#10b981",
  "#ef4444",
  "#a855f7",
  "#06b6d4",
  "#ec4899",
  "#84cc16",
  "#f97316",
  "#14b8a6",
  "#eab308",
  "#8b5cf6",
]

interface FileEntry {
  key: string
  file: FileChange
  staged: boolean
  section: Section
}

interface BranchListRow {
  key: string
  kind: "header" | "branch"
  title?: string
  count?: number
  branch?: Branch
}

interface GithubDetail {
  key: string
  kind: "pr" | "issue"
  repo: string
  number: number
  loading: boolean
  error?: string
  item?: ItemDetail
  files?: ChangedFile[]
  filesLoading?: boolean
  filesError?: string
  selectedFile?: string
  reviews?: Reviews
  reviewsLoading?: boolean
  reviewsError?: string
  mergeMethod?: MergeMethod
  deleteBranch?: boolean
  reviewEvent?: ReviewEvent
  ciRuns?: Run[]
  ciLoading?: boolean
  ciError?: string
  activeRunId?: number
  runDetails?: Record<number, RunDetails>
  runDetailsLoading?: Record<number, boolean>
  runDetailsError?: Record<number, string>
  logs?: Record<number, string>
  logLoading?: Record<number, boolean>
  logError?: Record<number, string>
  drafts?: DraftReview[]
  draftsLoading?: boolean
  draftsError?: string
}

interface SearchState {
  query: string
  items: SearchItem[]
  total: number
  cursor: string | null
  loading: boolean
  error?: string
}

function remoteLocalName(name: string): string {
  const slash = name.indexOf("/")
  return slash === -1 ? name : name.slice(slash + 1)
}

/** 逗号（中英文）分隔的文本转去重列表：用于标签、指派人等多值输入。 */
function splitList(value: string): string[] {
  return [...new Set(value.split(/[,，\n]+/).map((part) => part.trim()).filter(Boolean))]
}

interface PatchDisplayLine {
  kind: "hunk" | "meta" | "add" | "del" | "ctx"
  oldNo?: number
  newNo?: number
  side?: "LEFT" | "RIGHT"
  line?: number
  text: string
}

/** 把 unified diff 解析成可逐行点击的展示行；hunk 头与 "No newline" 作为不可点击行。 */
function parsePatchDisplay(patch: string, max = 600): { lines: PatchDisplayLine[]; truncated: boolean } {
  const lines: PatchDisplayLine[] = []
  let truncated = false
  let oldNo = 0
  let newNo = 0
  let inHunk = false
  for (const raw of patch.split(/\r?\n/)) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (hunk) {
      oldNo = Number(hunk[1])
      newNo = Number(hunk[2])
      inHunk = true
      lines.push({ kind: "hunk", text: raw })
    } else if (!inHunk) {
      continue
    } else if (raw.startsWith("+")) {
      lines.push({ kind: "add", newNo, side: "RIGHT", line: newNo, text: raw.slice(1) })
      newNo++
    } else if (raw.startsWith("-")) {
      lines.push({ kind: "del", oldNo, side: "LEFT", line: oldNo, text: raw.slice(1) })
      oldNo++
    } else if (raw.startsWith(" ")) {
      lines.push({ kind: "ctx", oldNo, newNo, side: "RIGHT", line: newNo, text: raw.slice(1) })
      oldNo++
      newNo++
    } else if (raw.startsWith("\\")) {
      lines.push({ kind: "meta", text: raw })
    } else if (raw === "") {
      continue
    } else {
      inHunk = false
      continue
    }
    if (lines.length >= max) {
      truncated = true
      break
    }
  }
  return { lines, truncated }
}

/** 解析 unified diff 的变更块，列出可评论的旧/新文件行号（GitHub 行内评论必须落在 diff hunk 内）。 */
function patchLines(patch: string, side: "LEFT" | "RIGHT"): number[] {
  const lines: number[] = []
  let oldLine = 0
  let newLine = 0
  let inHunk = false
  for (const raw of patch.split(/\r?\n/)) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (hunk) {
      oldLine = Number(hunk[1])
      newLine = Number(hunk[2])
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (raw.startsWith("+")) {
      if (side === "RIGHT") lines.push(newLine)
      newLine++
    } else if (raw.startsWith("-")) {
      if (side === "LEFT") lines.push(oldLine)
      oldLine++
    } else if (raw.startsWith(" ")) {
      lines.push(side === "RIGHT" ? newLine : oldLine)
      oldLine++
      newLine++
    } else if (!raw.startsWith("\\")) {
      inHunk = false
    }
  }
  return lines
}

function previewLines(lines: readonly number[]): string {
  const shown = lines.slice(0, 24).join(", ")
  return lines.length > 24 ? `${shown} …（共 ${lines.length} 行）` : shown
}

function inboxReasonLabel(reason: string): string {
  switch (reason) {
    case "review_requested":
      return "待审查"
    case "assign":
      return "指派"
    case "author":
      return "我发起"
    case "mention":
      return "提及"
    case "team_mention":
      return "团队提及"
    case "comment":
      return "评论"
    case "state_change":
      return "状态变化"
    case "ci_activity":
      return "CI 活动"
    default:
      return reason || "通知"
  }
}

function closeReasonLabel(reason: string): string {
  if (reason === "completed") return "已完成"
  if (reason === "not_planned") return "不计划处理"
  if (reason === "duplicate") return "重复"
  return reason
}

function githubStateLabel(state: "OPEN" | "CLOSED" | "MERGED", draft = false, reason?: string): string {
  if (state === "MERGED") return "已合并"
  if (state === "CLOSED") return reason ? `已关闭（${closeReasonLabel(reason)}）` : "已关闭"
  return draft ? "草稿" : "打开"
}

function githubStateVariant(
  state: "OPEN" | "CLOSED" | "MERGED",
  draft = false,
): "neutral" | "accent" | "subtle" | "warning" | "danger" | "success" {
  if (state === "MERGED") return "accent"
  if (state === "CLOSED") return "danger"
  return draft ? "neutral" : "success"
}

function checkVariant(state: "success" | "failure" | "pending" | "skipped"): "success" | "danger" | "warning" | "neutral" {
  if (state === "success") return "success"
  if (state === "failure") return "danger"
  if (state === "pending") return "warning"
  return "neutral"
}

function checkLabel(state: "success" | "failure" | "pending" | "skipped"): string {
  if (state === "success") return "通过"
  if (state === "failure") return "失败"
  if (state === "pending") return "进行中"
  return "跳过"
}

function agentKindLabel(kind: string): string {
  switch (kind) {
    case "comment":
      return "评论"
    case "close":
      return "关闭"
    case "reopen":
      return "重开"
    case "label":
      return "标签"
    case "assign":
      return "指派"
    case "uncomment":
      return "删除评论"
    default:
      return kind
  }
}

function agentStatusLabel(status: string): string {
  switch (status) {
    case "proposed":
      return "待审批"
    case "approved":
      return "已批准"
    case "running":
      return "执行中"
    case "done":
      return "已完成"
    case "failed":
      return "失败"
    case "skipped":
      return "已跳过"
    case "undone":
      return "已撤销"
    default:
      return status
  }
}

function agentStatusVariant(status: string): "neutral" | "accent" | "subtle" | "warning" | "danger" | "success" {
  if (status === "proposed") return "warning"
  if (status === "approved") return "accent"
  if (status === "running") return "accent"
  if (status === "done") return "success"
  if (status === "failed") return "danger"
  if (status === "undone") return "neutral"
  return "subtle"
}

function agentPayloadSummary(action: AgentAction): string {
  const payload = action.payload ?? {}
  const parts: string[] = []
  if (payload.body) parts.push(payload.body)
  if (payload.reason) parts.push(`原因：${payload.reason}${payload.duplicateOf ? ` #${payload.duplicateOf}` : ""}`)
  if (payload.add?.length) parts.push(`添加：${payload.add.join(", ")}`)
  if (payload.remove?.length) parts.push(`移除：${payload.remove.join(", ")}`)
  if (payload.command) parts.push(`命令：${payload.command}`)
  return parts.join(" · ")
}

function ciRunLabel(run: Run): string {
  if (run.status === "completed") {
    if (run.conclusion === "success") return "成功"
    if (run.conclusion === "failure") return "失败"
    if (run.conclusion === "cancelled") return "已取消"
    if (run.conclusion === "skipped") return "跳过"
    return run.conclusion || "已完成"
  }
  if (run.status === "in_progress") return "运行中"
  if (run.status === "queued" || run.status === "waiting" || run.status === "requested") return "排队中"
  return run.status || "未知"
}

function ciRunVariant(run: Run): "neutral" | "accent" | "warning" | "danger" | "success" {
  if (run.status !== "completed") return "accent"
  if (run.conclusion === "success") return "success"
  if (run.conclusion === "failure" || run.conclusion === "timed_out" || run.conclusion === "startup_failure") return "danger"
  if (run.conclusion === "cancelled") return "warning"
  return "neutral"
}

function jobDurationLabel(job: Job): string {
  if (!job.started || !job.completed) return ""
  const ms = Date.parse(job.completed) - Date.parse(job.started)
  if (!Number.isFinite(ms) || ms < 0) return ""
  const total = Math.round(ms / 1000)
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes >= 60) return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`
  return minutes > 0 ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`
}

function ciJobVariant(job: { status: string; conclusion: string }): "neutral" | "accent" | "warning" | "danger" | "success" {
  if (job.status !== "completed") return "accent"
  if (job.conclusion === "success") return "success"
  if (job.conclusion === "failure" || job.conclusion === "timed_out") return "danger"
  if (job.conclusion === "cancelled") return "warning"
  return "neutral"
}

function clipCiLog(text: string): string {
  const lines = text.split(/\r?\n/)
  if (lines.length <= 300) return text
  return `… 仅显示最后 300 行（共 ${lines.length} 行）\n${lines.slice(-300).join("\n")}`
}

interface State {
  sessionId: string
  directory: string
  cwd?: string
  started: boolean
  refreshing: boolean
  loading: boolean
  loadedAt: number
  tab: Tab
  scope: Scope
  version: number
  error?: string
  action?: string
  polling?: boolean
  notice?: Notice
  overview?: Overview | null
  commits: Commit[]
  branches: Branch[]
  graph: { rows: GraphRow[]; lanes: number }
  expandedHash?: string
  details: Record<string, CommitDetails>
  detailsLoading: Record<string, boolean>
  detailsError: Record<string, string>
  selectedFile?: string
  diffText?: string
  diffError?: string
  diffLoading: boolean
  diffExpanded?: boolean
  diffDoc?: DiffDocument
  pulls?: Pulls
  pullsLoading: boolean
  pullsError?: string
  issues?: Issues
  issuesLoading: boolean
  issuesError?: string
  issuesFilter: IssuesFilter
  pullSearch?: SearchState
  issueSearch?: SearchState
  issueFormOpen?: boolean
  agentQueue?: AgentQueue
  agentLoading: boolean
  agentError?: string
  detail?: GithubDetail
  stashes?: Stash[]
  stashesLoading: boolean
  stashesError?: string
  worktrees?: Worktree[]
  worktreesLoading: boolean
  worktreesError?: string
  tags?: Tag[]
  tagsLoading: boolean
  tagsError?: string
  remotes?: RemoteInfo[]
  remotesLoading: boolean
  remotesError?: string
  stashPreviewSelector?: string
  stashPreview?: StashPreview
  stashPreviewLoading?: boolean
  stashPreviewError?: string
  outgoing?: Outgoing
  outgoingLoading: boolean
  outgoingError?: string
  branchPulls?: Pulls["items"]
  branchPullsLoading: boolean
  branchPullsError?: string
  inbox?: Inbox
  inboxLoading: boolean
  inboxError?: string
  inboxOpen?: boolean
  prFormOpen?: boolean
  prFormBase?: string
  prFormDraft?: boolean
  prDefaultsLoading?: boolean
}

function createState(sessionId: string, directory: string): State {
  return {
    sessionId,
    directory,
    started: false,
    refreshing: false,
    loading: false,
    loadedAt: 0,
    tab: "changes",
    scope: "local",
    version: 0,
    commits: [],
    branches: [],
    graph: { rows: [], lanes: 1 },
    details: {},
    detailsLoading: {},
    detailsError: {},
    diffLoading: false,
    pullsLoading: false,
    issuesLoading: false,
    issuesFilter: "open",
    agentLoading: false,
    stashesLoading: false,
    worktreesLoading: false,
    tagsLoading: false,
    remotesLoading: false,
    outgoingLoading: false,
    branchPullsLoading: false,
    inboxLoading: false,
  }
}

function updateGraph(state: State) {
  const rows = layout(state.commits.map((commit) => ({ hash: commit.hash, parents: commit.parents })))
  const lanes = rows.reduce((max, row) => Math.max(max, row.width, row.col + 1), 1)
  state.graph = { rows, lanes }
}

function fileEntries(overview: Overview): FileEntry[] {
  const entries: FileEntry[] = []
  const files = overview.files ?? []
  for (const file of files.filter((item) => item.conflicted)) {
    entries.push({ key: `conflict:${file.path}`, file, staged: false, section: "conflict" })
  }
  for (const file of files.filter((item) => !item.conflicted && !item.untracked && item.index !== ".")) {
    entries.push({ key: `staged:${file.path}`, file, staged: true, section: "staged" })
  }
  for (const file of files.filter((item) => !item.conflicted && (item.untracked || item.worktree !== "."))) {
    entries.push({ key: `unstaged:${file.path}`, file, staged: false, section: "unstaged" })
  }
  return entries
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error && typeof (error as { message?: unknown }).message === "string") {
    return (error as { message: string }).message
  }
  return String(error)
}

function relativeTime(seconds: number): string {
  const diff = Math.max(0, Math.round(Date.now() / 1000) - seconds)
  if (diff < 60) return "刚刚"
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} 天前`
  return new Date(seconds * 1000).toLocaleDateString()
}

function relativeIso(value: string): string {
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return value
  return relativeTime(Math.floor(time / 1000))
}

function formatDate(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString()
}

function refLabel(ref: Ref): string {
  if (ref.kind === "head") return "HEAD"
  if (ref.kind === "tag") return `tag:${ref.name}`
  return ref.name
}

function refVariant(ref: Ref): "neutral" | "accent" | "subtle" | "warning" | "danger" | "success" {
  if (ref.kind === "head") return "accent"
  if (ref.kind === "local") return "accent"
  if (ref.kind === "remote") return "neutral"
  return "warning"
}

function fileStatus(file: FileChange, section: Section): string {
  if (section === "conflict") return "U"
  if (section === "staged") return file.index === "." ? "M" : file.index
  if (file.untracked) return "?"
  return file.worktree === "." ? "M" : file.worktree
}

function statusVariant(status: string): "neutral" | "accent" | "subtle" | "warning" | "danger" | "success" {
  if (status === "A" || status === "?") return "success"
  if (status === "D") return "danger"
  if (status === "U") return "warning"
  if (status === "R" || status === "C") return "accent"
  return "neutral"
}

function clipDiff(text: string): string {
  const lines = text.split(/\r?\n/)
  if (lines.length <= DIFF_PREVIEW_LINES) return text
  return `${lines.slice(0, DIFF_PREVIEW_LINES).join("\n")}\n… 仅显示前 ${DIFF_PREVIEW_LINES} 行，共 ${lines.length} 行`
}

function graphCanvas(row: GraphRow, lanes: number): UiNode {
  const width = Math.max(20, lanes * 14)
  const height = 30
  const x = (lane: number) => lane * 14 + 7
  const shapes: CanvasOp[] = []
  for (const edge of row.edges) {
    const color = LANE_COLORS[edge.color % LANE_COLORS.length] ?? "#4f8cff"
    const fx = x(edge.from)
    const tx = x(edge.to)
    if (edge.kind === "pass") {
      if (fx === tx) {
        shapes.push({ kind: "line", from: [fx, 0], to: [fx, height], color, width: 1.5 })
      } else {
        shapes.push({ kind: "line", from: [fx, 0], to: [fx, height / 2], color, width: 1.5 })
        shapes.push({ kind: "line", from: [fx, height / 2], to: [tx, height / 2], color, width: 1.5 })
        shapes.push({ kind: "line", from: [tx, height / 2], to: [tx, height], color, width: 1.5 })
      }
    } else if (edge.kind === "in") {
      shapes.push({ kind: "line", from: [fx, 0], to: [tx, height / 2], color, width: 1.5 })
    } else {
      shapes.push({ kind: "line", from: [fx, height / 2], to: [tx, height], color, width: 1.5 })
    }
  }
  const color = LANE_COLORS[row.color % LANE_COLORS.length] ?? "#4f8cff"
  shapes.push({ kind: "circle", center: [x(row.col), height / 2], radius: 4, fill: color })
  return ui.canvas({ w: width, h: height, viewBox: [width, height], shapes })
}

function messageBox(icon: IconName, message: string, extra: UiNode[] = []): UiNode {
  return ui.col({ w: "full", grow: 1, center: true, gap: 8, px: 16, py: 24 }, [
    ui.icon(icon, { size: 24, color: "text-weaker" }),
    ui.text(message, { size: 12, color: "text-weak", textAlign: "center" }),
    ...extra,
  ])
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Layout = ctx.GetService("Layout")
  const Diff = ctx.GetService("Diff")
  const Dialog = ctx.GetService("Dialog")
  const Menu = ctx.GetService("Menu")
  const Store = ctx.GetService("Store")
  const System = ctx.GetService("System")
  const redraw = ctx.CreateSignal()
  const commitEditor = ctx.CreateEditor("")
  const commentEditor = ctx.CreateEditor("")
  const reviewEditor = ctx.CreateEditor("")
  const issueTitleEditor = ctx.CreateEditor("")
  const issueBodyEditor = ctx.CreateEditor("")
  const prTitleEditor = ctx.CreateEditor("")
  const prBodyEditor = ctx.CreateEditor("")
  const states = new Map<string, State>()
  let chromeVersion = 0
  const prefs = Store.Value<{ showGithub?: boolean }>("prefs", { showGithub: true })

  function githubEnabled(): boolean {
    return prefs.Get()?.showGithub !== false
  }

  function applyGithubVisibility() {
    for (const state of states.values()) {
      if (!githubEnabled() && isGithubTab(state.tab)) state.tab = "changes"
      state.version++
    }
    redraw.Fire()
  }

  function setGithubEnabled(value: boolean) {
    const current = prefs.Get() ?? {}
    prefs.Set({ ...current, showGithub: value })
    applyGithubVisibility()
  }

  prefs.Changed.Connect(applyGithubVisibility)

  // 输入提交说明/评论/审查等文本时宿主不会自动重绘面板：监听编辑器变化，刷新面板以同步文字、占位符与按钮状态。
  for (const editor of [commitEditor, commentEditor, reviewEditor, issueTitleEditor, issueBodyEditor, prTitleEditor, prBodyEditor]) {
    editor.Changed.Connect(() => {
      for (const state of states.values()) state.version++
      redraw.Fire()
    })
  }

  function setDiffDoc(state: State, text: string | undefined) {
    state.diffDoc?.Close()
    state.diffDoc = undefined
    state.diffExpanded = false
    if (!text || !text.trim()) return
    // 超长补丁退回纯文本预览，避免构造过大的原生 DiffDocument。
    if (text.split(/\r?\n/).length > 1500) return
    try {
      state.diffDoc = Diff.FromPatch(text)
    } catch {
      state.diffDoc = undefined
    }
  }

  // 左侧会话栏入口没有 sessionId 参数，跟随当前路由会话重建。
  Sessions.RoutedChanged.Connect(() => {
    chromeVersion++
    redraw.Fire()
  })

  function bump(state: State) {
    state.version++
    chromeVersion++
    redraw.Fire()
  }

  async function call<T>(state: State, method: string, input: unknown): Promise<T> {
    const response = await Server.RpcAsync<T>("github-panel", method, input, {
      directory: state.directory,
      timeout: 60,
    })
    if (!response.ok) {
      const body = response.json as
        | { message?: unknown; error?: unknown; data?: { message?: unknown } }
        | undefined
      const fromBody = body && typeof body === "object" ? (body.message ?? body.data?.message ?? body.error) : undefined
      const detail =
        typeof fromBody === "string" && fromBody.trim()
          ? fromBody
          : typeof body?.error === "string" && body.error.trim()
            ? body.error
            : response.error || response.text || `RPC ${method} 失败 (HTTP ${response.status})`
      throw new Error(detail)
    }
    // OpenCode's HTTP RPC endpoint wraps the method result in `{ "output": ... }`.
    const raw = response.json as { output?: T } | T | undefined
    if (raw !== null && typeof raw === "object" && "output" in raw) {
      return (raw as { output: T }).output
    }
    return raw as T
  }

  async function refresh(state: State, initial = false) {
    if (state.refreshing) return
    state.refreshing = true
    if (!initial) {
      state.loading = true
      state.error = undefined
      state.notice = undefined
      bump(state)
    }
    try {
      const overview = await call<Overview | null>(state, "overview", { cwd: state.cwd || state.directory })
      state.overview = overview ?? null
      if (!overview) {
        state.cwd = undefined
        state.commits = []
        state.branches = []
        updateGraph(state)
        state.selectedFile = undefined
        setDiffDoc(state, undefined)
        state.diffText = undefined
        state.diffError = undefined
        state.diffLoading = false
        state.error = undefined
        state.loadedAt = Date.now()
        return
      }
      state.cwd = overview.root
      const [commits, branches] = await Promise.all([
        call<Commit[]>(state, "log", { cwd: overview.root, limit: COMMIT_LIMIT, scope: state.scope }),
        call<Branch[]>(state, "branches", { cwd: overview.root }),
      ])
      state.commits = commits ?? []
      state.branches = branches ?? []
      updateGraph(state)
      state.error = undefined
      state.loadedAt = Date.now()
      // 未推送提交与分支关联 PR：每次刷新/操作后同步，分支 PR 由后端缓存避免频繁请求 GitHub。
      void loadOutgoing(state)
      void loadTags(state)
      void loadRemotes(state)
      if (githubEnabled()) void loadBranchPulls(state)

      const entry = state.selectedFile
        ? fileEntries(overview).find((item) => item.key === state.selectedFile)
        : undefined
      if (entry) {
        const diff = await call<string>(state, "diff", {
          cwd: overview.root,
          path: entry.file.path,
          staged: entry.staged,
          untracked: entry.file.untracked,
        })
        if (state.selectedFile === entry.key) {
          state.diffText = diff ?? ""
          state.diffError = undefined
          state.diffLoading = false
          setDiffDoc(state, state.diffText)
        }
      } else if (state.selectedFile) {
        state.selectedFile = undefined
        setDiffDoc(state, undefined)
        state.diffText = undefined
        state.diffError = undefined
        state.diffLoading = false
      }
    } catch (error) {
      state.error = errorMessage(error)
    } finally {
      state.refreshing = false
      state.loading = false
      bump(state)
    }
  }

  async function reloadCommits(state: State) {
    if (state.refreshing || state.action) return
    state.refreshing = true
    state.loading = true
    state.error = undefined
    bump(state)
    try {
      const commits = await call<Commit[]>(state, "log", {
        cwd: state.cwd || state.directory,
        limit: COMMIT_LIMIT,
        scope: state.scope,
      })
      state.commits = commits ?? []
      updateGraph(state)
      state.loadedAt = Date.now()
    } catch (error) {
      state.error = errorMessage(error)
    } finally {
      state.refreshing = false
      state.loading = false
      bump(state)
    }
  }

  async function runTask(
    state: State,
    id: string,
    label: string,
    work: () => Promise<unknown>,
    successText?: string,
  ): Promise<boolean> {
    if (state.action || state.refreshing) return false
    state.action = id
    state.notice = undefined
    bump(state)
    let failure: string | undefined
    try {
      await work()
    } catch (error) {
      failure = errorMessage(error)
    }
    state.action = undefined
    state.notice = failure
      ? { tone: "danger", text: `${label}失败：${failure}` }
      : { tone: "success", text: successText ?? `${label}完成` }
    bump(state)
    return !failure
  }

  async function runOperation(
    state: State,
    id: string,
    label: string,
    work: (cwd: string) => Promise<unknown>,
    successText?: string,
  ): Promise<boolean> {
    if (state.action || state.refreshing) return false
    const overview = state.overview
    if (!overview) return false
    const cwd = state.cwd ?? overview.root ?? state.directory
    state.action = id
    state.notice = undefined
    bump(state)
    let failure: string | undefined
    try {
      await work(cwd)
    } catch (error) {
      failure = errorMessage(error)
    }
    // 无论成功失败都刷新一次：拉取冲突、切分支或提交后，各视图与 ahead/behind 需要同步。
    await refresh(state)
    state.action = undefined
    state.notice = failure
      ? { tone: "danger", text: `${label}失败：${failure}` }
      : { tone: "success", text: successText ?? `${label}完成` }
    bump(state)
    return !failure
  }

  async function runGitAction(state: State, action: GitAction) {
    await runOperation(state, action, ACTION_LABEL[action], (cwd) => {
      if (action === "fetch") return call<unknown>(state, "fetch", { cwd })
      if (action === "pull") return call<unknown>(state, "pull", { cwd })
      // 首次推送由服务端自动 `git push -u origin HEAD`，已有上游时普通推送（不带 force）。
      return call<unknown>(state, "push", { cwd, force: false })
    })
  }

  async function abortOperation(state: State, operation: string) {
    if (state.action || state.refreshing) return
    const label = operationLabel(operation)
    const ok = await Dialog.ConfirmAsync({
      title: `中止${label}？`,
      body: "未完成的操作状态会被清理；工作区里已有的冲突和修改可能保留，请确认后再继续。",
      confirmLabel: `中止${label}`,
      cancelLabel: "取消",
      destructive: true,
    })
    if (!ok) return
    await runOperation(state, "abort", `中止${label}`, (cwd) => call<unknown>(state, "abort", { cwd }), `已中止${label}`)
  }

  async function continueOperation(state: State, operation: string) {
    const label = operationLabel(operation)
    await runOperation(state, "continue", `继续${label}`, (cwd) => call<unknown>(state, "continue", { cwd }), `${label}已继续完成`)
  }

  async function stageFiles(state: State, paths: string[], mode: "stage" | "unstage" | "resolve") {
    if (paths.length === 0) return
    const label = mode === "stage" ? "暂存" : mode === "unstage" ? "取消暂存" : "标记已解决"
    const success = mode === "stage" ? "已暂存" : mode === "unstage" ? "已取消暂存" : "已标记为已解决"
    await runOperation(
      state,
      mode,
      label,
      (cwd) => (mode === "unstage" ? call<unknown>(state, "unstage", { cwd, paths }) : call<unknown>(state, "stage", { cwd, paths })),
      success,
    )
  }

  async function discardEntries(state: State, entries: FileEntry[]) {
    if (state.action || state.refreshing || entries.length === 0) return
    const tracked = [...new Set(entries.filter((entry) => !entry.file.untracked).map((entry) => entry.file.path))]
    const untracked = [...new Set(entries.filter((entry) => entry.file.untracked).map((entry) => entry.file.path))]
    if (tracked.length === 0 && untracked.length === 0) return
    const target = entries.length === 1 ? entries[0]?.file.path ?? "" : `${entries.length} 个文件`
    const ok = await Dialog.ConfirmAsync({
      title: `丢弃 ${target} 的未暂存修改？`,
      body: "未暂存的修改将永久丢失；未跟踪文件会被直接删除且不会进入回收站。此操作无法撤销。",
      confirmLabel: "丢弃修改",
      cancelLabel: "取消",
      destructive: true,
    })
    if (!ok) return
    await runOperation(
      state,
      "discard",
      "丢弃修改",
      (cwd) => call<unknown>(state, "discard", { cwd, tracked, untracked }),
      "已丢弃未暂存修改",
    )
  }

  async function commitChanges(state: State, mode: "staged" | "all" | "amend") {
    if (state.action || state.refreshing) return
    const overview = state.overview
    if (!overview) return
    const message = commitEditor.Text().trim()
    const entries = fileEntries(overview)
    const staged = entries.filter((entry) => entry.section === "staged")
    if (mode === "staged" && staged.length === 0) {
      state.notice = { tone: "danger", text: "没有已暂存的变更，请先暂存文件和使用「提交全部」" }
      bump(state)
      return
    }
    if (mode === "all" && entries.length === 0) {
      state.notice = { tone: "danger", text: "工作区没有可提交的变更" }
      bump(state)
      return
    }
    if (!message && (mode !== "amend" || staged.length === 0)) {
      state.notice = {
        tone: "danger",
        text: mode === "amend" ? "请输入新的提交说明，或先暂存要并入上次提交的变更" : "请输入提交说明",
      }
      bump(state)
      commitEditor.Focus()
      return
    }
    if (mode === "amend" && overview.upstream && overview.ahead === 0) {
      const ok = await Dialog.ConfirmAsync({
        title: "修改已经推送到远端的上次提交？",
        body: "amend 会重写提交历史，之后需要强制推送才能与远端同步。",
        confirmLabel: "仍要修改",
        cancelLabel: "取消",
        destructive: true,
      })
      if (!ok) return
    }
    const label = mode === "amend" ? "修改上次提交" : "提交"
    const ok = await runOperation(
      state,
      mode === "amend" ? "amend" : mode === "all" ? "commitAll" : "commit",
      label,
      (cwd) => call<unknown>(state, "commit", { cwd, message, amend: mode === "amend", all: mode === "all" }),
      mode === "amend" ? "已修改上次提交" : "提交完成",
    )
    if (ok) {
      commitEditor.SetText("")
      bump(state)
    }
  }

  async function commitAndPush(state: State) {
    if (state.action || state.refreshing) return
    const overview = state.overview
    if (!overview) return
    const message = commitEditor.Text().trim()
    const entries = fileEntries(overview)
    if (entries.length === 0) {
      state.notice = { tone: "danger", text: "工作区没有可提交的变更" }
      bump(state)
      return
    }
    if (!message) {
      state.notice = { tone: "danger", text: "请输入提交说明" }
      bump(state)
      commitEditor.Focus()
      return
    }
    const mode: "staged" | "all" = entries.some((entry) => entry.section === "staged") ? "staged" : "all"
    const cwd = state.cwd ?? overview.root ?? state.directory
    state.action = "commitPush"
    state.notice = undefined
    bump(state)
    let committed = false
    let failure: string | undefined
    try {
      await call<unknown>(state, "commit", { cwd, message, amend: false, all: mode === "all" })
      committed = true
      commitEditor.SetText("")
      await call<unknown>(state, "push", { cwd, force: false })
    } catch (error) {
      failure = errorMessage(error)
    }
    await refresh(state)
    state.action = undefined
    state.notice = failure
      ? { tone: "danger", text: committed ? `已提交但推送失败：${failure}` : `提交并推送失败：${failure}` }
      : { tone: "success", text: "提交并推送完成" }
    bump(state)
  }

  async function createBranchAction(state: State) {
    if (state.action || state.refreshing) return
    const name = await Dialog.PromptAsync({
      title: "新建分支",
      body: "从当前分支创建并立即切换",
      placeholder: "分支名称",
      confirmLabel: "创建",
      cancelLabel: "取消",
    })
    const trimmed = name?.trim()
    if (!trimmed) return
    await runOperation(
      state,
      "createBranch",
      `创建分支 ${trimmed}`,
      (cwd) => call<unknown>(state, "createBranch", { cwd, name: trimmed, start: null, checkout: true }),
      `已创建并切换到分支 ${trimmed}`,
    )
  }

  async function checkoutBranchAction(state: State, branch: Branch) {
    if (state.action || state.refreshing || branch.current) return
    if (branch.worktree) {
      state.notice = { tone: "danger", text: `分支 ${branch.name} 已在其它工作区检出：${branch.worktree}` }
      bump(state)
      return
    }
    if (!branch.remote) {
      await runOperation(
        state,
        "checkout",
        `切换到分支 ${branch.name}`,
        (cwd) => call<unknown>(state, "checkout", { cwd, ref: branch.name, track: null }),
        `已切换到分支 ${branch.name}`,
      )
      return
    }
    const local = branch.name.slice(branch.name.indexOf("/") + 1)
    const exists = state.branches.some((item) => !item.remote && item.name === local)
    await runOperation(
      state,
      "checkout",
      `切换到分支 ${local}`,
      (cwd) => call<unknown>(state, "checkout", { cwd, ref: local, track: exists ? null : branch.name }),
      `已切换到分支 ${local}${exists ? "" : `（跟踪 ${branch.name}）`}`,
    )
  }

  async function deleteBranchAction(state: State, branch: Branch) {
    if (state.action || state.refreshing || branch.remote || branch.current || branch.worktree) return
    const ok = await Dialog.ConfirmAsync({
      title: `删除本地分支 ${branch.name}？`,
      body: "只删除本地分支，不会删除远端分支；未完全合并的分支会被 git 拒绝，之后可选择强制删除。",
      confirmLabel: "删除",
      cancelLabel: "取消",
      destructive: true,
    })
    if (!ok) return
    if (state.action || state.refreshing) return
    const overview = state.overview
    if (!overview) return
    const cwd = state.cwd ?? overview.root ?? state.directory
    state.action = "deleteBranch"
    state.notice = undefined
    bump(state)
    let failure: string | undefined
    let cancelled = false
    try {
      try {
        await call<unknown>(state, "deleteBranch", { cwd, name: branch.name, force: false })
      } catch (error) {
        if (!/not fully merged/i.test(errorMessage(error))) throw error
        const force = await Dialog.ConfirmAsync({
          title: `强制删除未合并分支 ${branch.name}？`,
          body: "该分支包含尚未合并到当前分支的提交，强制删除可能丢失这些提交。",
          confirmLabel: "强制删除",
          cancelLabel: "取消",
          destructive: true,
        })
        if (!force) {
          cancelled = true
        } else {
          await call<unknown>(state, "deleteBranch", { cwd, name: branch.name, force: true })
        }
      }
    } catch (error) {
      failure = errorMessage(error)
    }
    await refresh(state)
    state.action = undefined
    state.notice = failure
      ? { tone: "danger", text: `删除分支 ${branch.name} 失败：${failure}` }
      : cancelled
        ? { tone: "success", text: `已取消删除分支 ${branch.name}` }
        : { tone: "success", text: `已删除分支 ${branch.name}` }
    bump(state)
  }

  async function openMoreMenu(state: State) {
    if (state.action || state.refreshing) return
    const overview = state.overview
    if (!overview) return
    const items: MenuEntry[] = [
      {
        id: "toggle-github",
        title: githubEnabled() ? "隐藏 GitHub PR / Issue 标签" : "显示 GitHub PR / Issue 标签",
        icon: "github",
        checked: githubEnabled(),
      },
      { kind: "separator" },
      {
        id: "stash",
        title: "暂存当前改动（stash）",
        icon: "archive",
        enabled: (overview.files?.length ?? 0) > 0,
      },
      {
        id: "stash-pop",
        title: "恢复最近 stash（pop）",
        icon: "expand",
        detail: overview.stashes > 0 ? `${overview.stashes} 个` : "没有 stash",
        enabled: overview.stashes > 0,
      },
      { kind: "separator" },
      {
        id: "force-push",
        title: "强制推送（--force-with-lease）",
        icon: "cloud-upload",
        danger: true,
        enabled: !!overview.branch,
      },
    ]
    const choice = await Menu.OpenAsync({ anchorKey: "git-more", items })
    if (choice === "toggle-github") {
      setGithubEnabled(!githubEnabled())
    } else if (choice === "stash") {
      const ok = await runOperation(state, "stash", "暂存改动", (cwd) => call<unknown>(state, "stash", { cwd }), "已暂存当前改动")
      if (ok) void loadStashes(state)
    } else if (choice === "stash-pop") {
      const ok = await runOperation(state, "stashPop", "恢复 stash", (cwd) => call<unknown>(state, "stashPop", { cwd }), "已恢复最近 stash")
      if (ok) void loadStashes(state)
    } else if (choice === "force-push") {
      const ok = await Dialog.ConfirmAsync({
        title: "强制推送当前分支？",
        body: "将使用 --force-with-lease 重写远端分支；若远端有新提交可能被覆盖。仅在确认需要重写远端历史时使用。",
        confirmLabel: "强制推送",
        cancelLabel: "取消",
        destructive: true,
      })
      if (ok) {
        await runOperation(
          state,
          "forcePush",
          "强制推送",
          (cwd) => call<unknown>(state, "push", { cwd, force: true }),
          "已强制推送",
        )
      }
    }
  }

  async function openBranchMenu(state: State, branch: Branch, anchorKey: string) {
    if (state.action || state.refreshing || branch.current) return
    const current = state.overview?.branch ?? null
    const items: MenuEntry[] = [
      {
        id: "merge",
        title: `合并到当前分支${current ? `（${current}）` : ""}`,
        icon: "arrow-down",
        enabled: !!current,
      },
      {
        id: "rebase",
        title: `将当前分支变基到 ${branch.name}`,
        icon: "arrow-up",
        enabled: !!current,
      },
    ]
    if (!branch.remote && !branch.worktree) {
      items.push({ kind: "separator" })
      items.push({
        id: "delete",
        title: `删除本地分支 ${branch.name}`,
        icon: "trash",
        danger: true,
      })
    }
    const choice = await Menu.OpenAsync({ anchorKey, items })
    if (choice === "merge") {
      await runOperation(
        state,
        "merge",
        `合并 ${branch.name}`,
        (cwd) => call<unknown>(state, "merge", { cwd, ref: branch.name }),
        `已将 ${branch.name} 合并到当前分支`,
      )
    } else if (choice === "rebase") {
      await runOperation(
        state,
        "rebase",
        `变基到 ${branch.name}`,
        (cwd) => call<unknown>(state, "rebase", { cwd, ref: branch.name }),
        `已将当前分支变基到 ${branch.name}`,
      )
    } else if (choice === "delete") {
      await deleteBranchAction(state, branch)
    }
  }

  function githubRepo(state: State): string | null {
    const remote = state.overview?.remote
    return remote ? `${remote.owner}/${remote.repo}` : null
  }

  async function loadPulls(state: State, fresh = false) {
    if (state.pullsLoading) return
    state.pullsLoading = true
    state.pullsError = undefined
    bump(state)
    try {
      const result = await call<Pulls>(state, "pulls", { cwd: state.cwd || state.directory, fresh })
      state.pulls = result ?? { error: null, items: [] }
    } catch (error) {
      state.pullsError = errorMessage(error)
    } finally {
      state.pullsLoading = false
      bump(state)
    }
  }

  async function loadIssues(state: State, fresh = false) {
    if (state.issuesLoading) return
    state.issuesLoading = true
    state.issuesError = undefined
    bump(state)
    try {
      const result = await call<Issues>(state, "issues", {
        cwd: state.cwd || state.directory,
        state: state.issuesFilter,
        mine: false,
        search: "",
        fresh,
      })
      state.issues = result ?? { error: null, items: [] }
    } catch (error) {
      state.issuesError = errorMessage(error)
    } finally {
      state.issuesLoading = false
      bump(state)
    }
  }

  async function loadPrExtras(state: State, detail: GithubDetail, fresh = false) {
    const isCurrent = () => state.detail === detail
    const item = detail.item
    detail.filesLoading = true
    detail.reviewsLoading = true
    detail.filesError = undefined
    detail.reviewsError = undefined
    detail.draftsLoading = true
    detail.draftsError = undefined
    if (item?.pr?.checks?.length) {
      detail.ciLoading = true
      detail.ciError = undefined
    }
    bump(state)
    const [filesResult, reviewsResult, runsResult, draftsResult] = await Promise.allSettled([
      call<ChangedFile[]>(state, "prFiles", { repo: detail.repo, number: detail.number, head: item?.pr?.head }),
      call<Reviews>(state, "reviews", { repo: detail.repo, number: detail.number }),
      item?.pr?.checks?.length
        ? call<Run[]>(state, "runs", { repo: detail.repo, branch: item.pr.head, fresh })
        : Promise.resolve(undefined),
      call<DraftReview[]>(state, "reviewDrafts", { repo: detail.repo, number: detail.number, sessionID: state.sessionId }),
    ])
    if (!isCurrent()) return
    detail.filesLoading = false
    detail.reviewsLoading = false
    detail.draftsLoading = false
    if (filesResult.status === "fulfilled") detail.files = filesResult.value ?? []
    else detail.filesError = errorMessage(filesResult.reason)
    if (reviewsResult.status === "fulfilled") detail.reviews = reviewsResult.value
    else detail.reviewsError = errorMessage(reviewsResult.reason)
    if (draftsResult.status === "fulfilled") detail.drafts = draftsResult.value ?? []
    else detail.draftsError = errorMessage(draftsResult.reason)
    if (item?.pr?.checks?.length) {
      detail.ciLoading = false
      if (runsResult.status === "fulfilled") detail.ciRuns = runsResult.value ?? []
      else detail.ciError = errorMessage(runsResult.reason)
    }
    bump(state)
  }

  async function loadGithubDetail(state: State, kind: "pr" | "issue", repo: string, number: number, fresh = false) {
    const key = `${repo}#${number}`
    const existing = state.detail?.key === key ? state.detail : undefined
    if (existing?.loading) return
    const detail: GithubDetail =
      existing ??
      ({
        key,
        kind,
        repo,
        number,
        loading: true,
        mergeMethod: "merge",
        deleteBranch: false,
        reviewEvent: "COMMENT",
      } satisfies GithubDetail)
    detail.kind = kind
    detail.repo = repo
    detail.number = number
    detail.loading = true
    detail.error = undefined
    state.detail = detail
    bump(state)
    try {
      const item = await call<ItemDetail>(state, "item", { repo, number, fresh })
      if (state.detail !== detail) return
      detail.item = item
      detail.loading = false
      bump(state)
      if (kind === "pr") await loadPrExtras(state, detail, fresh)
    } catch (error) {
      if (state.detail === detail) {
        detail.loading = false
        detail.error = errorMessage(error)
        bump(state)
      }
    }
  }

  function openGithubItem(state: State, kind: "pr" | "issue", number: number, repoOverride?: string) {
    const repo = repoOverride ?? githubRepo(state)
    if (!repo) {
      state.notice = { tone: "danger", text: "未检测到 GitHub 远程仓库，无法读取详情" }
      bump(state)
      return
    }
    void loadGithubDetail(state, kind, repo, number, false)
  }

  async function commentAction(state: State) {
    const detail = state.detail
    if (!detail || !detail.item || state.action || state.refreshing) return
    const body = commentEditor.Text().trim()
    if (!body) {
      state.notice = { tone: "danger", text: "请输入评论内容" }
      bump(state)
      commentEditor.Focus()
      return
    }
    const ok = await runTask(
      state,
      "comment",
      "发表评论",
      () => call<unknown>(state, "comment", { repo: detail.repo, number: detail.number, kind: detail.kind, body }),
      "评论已发表",
    )
    if (ok) {
      commentEditor.SetText("")
      await loadGithubDetail(state, detail.kind, detail.repo, detail.number, true)
    }
  }

  async function submitReviewAction(state: State) {
    const detail = state.detail
    if (!detail || detail.kind !== "pr" || !detail.item || state.action || state.refreshing) return
    const event = detail.reviewEvent ?? "COMMENT"
    const body = reviewEditor.Text().trim()
    if (event !== "APPROVE" && !body) {
      state.notice = { tone: "danger", text: event === "REQUEST_CHANGES" ? "请求修改时请填写审查说明" : "请输入审查意见（Approve 可留空）" }
      bump(state)
      reviewEditor.Focus()
      return
    }
    const label = event === "APPROVE" ? "通过审查" : event === "REQUEST_CHANGES" ? "请求修改" : "评论审查"
    const ok = await runTask(
      state,
      "review",
      label,
      () => call<unknown>(state, "submitReview", { repo: detail.repo, number: detail.number, event, body }),
      `已提交审查：${label}`,
    )
    if (ok) {
      reviewEditor.SetText("")
      await loadGithubDetail(state, "pr", detail.repo, detail.number, true)
    }
  }

  async function reloadDrafts(state: State, detail: GithubDetail) {
    detail.draftsLoading = true
    detail.draftsError = undefined
    bump(state)
    try {
      const drafts = await call<DraftReview[]>(state, "reviewDrafts", {
        repo: detail.repo,
        number: detail.number,
        sessionID: state.sessionId,
      })
      if (state.detail === detail) detail.drafts = drafts ?? []
    } catch (error) {
      if (state.detail === detail) detail.draftsError = errorMessage(error)
    } finally {
      if (state.detail === detail) {
        detail.draftsLoading = false
        bump(state)
      }
    }
  }

  /** 在指定文件（或先选文件）添加一条草稿行内评论；仅存于服务器草稿，不会直接发到 GitHub。 */
  async function addDraftCommentAction(state: State, detail: GithubDetail, presetPath?: string) {
    const item = detail.item
    if (!item || item.kind !== "pr" || !item.pr || state.action || state.refreshing) return
    const files = detail.files ?? []
    let path = presetPath
    if (!path) {
      const options = files.slice(0, 40).map((file) => ({
        value: file.path,
        label: file.path,
        description: `${file.status} +${file.additions} -${file.deletions}`,
      }))
      if (options.length > 0) {
        const picked = await Dialog.SelectAsync({ title: "选择要评论的文件", value: options[0]?.value, options })
        if (!picked) return
        path = picked
      } else {
        const typed = await Dialog.PromptAsync({
          title: "选择要评论的文件",
          body: "输入相对仓库根的文件路径（变更文件列表尚未加载）",
          placeholder: "例如 src/index.ts",
          confirmLabel: "下一步",
          cancelLabel: "取消",
        })
        if (typed === null || typed === undefined) return
        path = typed.trim()
      }
      if (!path) return
    }
    const side = await Dialog.SelectAsync({
      title: "评论所在行号类型",
      body: path,
      value: "RIGHT",
      options: [
        { value: "RIGHT", label: "新文件行号（RIGHT）", description: "新增或未修改的行，按新文件行号填写" },
        { value: "LEFT", label: "旧文件行号（LEFT）", description: "被删除的行，按旧文件行号填写" },
      ],
    })
    if (side !== "RIGHT" && side !== "LEFT") return
    const currentFile = files.find((file) => file.path === path)
    const valid = currentFile?.patch ? patchLines(currentFile.patch, side) : []
    const hint =
      valid.length > 0
        ? `有效${side === "RIGHT" ? "新" : "旧"}文件行号：${previewLines(valid)}`
        : `填写 ${path} 的 diff 变更块中的行号（${side === "RIGHT" ? "新" : "旧"}文件行号）`
    const lineValue = await Dialog.PromptAsync({
      title: "评论行号",
      body: hint,
      initial: valid.length > 0 ? String(valid[0]) : "1",
      placeholder: "行号",
      confirmLabel: "下一步",
      cancelLabel: "取消",
    })
    if (lineValue === null || lineValue === undefined) return
    const line = Number.parseInt(lineValue.trim(), 10)
    if (!Number.isFinite(line) || line <= 0) {
      state.notice = { tone: "danger", text: "请输入有效的行号" }
      bump(state)
      return
    }
    const comment = await Dialog.PromptAsync({
      title: "评论内容",
      body: `${path}:${line}（${side}）\n支持 Markdown 和 suggestion 代码块`,
      placeholder: "输入评论内容…",
      confirmLabel: "加入草稿",
      cancelLabel: "取消",
    })
    if (comment === null || comment === undefined) return
    const text = comment.trim()
    if (!text) {
      state.notice = { tone: "danger", text: "评论内容不能为空" }
      bump(state)
      return
    }
    await submitDraftComment(state, detail, path, line, side, text)
  }

  /** 写入一条草稿行内评论（不直接发到 GitHub）；供行号输入与点击 diff 行共用。 */
  async function submitDraftComment(
    state: State,
    detail: GithubDetail,
    path: string,
    line: number,
    side: "LEFT" | "RIGHT",
    body: string,
  ) {
    const item = detail.item
    if (!item?.pr) return
    await runTask(
      state,
      "reviewEdit",
      "添加草稿评论",
      () =>
        call<DraftReview>(state, "reviewEdit", {
          sessionID: state.sessionId,
          repo: detail.repo,
          number: detail.number,
          sha: item.pr!.sha,
          add: { path, line, side, startLine: null, body },
        }),
      "已加入审查草稿（尚未提交到 GitHub）",
    )
    await reloadDrafts(state, detail)
  }

  /** 在 PR 详情里直接点击某条 diff 行添加草稿评论：路径/行号/侧已由点击位置确定。 */
  async function addDraftCommentOnLine(
    state: State,
    detail: GithubDetail,
    path: string,
    line: number,
    side: "LEFT" | "RIGHT",
  ) {
    const item = detail.item
    if (!item?.pr || state.action || state.refreshing) return
    const body = await Dialog.PromptAsync({
      title: `添加草稿行内评论（${path}:${line}，${side === "LEFT" ? "旧行" : "新行"}）`,
      body: "位置已从点击的 diff 行带入；提交草稿时才会发到 GitHub",
      placeholder: "输入评论内容（支持 Markdown / suggestion 代码块）",
      confirmLabel: "加入草稿",
      cancelLabel: "取消",
    })
    if (body === null || body === undefined) return
    const text = body.trim()
    if (!text) {
      state.notice = { tone: "danger", text: "评论内容不能为空" }
      bump(state)
      return
    }
    await submitDraftComment(state, detail, path, line, side, text)
  }

  function draftCommentsAt(
    detail: GithubDetail,
    path: string,
    side: "LEFT" | "RIGHT" | undefined,
    line: number | undefined,
  ): DraftComment[] {
    if (!side || !line) return []
    return (detail.drafts ?? []).flatMap((draft) =>
      draft.comments.filter((comment) => comment.path === path && comment.line === line && comment.side === side),
    )
  }

  async function editDraftSummaryAction(state: State, detail: GithubDetail, draft: DraftReview) {
    const summary = await Dialog.PromptAsync({
      title: "编辑审查摘要",
      body: `PR #${draft.number} 的审查总结（Markdown；请求修改时必填）`,
      initial: draft.summary,
      placeholder: "审查总结…",
      confirmLabel: "保存",
      cancelLabel: "取消",
    })
    if (summary === null || summary === undefined) return
    const ok = await runTask(
      state,
      "reviewEdit",
      "保存草稿摘要",
      () =>
        call<DraftReview>(state, "reviewEdit", {
          sessionID: draft.sessionID,
          repo: draft.repo,
          number: draft.number,
          summary,
        }),
      "草稿摘要已保存",
    )
    if (ok) await reloadDrafts(state, detail)
  }

  async function editDraftEventAction(state: State, detail: GithubDetail, draft: DraftReview) {
    const event = await Dialog.SelectAsync({
      title: "选择审查结论",
      body: draft.note || `PR #${draft.number}`,
      value: draft.event,
      options: [
        { value: "COMMENT", label: "评论（COMMENT）" },
        { value: "APPROVE", label: "通过（APPROVE）" },
        { value: "REQUEST_CHANGES", label: "请求修改（REQUEST_CHANGES）" },
      ],
    })
    if (!event) return
    const ok = await runTask(
      state,
      "reviewEdit",
      "修改草稿结论",
      () =>
        call<DraftReview>(state, "reviewEdit", {
          sessionID: draft.sessionID,
          repo: draft.repo,
          number: draft.number,
          event,
        }),
      "草稿结论已更新",
    )
    if (ok) await reloadDrafts(state, detail)
  }

  async function editDraftCommentAction(state: State, detail: GithubDetail, draft: DraftReview, comment: DraftComment) {
    const body = await Dialog.PromptAsync({
      title: "编辑行内评论",
      body: `${comment.path}:${comment.line}（${comment.side === "LEFT" ? "旧行" : "新行"}）`,
      initial: comment.body,
      placeholder: "评论内容（支持 Markdown）",
      confirmLabel: "保存",
      cancelLabel: "取消",
    })
    if (body === null || body === undefined) return
    const text = body.trim()
    if (!text) {
      state.notice = { tone: "danger", text: "评论内容不能为空" }
      bump(state)
      return
    }
    const ok = await runTask(
      state,
      "reviewEdit",
      "编辑草稿评论",
      () =>
        call<DraftReview>(state, "reviewEdit", {
          sessionID: draft.sessionID,
          repo: draft.repo,
          number: draft.number,
          update: { id: comment.id, body: text },
        }),
      "草稿评论已更新",
    )
    if (ok) await reloadDrafts(state, detail)
  }

  async function removeDraftCommentAction(state: State, detail: GithubDetail, draft: DraftReview, comment: DraftComment) {
    const ok = await runTask(
      state,
      "reviewEdit",
      "移除草稿评论",
      () =>
        call<DraftReview>(state, "reviewEdit", {
          sessionID: draft.sessionID,
          repo: draft.repo,
          number: draft.number,
          remove: comment.id,
        }),
      "已从草稿移除评论",
    )
    if (ok) await reloadDrafts(state, detail)
  }

  async function discardDraftAction(state: State, detail: GithubDetail, draft: DraftReview) {
    const confirmed = await Dialog.ConfirmAsync({
      title: "丢弃审查草稿？",
      body: `将丢弃 ${draft.comments.length} 条行内评论和摘要；不会影响 GitHub 上已有的审查。`,
      confirmLabel: "丢弃草稿",
      cancelLabel: "取消",
      destructive: true,
    })
    if (!confirmed) return
    const ok = await runTask(
      state,
      "reviewDiscard",
      "丢弃审查草稿",
      () =>
        call<string>(state, "reviewDiscard", {
          sessionID: draft.sessionID,
          repo: draft.repo,
          number: draft.number,
        }),
      "草稿已丢弃",
    )
    if (ok) await reloadDrafts(state, detail)
  }

  async function submitDraftAction(state: State, detail: GithubDetail, draft: DraftReview) {
    if (state.action || state.refreshing) return
    const eventLabel = draft.event === "APPROVE" ? "通过" : draft.event === "REQUEST_CHANGES" ? "请求修改" : "评论"
    const confirmed = await Dialog.ConfirmAsync({
      title: `提交审查草稿（${eventLabel}）？`,
      body: `将把 ${draft.comments.length} 条行内评论和审查摘要提交到 GitHub 上的 PR #${draft.number}；提交后无法在此编辑。`,
      confirmLabel: "提交审查",
      cancelLabel: "取消",
    })
    if (!confirmed) return
    state.action = "reviewSubmit"
    state.notice = undefined
    bump(state)
    let failure: string | undefined
    let submitted = false
    let message = ""
    try {
      const send = (force: boolean) =>
        call<ReviewSubmitResult>(state, "reviewSubmit", {
          sessionID: draft.sessionID,
          repo: draft.repo,
          number: draft.number,
          force,
        })
      let result = await send(false)
      if (!result.submitted) {
        // 草稿针对旧提交或行号已失效且未强提交：询问是否强制提交（失效评论并入摘要）。
        const force = await Dialog.ConfirmAsync({
          title: "PR 已有新提交，仍要提交审查？",
          body: `${result.message}\n提交后，失效行的评论会合并到审查摘要中。`,
          confirmLabel: "仍要提交",
          cancelLabel: "取消",
          destructive: true,
        })
        if (!force) {
          state.action = undefined
          bump(state)
          return
        }
        result = await send(true)
      }
      submitted = result.submitted
      message = result.message
    } catch (error) {
      failure = errorMessage(error)
    }
    state.action = undefined
    state.notice = failure
      ? { tone: "danger", text: `提交审查失败：${failure}` }
      : submitted
        ? { tone: "success", text: `审查已提交：${message}` }
        : { tone: "danger", text: message || "审查未提交" }
    bump(state)
    await reloadDrafts(state, detail)
    if (submitted) await loadGithubDetail(state, "pr", detail.repo, detail.number, true)
  }

  async function toggleDraftAction(state: State) {
    const detail = state.detail
    if (!detail || detail.kind !== "pr" || !detail.item || state.action || state.refreshing) return
    const next = !detail.item.draft
    const ok = await runTask(
      state,
      "setDraft",
      next ? "转为草稿" : "标记为就绪",
      () => call<unknown>(state, "setDraft", { repo: detail.repo, number: detail.number, draft: next }),
      next ? "已转为草稿" : "已标记为就绪",
    )
    if (ok) {
      await loadGithubDetail(state, "pr", detail.repo, detail.number, true)
      if (state.pulls) await loadPulls(state, true)
    }
  }

  async function closeOrReopenItem(state: State) {
    const detail = state.detail
    const item = detail?.item
    if (!detail || !item || state.action || state.refreshing) return
    if (item.state === "MERGED") return
    const reopen = item.state === "CLOSED"
    let reason: "completed" | "not_planned" | undefined
    if (!reopen) {
      if (item.kind === "issue") {
        const chosen = await Dialog.SelectAsync({
          title: `关闭 Issue #${item.number}`,
          body: "选择关闭原因",
          value: "completed",
          options: [
            { value: "completed", label: "已完成（completed）" },
            { value: "not_planned", label: "不计划处理（not_planned）" },
          ],
        })
        if (!chosen) return
        reason = chosen === "not_planned" ? "not_planned" : "completed"
      } else {
        const confirmed = await Dialog.ConfirmAsync({
          title: `关闭 PR #${item.number}？`,
          body: "关闭后可在详情页重新打开；不会合并该 PR。",
          confirmLabel: "关闭 PR",
          cancelLabel: "取消",
          destructive: true,
        })
        if (!confirmed) return
      }
    }
    const ok = await runTask(
      state,
      reopen ? "reopenItem" : "closeItem",
      reopen ? "重开" : "关闭",
      () =>
        call<unknown>(state, "setState", {
          repo: detail.repo,
          number: detail.number,
          kind: detail.kind,
          open: reopen,
          ...(reason ? { reason } : {}),
        }),
      reopen ? "已重新打开" : "已关闭",
    )
    if (ok) {
      await loadGithubDetail(state, detail.kind, detail.repo, detail.number, true)
      if (detail.kind === "pr") {
        if (state.pulls) await loadPulls(state, true)
      } else if (state.issues) {
        await loadIssues(state, true)
      }
    }
  }

  async function replyThreadAction(state: State, threadId: string) {
    const detail = state.detail
    if (!detail || detail.kind !== "pr" || state.action || state.refreshing) return
    const body = await Dialog.PromptAsync({
      title: "回复审查评论",
      body: `${detail.repo}#${detail.number}`,
      placeholder: "输入回复内容",
      confirmLabel: "回复",
      cancelLabel: "取消",
    })
    const trimmed = body?.trim()
    if (!trimmed) return
    const ok = await runTask(
      state,
      "replyThread",
      "回复审查评论",
      () => call<unknown>(state, "replyThread", { repo: detail.repo, number: detail.number, thread: threadId, body: trimmed }),
      "回复已发表",
    )
    if (ok) await loadGithubDetail(state, "pr", detail.repo, detail.number, true)
  }

  async function toggleThreadResolved(state: State, threadId: string, resolved: boolean) {
    const detail = state.detail
    if (!detail || detail.kind !== "pr" || state.action || state.refreshing) return
    const ok = await runTask(
      state,
      "resolveThread",
      resolved ? "标记已解决" : "重新打开讨论",
      () => call<unknown>(state, "resolveThread", { repo: detail.repo, number: detail.number, thread: threadId, resolved }),
      resolved ? "讨论已标记为解决" : "讨论已重新打开",
    )
    if (ok) await loadGithubDetail(state, "pr", detail.repo, detail.number, true)
  }

  async function mergePullRequestAction(state: State) {
    const detail = state.detail
    const item = detail?.item
    if (!detail || detail.kind !== "pr" || !item || state.action || state.refreshing) return
    if (item.state !== "OPEN") return
    const method = detail.mergeMethod ?? "merge"
    const deleteBranch = !!detail.deleteBranch
    const confirmed = await Dialog.ConfirmAsync({
      title: `合并 PR #${item.number}？`,
      body: `仓库：${detail.repo}\n方式：${method}${deleteBranch ? "\n合并后删除分支" : ""}`,
      confirmLabel: "合并 PR",
      cancelLabel: "取消",
    })
    if (!confirmed) return
    const ok = await runOperation(
      state,
      "mergePr",
      `合并 PR #${item.number}`,
      (cwd) => call<unknown>(state, "mergePr", { cwd, repo: detail.repo, number: detail.number, method, deleteBranch }),
      `PR #${item.number} 已合并`,
    )
    if (ok) {
      state.pulls = undefined
      await Promise.all([loadGithubDetail(state, "pr", detail.repo, detail.number, true), loadPulls(state, true)])
    }
  }

  /** 编辑 Issue/PR 的标题、正文、标签、指派人或里程碑；通过 gh edit 写回 GitHub。 */
  async function editItemAction(state: State, detail: GithubDetail) {
    const item = detail.item
    if (!item || state.action || state.refreshing) return
    const choice = await Menu.OpenAsync({
      anchorKey: "gh-detail-more",
      items: [
        { id: "title", title: "编辑标题", icon: "edit" },
        { id: "body", title: "编辑正文", icon: "comment" },
        { id: "labels", title: "管理标签", icon: "checklist", detail: item.labels.length > 0 ? `${item.labels.length} 个` : "无" },
        { id: "assignees", title: "管理指派人", icon: "check", detail: item.assignees.length > 0 ? item.assignees.join(", ") : "无" },
        { id: "milestone", title: "设置里程碑", icon: "circle-check", detail: item.milestone ?? "无" },
      ],
    })
    if (!choice) return
    const base = {
      repo: detail.repo,
      number: detail.number,
      kind: detail.kind,
      addLabels: [] as string[],
      removeLabels: [] as string[],
      addAssignees: [] as string[],
      removeAssignees: [] as string[],
      addReviewers: [] as string[],
      removeReviewers: [] as string[],
    }
    let request: Record<string, unknown> | undefined
    if (choice === "title") {
      const title = await Dialog.PromptAsync({
        title: "编辑标题",
        body: `${detail.repo}#${detail.number}`,
        initial: item.title,
        confirmLabel: "保存",
        cancelLabel: "取消",
      })
      if (title === null || title === undefined) return
      const trimmed = title.trim()
      if (!trimmed) {
        state.notice = { tone: "danger", text: "标题不能为空" }
        bump(state)
        return
      }
      request = { ...base, title: trimmed }
    } else if (choice === "body") {
      const body = await Dialog.PromptAsync({
        title: "编辑正文",
        body: `${detail.repo}#${detail.number}`,
        initial: item.body,
        placeholder: "支持 Markdown；留空表示清空正文",
        confirmLabel: "保存",
        cancelLabel: "取消",
      })
      if (body === null || body === undefined) return
      request = { ...base, body }
    } else if (choice === "labels") {
      const current = item.labels.map((label) => label.name).join(", ") || "无"
      const add = await Dialog.PromptAsync({
        title: "添加标签",
        body: `当前标签：${current}\n多个标签用逗号分隔，留空表示不添加`,
        confirmLabel: "下一步",
        cancelLabel: "取消",
      })
      if (add === null || add === undefined) return
      const remove = await Dialog.PromptAsync({
        title: "移除标签",
        body: `当前标签：${current}\n多个标签用逗号分隔，留空表示不移除`,
        confirmLabel: "保存",
        cancelLabel: "取消",
      })
      if (remove === null || remove === undefined) return
      const addLabels = splitList(add)
      const removeLabels = splitList(remove)
      if (addLabels.length === 0 && removeLabels.length === 0) return
      request = { ...base, addLabels, removeLabels }
    } else if (choice === "assignees") {
      const current = item.assignees.join(", ") || "无"
      const add = await Dialog.PromptAsync({
        title: "添加指派人",
        body: `当前指派人：${current}\n多个 GitHub 用户名用逗号分隔，留空表示不添加`,
        confirmLabel: "下一步",
        cancelLabel: "取消",
      })
      if (add === null || add === undefined) return
      const remove = await Dialog.PromptAsync({
        title: "移除指派人",
        body: `当前指派人：${current}\n多个 GitHub 用户名用逗号分隔，留空表示不移除`,
        confirmLabel: "保存",
        cancelLabel: "取消",
      })
      if (remove === null || remove === undefined) return
      const addAssignees = splitList(add)
      const removeAssignees = splitList(remove)
      if (addAssignees.length === 0 && removeAssignees.length === 0) return
      request = { ...base, addAssignees, removeAssignees }
    } else if (choice === "milestone") {
      const milestone = await Dialog.PromptAsync({
        title: "设置里程碑",
        body: `当前里程碑：${item.milestone ?? "无"}\n填写里程碑名称；留空表示移除里程碑`,
        initial: item.milestone ?? "",
        confirmLabel: "保存",
        cancelLabel: "取消",
      })
      if (milestone === null || milestone === undefined) return
      request = { ...base, milestone: milestone.trim() || null }
    }
    if (!request) return
    const ok = await runTask(
      state,
      "editItem",
      "保存修改",
      () => call<unknown>(state, "edit", request),
      "已保存修改",
    )
    if (ok) {
      await loadGithubDetail(state, detail.kind, detail.repo, detail.number, true)
      if (detail.kind === "pr") {
        if (state.pulls) await loadPulls(state, true)
      } else if (state.issues) {
        await loadIssues(state, true)
      }
    }
  }

  async function checkoutPrAction(state: State) {
    const detail = state.detail
    const item = detail?.item
    if (!detail || detail.kind !== "pr" || !item || state.action || state.refreshing) return
    const confirmed = await Dialog.ConfirmAsync({
      title: `检出 PR #${item.number}？`,
      body: `将拉取并切换到 ${detail.repo} 的 PR 分支（${item.pr?.head ?? "未知分支"}）；如有未提交修改，git 可能拒绝切换。`,
      confirmLabel: "检出 PR",
      cancelLabel: "取消",
    })
    if (!confirmed) return
    const ok = await runOperation(
      state,
      "checkoutPr",
      `检出 PR #${item.number}`,
      (cwd) => call<unknown>(state, "checkoutPr", { cwd, number: detail.number, repo: detail.repo }),
      `已检出 PR #${item.number}`,
    )
    if (ok) await loadGithubDetail(state, "pr", detail.repo, detail.number, true)
  }

  async function createIssueAction(state: State) {
    if (state.action || state.refreshing) return
    const title = issueTitleEditor.Text().trim()
    const body = issueBodyEditor.Text()
    if (!title) {
      state.notice = { tone: "danger", text: "请输入 Issue 标题" }
      bump(state)
      issueTitleEditor.Focus()
      return
    }
    const cwd = state.cwd ?? state.overview?.root ?? state.directory
    state.action = "createIssue"
    state.notice = undefined
    bump(state)
    let failure: string | undefined
    let created = ""
    try {
      const result = await call<string>(state, "createIssue", { cwd, title, body })
      created = typeof result === "string" ? result.trim() : ""
    } catch (error) {
      failure = errorMessage(error)
    }
    state.action = undefined
    if (failure) {
      state.notice = { tone: "danger", text: `创建 Issue 失败：${failure}` }
      bump(state)
      return
    }
    issueTitleEditor.SetText("")
    issueBodyEditor.SetText("")
    state.issueFormOpen = false
    state.issuesFilter = "open"
    state.notice = { tone: "success", text: created ? `Issue 已创建：${created}` : "Issue 已创建" }
    await loadIssues(state, true)
  }

  async function loadCiRuns(state: State, detail: GithubDetail) {
    if (detail.ciLoading) return
    detail.ciLoading = true
    detail.ciError = undefined
    bump(state)
    try {
      const runs = await call<Run[]>(state, "runs", {
        repo: detail.repo,
        branch: detail.item?.pr?.head ?? null,
        fresh: true,
      })
      if (state.detail !== detail) return
      detail.ciRuns = runs ?? []
    } catch (error) {
      if (state.detail === detail) detail.ciError = errorMessage(error)
    } finally {
      if (state.detail === detail) {
        detail.ciLoading = false
        bump(state)
      }
    }
  }

  async function toggleCiRunDetails(state: State, detail: GithubDetail, runId: number) {
    if (detail.activeRunId === runId) {
      detail.activeRunId = undefined
      bump(state)
      return
    }
    detail.activeRunId = runId
    if (!detail.runDetails?.[runId]) {
      detail.runDetailsLoading = { ...(detail.runDetailsLoading ?? {}), [runId]: true }
      if (detail.runDetailsError) {
        detail.runDetailsError = { ...detail.runDetailsError }
        delete detail.runDetailsError[runId]
      }
      bump(state)
      try {
        const result = await call<RunDetails>(state, "run", { repo: detail.repo, id: runId })
        if (state.detail !== detail) return
        detail.runDetails = { ...(detail.runDetails ?? {}), [runId]: result }
      } catch (error) {
        if (state.detail === detail) {
          detail.runDetailsError = { ...(detail.runDetailsError ?? {}), [runId]: errorMessage(error) }
        }
      } finally {
        if (state.detail === detail) {
          detail.runDetailsLoading = { ...(detail.runDetailsLoading ?? {}), [runId]: false }
          bump(state)
        }
      }
    } else {
      bump(state)
    }
  }

  async function loadJobLog(state: State, detail: GithubDetail, jobId: number) {
    if (detail.logLoading?.[jobId]) return
    detail.logLoading = { ...(detail.logLoading ?? {}), [jobId]: true }
    if (detail.logError) {
      detail.logError = { ...detail.logError }
      delete detail.logError[jobId]
    }
    bump(state)
    try {
      const text = await call<string>(state, "jobLog", { repo: detail.repo, job: jobId })
      if (state.detail !== detail) return
      detail.logs = { ...(detail.logs ?? {}), [jobId]: text ?? "" }
    } catch (error) {
      if (state.detail === detail) {
        detail.logError = { ...(detail.logError ?? {}), [jobId]: errorMessage(error) }
      }
    } finally {
      if (state.detail === detail) {
        detail.logLoading = { ...(detail.logLoading ?? {}), [jobId]: false }
        bump(state)
      }
    }
  }

  async function rerunAction(state: State, detail: GithubDetail, runId: number, failed: boolean) {
    const ok = await runTask(
      state,
      "rerun",
      failed ? "重跑失败任务" : "重跑全部任务",
      () => call<unknown>(state, "rerun", { repo: detail.repo, id: runId, failed }),
      failed ? "已请求重跑失败任务" : "已请求重跑全部任务",
    )
    if (ok) await loadCiRuns(state, detail)
  }

  async function cancelRunAction(state: State, detail: GithubDetail, runId: number) {
    const confirmed = await Dialog.ConfirmAsync({
      title: `取消运行 #${runId}？`,
      body: "取消正在排队或运行中的 workflow；已完成的步骤不会回滚。",
      confirmLabel: "取消运行",
      cancelLabel: "保留",
      destructive: true,
    })
    if (!confirmed) return
    const ok = await runTask(
      state,
      "cancelRun",
      "取消运行",
      () => call<unknown>(state, "cancelRun", { repo: detail.repo, id: runId }),
      "已取消运行",
    )
    if (ok) await loadCiRuns(state, detail)
  }

  async function loadAgentQueue(state: State) {
    if (state.agentLoading) return
    state.agentLoading = true
    state.agentError = undefined
    bump(state)
    try {
      const queue = await call<AgentQueue>(state, "agentActions", {
        sessionID: state.sessionId,
        repo: githubRepo(state),
      })
      state.agentQueue = queue ?? { auto: false, actions: [] }
    } catch (error) {
      state.agentError = errorMessage(error)
    } finally {
      state.agentLoading = false
      bump(state)
    }
  }

  async function decideAgentActions(
    state: State,
    ids: string[] | null,
    decision: "approve" | "skip" | "reset",
    batch: string | null = null,
  ) {
    if (state.action || state.refreshing) return
    const label = decision === "approve" ? "批准操作" : decision === "skip" ? "跳过操作" : "恢复待审批"
    const success = decision === "approve" ? "已批准，操作将执行" : decision === "skip" ? "已跳过" : "已恢复为待审批"
    const ok = await runTask(
      state,
      "agentDecide",
      label,
      () => call<unknown>(state, "agentDecide", { sessionID: state.sessionId, ids, batch, decision }),
      success,
    )
    if (ok) await loadAgentQueue(state)
  }

  async function toggleAgentAuto(state: State, auto: boolean) {
    if (state.action || state.refreshing) return
    const ok = await runTask(
      state,
      "agentAuto",
      auto ? "开启自动执行" : "关闭自动执行",
      () => call<unknown>(state, "agentAuto", { sessionID: state.sessionId, auto }),
      auto ? "已开启自动执行" : "已关闭自动执行",
    )
    if (ok) await loadAgentQueue(state)
  }

  /** 编辑待审批的 Agent 操作内容（评论正文、关闭原因、标签或指派列表），保存后仍需批准才会执行。 */
  async function editAgentAction(state: State, action: AgentAction) {
    if (state.action || state.refreshing || action.status !== "proposed") return
    const payload = action.payload ?? {}
    const request: Record<string, unknown> = { sessionID: state.sessionId, id: action.id }
    if (action.kind === "comment" || action.kind === "close" || action.kind === "reopen") {
      const body = await Dialog.PromptAsync({
        title:
          action.kind === "comment"
            ? "编辑评论内容"
            : action.kind === "close"
              ? "编辑关闭说明（可留空）"
              : "编辑重开说明（可留空）",
        body: `${action.repo}#${action.number}${action.title ? ` · ${action.title}` : ""}`,
        initial: payload.body ?? "",
        placeholder: action.kind === "comment" ? "评论正文" : "作为评论一并发表，可留空",
        confirmLabel: action.kind === "close" ? "下一步" : "保存修改",
        cancelLabel: "取消",
      })
      if (body === null || body === undefined) return
      if (action.kind === "comment" && !body.trim()) {
        state.notice = { tone: "danger", text: "评论内容不能为空" }
        bump(state)
        return
      }
      request.body = body
      if (action.kind === "close") {
        const reason = await Dialog.SelectAsync({
          title: "选择关闭原因",
          value: payload.reason ?? "completed",
          options: [
            { value: "completed", label: "已完成（completed）" },
            { value: "not_planned", label: "不计划处理（not_planned）" },
            { value: "duplicate", label: "重复（duplicate）" },
          ],
        })
        if (!reason) return
        request.reason = reason
        if (reason === "duplicate") {
          const duplicate = await Dialog.PromptAsync({
            title: "重复的 Issue 编号",
            body: "填写被重复的原 Issue 编号",
            initial: payload.duplicateOf ? String(payload.duplicateOf) : "",
            placeholder: "例如 42",
            confirmLabel: "保存修改",
            cancelLabel: "取消",
          })
          if (duplicate === null || duplicate === undefined) return
          const parsed = Number.parseInt(duplicate.trim(), 10)
          if (!Number.isFinite(parsed) || parsed <= 0) {
            state.notice = { tone: "danger", text: "请输入有效的 Issue 编号" }
            bump(state)
            return
          }
          request.duplicateOf = parsed
        } else {
          // 非重复原因时清掉旧的目标编号，避免后端残留 duplicateOf。
          request.duplicateOf = null
        }
      }
    } else if (action.kind === "label" || action.kind === "assign") {
      const target = action.kind === "label" ? "标签" : "指派人"
      const add = await Dialog.PromptAsync({
        title: `编辑要添加的${target}`,
        body: `${action.repo}#${action.number} · 多个用逗号分隔，留空表示不添加`,
        initial: (payload.add ?? []).join(", "),
        confirmLabel: "下一步",
        cancelLabel: "取消",
      })
      if (add === null || add === undefined) return
      const remove = await Dialog.PromptAsync({
        title: `编辑要移除的${target}`,
        body: "多个用逗号分隔，留空表示不移除",
        initial: (payload.remove ?? []).join(", "),
        confirmLabel: "保存修改",
        cancelLabel: "取消",
      })
      if (remove === null || remove === undefined) return
      request.add = splitList(add)
      request.remove = splitList(remove)
    } else {
      state.notice = { tone: "danger", text: "该类型的 Agent 操作暂不支持编辑，可跳过或批准" }
      bump(state)
      return
    }
    const ok = await runTask(
      state,
      "agentEdit",
      "编辑 Agent 操作",
      () => call<AgentAction>(state, "agentEdit", request),
      "已保存修改，仍需批准",
    )
    if (ok) await loadAgentQueue(state)
  }

  async function agentUndoAction(state: State, id: string) {
    const ok = await runTask(
      state,
      "agentUndo",
      "撤销操作",
      () => call<unknown>(state, "agentUndo", { sessionID: state.sessionId, id }),
      "已撤销该操作",
    )
    if (ok) await loadAgentQueue(state)
  }

  async function agentRetryAction(state: State, id: string) {
    const ok = await runTask(
      state,
      "agentRetry",
      "重试操作",
      () => call<unknown>(state, "agentRetry", { sessionID: state.sessionId, ids: [id] }),
      "已请求重试",
    )
    if (ok) await loadAgentQueue(state)
  }

  function searchFor(state: State, scope: "pulls" | "issues"): SearchState | undefined {
    return scope === "pulls" ? state.pullSearch : state.issueSearch
  }

  async function runSearch(state: State, scope: "pulls" | "issues", query: string, cursor: string | null, append = false) {
    const existing = searchFor(state, scope)
    if (existing?.loading) return
    const repo = githubRepo(state)
    if (!repo) {
      state.notice = { tone: "danger", text: "未检测到 GitHub 远程仓库，无法搜索" }
      bump(state)
      return
    }
    const kind = scope === "pulls" ? "pr" : "issue"
    const search: SearchState = append && existing ? existing : { query, items: [], total: 0, cursor: null, loading: true }
    search.loading = true
    search.error = undefined
    if (scope === "pulls") state.pullSearch = search
    else state.issueSearch = search
    bump(state)
    try {
      const page = await call<SearchPage>(state, "search", { repo, kind, query, cursor })
      if (searchFor(state, scope) !== search) return
      search.items = append ? [...search.items, ...(page?.items ?? [])] : (page?.items ?? [])
      search.total = page?.total ?? search.items.length
      search.cursor = page?.cursor ?? null
    } catch (error) {
      search.error = errorMessage(error)
    } finally {
      search.loading = false
      if (searchFor(state, scope) === search) bump(state)
    }
  }

  function clearSearch(state: State, scope: "pulls" | "issues") {
    if (scope === "pulls") state.pullSearch = undefined
    else state.issueSearch = undefined
    bump(state)
  }

  async function promptSearch(state: State, scope: "pulls" | "issues") {
    const current = searchFor(state, scope)
    const query = await Dialog.PromptAsync({
      title: scope === "pulls" ? "搜索 Pull Requests" : "搜索 Issues",
      body: "GitHub 搜索语法，不需要 repo: 和 is:pr/is:issue 限定",
      initial: current?.query ?? "",
      placeholder: "例如 is:open author:@me label:bug",
      confirmLabel: "搜索",
      cancelLabel: "取消",
    })
    if (query === null || query === undefined) return
    const trimmed = query.trim()
    if (!trimmed) {
      clearSearch(state, scope)
      return
    }
    await runSearch(state, scope, trimmed, null, false)
  }

  async function cherryPickHash(state: State, hash: string) {
    const short = hash.slice(0, 7)
    await runOperation(
      state,
      "cherryPick",
      `拣选提交 ${short}`,
      (cwd) => call<unknown>(state, "cherryPick", { cwd, hash }),
      `已拣选提交 ${short}`,
    )
  }

  async function revertHash(state: State, hash: string) {
    const short = hash.slice(0, 7)
    const ok = await Dialog.ConfirmAsync({
      title: `回滚提交 ${short}？`,
      body: "将创建一个反向提交来撤销该提交的修改；如遇冲突可在顶部操作条选择继续或中止。",
      confirmLabel: "回滚提交",
      cancelLabel: "取消",
    })
    if (!ok) return
    await runOperation(
      state,
      "revert",
      `回滚提交 ${short}`,
      (cwd) => call<unknown>(state, "revert", { cwd, hash }),
      `已回滚提交 ${short}`,
    )
  }

  async function undoLastCommitAction(state: State) {
    if (state.action || state.refreshing) return
    const ok = await Dialog.ConfirmAsync({
      title: "撤销上次提交？",
      body: "将执行 git reset --soft HEAD~1，提交内容保留在暂存区；已推送到远端的提交或合并提交会被后端拒绝。",
      confirmLabel: "撤销提交",
      cancelLabel: "取消",
      destructive: true,
    })
    if (!ok) return
    const done = await runOperation(
      state,
      "undoCommit",
      "撤销上次提交",
      (cwd) => call<unknown>(state, "undoCommit", { cwd }),
      "已撤销上次提交（变更保留在暂存区）",
    )
    if (done) {
      state.expandedHash = undefined
      state.details = {}
      bump(state)
    }
  }

  function copyCommitHash(state: State, hash: string) {
    System.CopyText(hash)
    state.notice = { tone: "success", text: `已复制完整 hash：${hash}` }
    bump(state)
  }

  function openCommitOnGithub(state: State, hash: string) {
    const remote = state.overview?.remote
    if (!remote) {
      state.notice = { tone: "danger", text: "未配置 GitHub 远程仓库" }
      bump(state)
      return
    }
    System.OpenExternal(`${remote.web}/commit/${hash}`)
  }

  async function loadOutgoing(state: State) {
    if (state.outgoingLoading) return
    state.outgoingLoading = true
    state.outgoingError = undefined
    bump(state)
    try {
      const result = await call<Outgoing>(state, "outgoing", { cwd: state.cwd || state.directory })
      state.outgoing = result ?? { unpushed: [], base: null, ahead: 0 }
    } catch (error) {
      state.outgoingError = errorMessage(error)
    } finally {
      state.outgoingLoading = false
      bump(state)
    }
  }

  /** 读取本地分支各自关联的 PR（branchPulls），用于分支列表与头部徽章。 */
  async function loadBranchPulls(state: State, fresh = false) {
    if (state.branchPullsLoading) return
    if (!githubEnabled() || !githubRepo(state)) {
      state.branchPulls = []
      state.branchPullsError = undefined
      return
    }
    const names = state.branches.filter((branch) => !branch.remote).map((branch) => branch.name)
    const current = state.overview?.branch
    if (current && !names.includes(current)) names.push(current)
    if (names.length === 0) {
      state.branchPulls = []
      return
    }
    state.branchPullsLoading = true
    state.branchPullsError = undefined
    bump(state)
    try {
      const result = await call<Pulls>(state, "branchPulls", {
        cwd: state.cwd || state.directory,
        names,
        fresh,
      })
      if (result?.error) {
        state.branchPulls = []
        state.branchPullsError = result.error
      } else {
        state.branchPulls = result?.items ?? []
      }
    } catch (error) {
      state.branchPullsError = errorMessage(error)
    } finally {
      state.branchPullsLoading = false
      bump(state)
    }
  }

  /** 从分支徽章或通知条目打开 PR/Issue 详情，并与标签页联动。 */
  function openLinkedItem(
    state: State,
    kind: "pr" | "issue",
    repo: string,
    number: number,
    options: { closeInbox?: boolean } = {},
  ) {
    if (!githubEnabled()) {
      state.notice = { tone: "danger", text: "GitHub 标签已在设置中关闭，无法打开详情" }
      bump(state)
      return
    }
    state.tab = kind === "pr" ? "pulls" : "issues"
    if (options.closeInbox) state.inboxOpen = false
    state.detail = undefined
    bump(state)
    void loadGithubDetail(state, kind, repo, number, false)
  }

  function openBranchPr(state: State, pr: Pulls["items"][number]) {
    const repo = githubRepo(state)
    if (!repo) {
      state.notice = { tone: "danger", text: "未检测到 GitHub 远程仓库，无法打开 PR" }
      bump(state)
      return
    }
    openLinkedItem(state, "pr", repo, pr.number)
  }

  async function loadInbox(state: State, fresh = false, quiet = false) {
    if (state.inboxLoading) return
    state.inboxLoading = true
    if (!quiet) {
      state.inboxError = undefined
      bump(state)
    }
    try {
      const inbox = await call<Inbox>(state, "inbox", { fresh })
      const next = inbox ?? { error: null, notifications: [], reviews: [], assigned: [], authored: [] }
      state.inbox = next
      state.inboxError = next.error ?? undefined
    } catch (error) {
      state.inboxError = errorMessage(error)
    } finally {
      state.inboxLoading = false
      bump(state)
    }
  }

  async function toggleInbox(state: State) {
    if (state.inboxOpen) {
      state.inboxOpen = false
      bump(state)
      return
    }
    state.inboxOpen = true
    bump(state)
    // 打开收件箱时重新读取一次，未读状态可能已在别处变化。
    await loadInbox(state, true)
  }

  async function markAllInboxRead(state: State) {
    if (state.action || state.refreshing) return
    const confirmed = await Dialog.ConfirmAsync({
      title: "将全部 GitHub 通知标为已读？",
      body: "会在 GitHub 账号上把所有通知线程标记为已读；此操作同步到 GitHub。",
      confirmLabel: "全部标为已读",
      cancelLabel: "取消",
    })
    if (!confirmed) return
    const ok = await runTask(
      state,
      "inboxRead",
      "全部标为已读",
      () => call<unknown>(state, "markRead", { thread: null }),
      "已全部标为已读",
    )
    if (ok) await loadInbox(state, true)
  }

  async function openInboxEntry(state: State, entry: InboxEntry) {
    if (state.action || state.refreshing) return
    if (entry.thread) {
      state.action = "inboxRead"
      bump(state)
      let failure: string | undefined
      try {
        await call<unknown>(state, "markRead", { thread: entry.thread })
      } catch (error) {
        failure = errorMessage(error)
      }
      state.action = undefined
      if (failure) {
        state.notice = { tone: "danger", text: `标记已读失败：${failure}` }
        bump(state)
      }
    }
    if (entry.number && (entry.kind === "issue" || entry.kind === "pr") && githubEnabled()) {
      openLinkedItem(state, entry.kind, entry.repo, entry.number, { closeInbox: true })
    } else if (entry.url) {
      System.OpenExternal(entry.url)
    }
    if (entry.thread) await loadInbox(state, false, true)
  }

  async function loadPrDefaults(state: State, base: string, overwrite: boolean) {
    state.prDefaultsLoading = true
    bump(state)
    try {
      const defaults = await call<RepoDefaults>(state, "prDefaults", { cwd: state.cwd || state.directory, base })
      if (!state.prFormOpen) return
      if (overwrite || !prTitleEditor.Text().trim()) prTitleEditor.SetText(defaults?.title ?? "")
      if (overwrite || !prBodyEditor.Text().trim()) {
        const body = defaults?.template
          ? `${defaults?.body ? `${defaults.body}\n\n` : ""}${defaults.template}`
          : (defaults?.body ?? "")
        prBodyEditor.SetText(body)
      }
    } catch (error) {
      state.notice = { tone: "danger", text: `读取 PR 默认内容失败：${errorMessage(error)}` }
    } finally {
      state.prDefaultsLoading = false
      bump(state)
    }
  }

  async function openPrForm(state: State) {
    if (state.action || state.refreshing) return
    const base = state.overview?.defaultBranch ?? state.overview?.branch ?? "main"
    state.prFormOpen = true
    state.prFormBase = base
    state.prFormDraft = false
    prTitleEditor.SetText("")
    prBodyEditor.SetText("")
    bump(state)
    await loadPrDefaults(state, base, true)
  }

  async function changePrBaseAction(state: State) {
    if (state.action || state.refreshing) return
    const base = await Dialog.PromptAsync({
      title: "更改 PR 目标分支",
      body: "填写仓库中已存在的目标分支（例如 main）",
      initial: state.prFormBase ?? state.overview?.defaultBranch ?? "main",
      confirmLabel: "下一步",
      cancelLabel: "取消",
    })
    if (base === null || base === undefined) return
    const trimmed = base.trim()
    if (!trimmed) {
      state.notice = { tone: "danger", text: "目标分支不能为空" }
      bump(state)
      return
    }
    state.prFormBase = trimmed
    bump(state)
    await loadPrDefaults(state, trimmed, false)
  }

  async function createPrAction(state: State) {
    if (state.action || state.refreshing) return
    const title = prTitleEditor.Text().trim()
    const body = prBodyEditor.Text()
    const base = (state.prFormBase ?? state.overview?.defaultBranch ?? "").trim()
    if (!title) {
      state.notice = { tone: "danger", text: "请输入 PR 标题" }
      bump(state)
      prTitleEditor.Focus()
      return
    }
    if (!base) {
      state.notice = { tone: "danger", text: "请填写目标分支" }
      bump(state)
      return
    }
    const draft = !!state.prFormDraft
    const branch = state.overview?.branch ?? "HEAD"
    const confirmed = await Dialog.ConfirmAsync({
      title: "新建 Pull Request？",
      body: `分支：${branch} → ${base}\n${draft ? "类型：草稿 PR\n" : ""}标题：${title}\n（当前分支尚未推送时，后端会先自动推送）`,
      confirmLabel: "创建 PR",
      cancelLabel: "取消",
    })
    if (!confirmed) return
    const cwd = state.cwd ?? state.overview?.root ?? state.directory
    state.action = "createPr"
    state.notice = undefined
    bump(state)
    let failure: string | undefined
    let created = ""
    try {
      const result = await call<string>(state, "createPr", { cwd, title, body, base, draft })
      created = typeof result === "string" ? result.trim() : ""
    } catch (error) {
      failure = errorMessage(error)
    }
    state.action = undefined
    if (failure) {
      state.notice = { tone: "danger", text: `创建 PR 失败：${failure}` }
      bump(state)
      return
    }
    state.prFormOpen = false
    bump(state)
    await refresh(state)
    await loadPulls(state, true)
    state.notice = { tone: "success", text: created ? `PR 已创建：${created}` : "PR 已创建" }
    const repo = githubRepo(state)
    const matched = /\/(\d+)\/?$/.exec(created)
    if (repo && matched) {
      state.tab = "pulls"
      bump(state)
      await loadGithubDetail(state, "pr", repo, Number(matched[1]), true)
    }
  }

  async function loadTags(state: State) {
    if (state.tagsLoading) return
    state.tagsLoading = true
    state.tagsError = undefined
    bump(state)
    try {
      state.tags = (await call<Tag[]>(state, "tags", { cwd: state.cwd || state.directory })) ?? []
    } catch (error) {
      state.tagsError = errorMessage(error)
    } finally {
      state.tagsLoading = false
      bump(state)
    }
  }

  async function loadRemotes(state: State) {
    if (state.remotesLoading) return
    state.remotesLoading = true
    state.remotesError = undefined
    bump(state)
    try {
      state.remotes = (await call<RemoteInfo[]>(state, "remotes", { cwd: state.cwd || state.directory })) ?? []
    } catch (error) {
      state.remotesError = errorMessage(error)
    } finally {
      state.remotesLoading = false
      bump(state)
    }
  }

  async function toggleStashPreview(state: State, stash: Stash) {
    if (state.stashPreviewLoading) return
    if (state.stashPreviewSelector === stash.selector) {
      state.stashPreviewSelector = undefined
      state.stashPreview = undefined
      state.stashPreviewError = undefined
      bump(state)
      return
    }
    state.stashPreviewSelector = stash.selector
    state.stashPreview = undefined
    state.stashPreviewError = undefined
    state.stashPreviewLoading = true
    bump(state)
    try {
      state.stashPreview = await call<StashPreview>(state, "stashShow", {
        cwd: state.cwd || state.directory,
        selector: stash.selector,
      })
    } catch (error) {
      state.stashPreviewError = errorMessage(error)
    } finally {
      state.stashPreviewLoading = false
      bump(state)
    }
  }

  async function createTagAction(state: State) {
    if (state.action || state.refreshing) return
    const name = await Dialog.PromptAsync({
      title: "新建标签",
      body: "标签名，例如 v1.0.0",
      placeholder: "v1.0.0",
      confirmLabel: "下一步",
      cancelLabel: "取消",
    })
    if (name === null || name === undefined) return
    const tag = name.trim()
    if (!tag) {
      state.notice = { tone: "danger", text: "标签名不能为空" }
      bump(state)
      return
    }
    const target = await Dialog.PromptAsync({
      title: `标签 ${tag} 的目标`,
      body: "提交 hash、分支名或 HEAD；留空使用当前 HEAD",
      initial: "HEAD",
      confirmLabel: "下一步",
      cancelLabel: "取消",
    })
    if (target === null || target === undefined) return
    const message = await Dialog.PromptAsync({
      title: `标签 ${tag} 的说明（可选）`,
      body: "留空创建轻量标签；填写说明创建附注标签（git tag -a -m）",
      placeholder: "例如 Release 1.0.0",
      confirmLabel: "下一步",
      cancelLabel: "取消",
    })
    if (message === null || message === undefined) return
    const ref = target.trim() || null
    const note = message.trim() || null
    const confirmed = await Dialog.ConfirmAsync({
      title: `创建标签 ${tag}？`,
      body: `目标：${ref ?? "HEAD"}\n类型：${note ? `附注标签（${note}）` : "轻量标签"}`,
      confirmLabel: "创建标签",
      cancelLabel: "取消",
    })
    if (!confirmed) return
    const ok = await runTask(
      state,
      "tagCreate",
      `创建标签 ${tag}`,
      () => call<unknown>(state, "tagCreate", { cwd: state.cwd || state.directory, name: tag, target: ref, message: note }),
      `已创建标签 ${tag}`,
    )
    if (ok) await loadTags(state)
  }

  async function deleteTagAction(state: State, tag: Tag) {
    if (state.action || state.refreshing) return
    const confirmed = await Dialog.ConfirmAsync({
      title: `删除标签 ${tag.name}？`,
      body: `仅删除本地标签（目标提交 ${tag.target.slice(0, 7)}）；不会删除远端同名标签。`,
      confirmLabel: "删除标签",
      cancelLabel: "取消",
      destructive: true,
    })
    if (!confirmed) return
    const ok = await runTask(
      state,
      "tagDelete",
      `删除标签 ${tag.name}`,
      () => call<unknown>(state, "tagDelete", { cwd: state.cwd || state.directory, name: tag.name }),
      `已删除标签 ${tag.name}`,
    )
    if (ok) await loadTags(state)
  }

  async function pushTagAction(state: State, tag: Tag | null) {
    if (state.action || state.refreshing) return
    const count = state.tags?.length ?? 0
    if (!tag && count === 0) return
    const remoteName = state.overview?.remote?.name ?? "origin"
    const confirmed = await Dialog.ConfirmAsync({
      title: tag ? `推送标签 ${tag.name} 到远端？` : `推送全部 ${count} 个标签到远端？`,
      body: `将推送到远端仓库（${remoteName}）：git push ${remoteName} ${tag ? `refs/tags/${tag.name}` : "--tags"}`,
      confirmLabel: "推送",
      cancelLabel: "取消",
    })
    if (!confirmed) return
    await runTask(
      state,
      "tagPush",
      tag ? `推送标签 ${tag.name}` : "推送全部标签",
      () => call<unknown>(state, "tagPush", { cwd: state.cwd || state.directory, name: tag ? tag.name : null }),
      tag ? `已推送标签 ${tag.name}` : "已推送全部标签",
    )
  }

  async function addRemoteAction(state: State) {
    if (state.action || state.refreshing) return
    const name = await Dialog.PromptAsync({
      title: "添加远程仓库",
      body: "远程名称，例如 origin 或 upstream",
      placeholder: "origin",
      confirmLabel: "下一步",
      cancelLabel: "取消",
    })
    if (name === null || name === undefined) return
    const remoteName = name.trim()
    if (!remoteName) {
      state.notice = { tone: "danger", text: "远程名称不能为空" }
      bump(state)
      return
    }
    const url = await Dialog.PromptAsync({
      title: `远程 ${remoteName} 的地址`,
      body: "支持 https:// 或 git@github.com:owner/repo.git",
      placeholder: "https://github.com/owner/repo.git",
      confirmLabel: "下一步",
      cancelLabel: "取消",
    })
    if (url === null || url === undefined) return
    const remoteUrl = url.trim()
    if (!remoteUrl) {
      state.notice = { tone: "danger", text: "远程地址不能为空" }
      bump(state)
      return
    }
    const confirmed = await Dialog.ConfirmAsync({
      title: `添加远程 ${remoteName}？`,
      body: `地址：${remoteUrl}\n（git remote add ${remoteName} <url>）`,
      confirmLabel: "添加远程",
      cancelLabel: "取消",
    })
    if (!confirmed) return
    const ok = await runOperation(
      state,
      "remoteAdd",
      `添加远程 ${remoteName}`,
      (cwd) => call<unknown>(state, "remoteAdd", { cwd, name: remoteName, url: remoteUrl }),
      `已添加远程 ${remoteName}`,
    )
    if (ok) await loadRemotes(state)
  }

  async function editRemoteAction(state: State, remote: RemoteInfo) {
    if (state.action || state.refreshing) return
    const url = await Dialog.PromptAsync({
      title: `修改远程 ${remote.name} 地址`,
      body: "修改 fetch 地址（git remote set-url）",
      initial: remote.url,
      placeholder: "https://github.com/owner/repo.git",
      confirmLabel: "下一步",
      cancelLabel: "取消",
    })
    if (url === null || url === undefined) return
    const trimmed = url.trim()
    if (!trimmed) {
      state.notice = { tone: "danger", text: "远程地址不能为空" }
      bump(state)
      return
    }
    const confirmed = await Dialog.ConfirmAsync({
      title: `修改远程 ${remote.name} 地址？`,
      body: `${remote.url}\n→ ${trimmed}`,
      confirmLabel: "保存地址",
      cancelLabel: "取消",
    })
    if (!confirmed) return
    const ok = await runOperation(
      state,
      "remoteSetUrl",
      `修改远程 ${remote.name}`,
      (cwd) => call<unknown>(state, "remoteSetUrl", { cwd, name: remote.name, url: trimmed }),
      `已修改远程 ${remote.name} 地址`,
    )
    if (ok) await loadRemotes(state)
  }

  async function removeRemoteAction(state: State, remote: RemoteInfo) {
    if (state.action || state.refreshing) return
    const confirmed = await Dialog.ConfirmAsync({
      title: `移除远程 ${remote.name}？`,
      body: `将执行 git remote remove ${remote.name}：删除本地远程配置和相关远程跟踪分支配置，不会删除远端服务器上的仓库。`,
      confirmLabel: "移除远程",
      cancelLabel: "取消",
      destructive: true,
    })
    if (!confirmed) return
    const ok = await runOperation(
      state,
      "remoteRemove",
      `移除远程 ${remote.name}`,
      (cwd) => call<unknown>(state, "remoteRemove", { cwd, name: remote.name }),
      `已移除远程 ${remote.name}`,
    )
    if (ok) await loadRemotes(state)
  }

  async function loadStashes(state: State) {
    if (state.stashesLoading) return
    state.stashesLoading = true
    state.stashesError = undefined
    bump(state)
    try {
      const list = await call<Stash[]>(state, "stashList", { cwd: state.cwd || state.directory })
      state.stashes = list ?? []
    } catch (error) {
      state.stashesError = errorMessage(error)
    } finally {
      state.stashesLoading = false
      bump(state)
    }
  }

  async function popStashAction(state: State, selector: string) {
    if (state.action || state.refreshing) return
    const ok = await runOperation(
      state,
      "stashPop",
      `恢复 ${selector}`,
      (cwd) => call<unknown>(state, "stashPop", { cwd, selector }),
      `已恢复 ${selector}`,
    )
    if (ok) {
      if (state.stashPreviewSelector === selector) {
        state.stashPreviewSelector = undefined
        state.stashPreview = undefined
        state.stashPreviewError = undefined
      }
      await loadStashes(state)
    }
  }

  async function dropStashAction(state: State, stash: Stash) {
    if (state.action || state.refreshing) return
    const confirmed = await Dialog.ConfirmAsync({
      title: `删除 ${stash.selector}？`,
      body: `内容：${stash.message || "(无说明)"}\n删除后该 stash 将永久丢失且无法恢复。`,
      confirmLabel: "删除 stash",
      cancelLabel: "取消",
      destructive: true,
    })
    if (!confirmed) return
    const ok = await runOperation(
      state,
      "stashDrop",
      `删除 ${stash.selector}`,
      (cwd) => call<unknown>(state, "stashDrop", { cwd, selector: stash.selector }),
      `已删除 ${stash.selector}`,
    )
    if (ok) {
      if (state.stashPreviewSelector === stash.selector) {
        state.stashPreviewSelector = undefined
        state.stashPreview = undefined
        state.stashPreviewError = undefined
      }
      await loadStashes(state)
    }
  }

  async function loadWorktrees(state: State) {
    if (state.worktreesLoading) return
    state.worktreesLoading = true
    state.worktreesError = undefined
    bump(state)
    try {
      const list = await call<Worktree[]>(state, "worktrees", { cwd: state.cwd || state.directory })
      state.worktrees = list ?? []
    } catch (error) {
      state.worktreesError = errorMessage(error)
    } finally {
      state.worktreesLoading = false
      bump(state)
    }
  }

  async function addWorktreeAction(state: State) {
    if (state.action || state.refreshing) return
    const target = await Dialog.PromptAsync({
      title: "新建工作树",
      body: "输入新工作树的文件夹路径（建议绝对路径；目录不存在或为空）",
      placeholder: "例如 D:\\worktrees\\feature-x",
      confirmLabel: "下一步",
      cancelLabel: "取消",
    })
    if (target === null || target === undefined) return
    const folder = target.trim()
    if (!folder) {
      state.notice = { tone: "danger", text: "请输入文件夹路径" }
      bump(state)
      return
    }
    const mode = await Dialog.SelectAsync({
      title: "选择检出方式",
      body: folder,
      value: "create",
      options: [
        { value: "create", label: "新建分支", description: "创建新分支并在新工作树中检出" },
        { value: "existing", label: "使用现有本地分支", description: "该分支当前不能已在其他工作树检出" },
        { value: "detach", label: "分离 HEAD（detached）", description: "仅临时检出当前提交，不绑定分支" },
      ],
    })
    if (mode === null || mode === undefined) return
    const create = mode === "create"
    let branch: string | null = null
    if (mode === "create" || mode === "existing") {
      const name = await Dialog.PromptAsync({
        title: create ? "新分支名称" : "要检出的本地分支名",
        body: folder,
        placeholder: create ? "例如 feature/login" : "例如 feature/login",
        confirmLabel: create ? "新建工作树" : "检出工作树",
        cancelLabel: "取消",
      })
      if (name === null || name === undefined) return
      branch = name.trim()
      if (!branch) {
        state.notice = { tone: "danger", text: "请输入分支名称" }
        bump(state)
        return
      }
    }
    const confirmed = await Dialog.ConfirmAsync({
      title: "新建工作树？",
      body: `路径：${folder}\n${branch ? `${create ? "新建分支" : "检出分支"}：${branch}` : "方式：分离 HEAD（detached）"}`,
      confirmLabel: "新建工作树",
      cancelLabel: "取消",
    })
    if (!confirmed) return
    const ok = await runOperation(
      state,
      "worktreeAdd",
      "新建工作树",
      (cwd) => call<unknown>(state, "worktreeAdd", { cwd, path: folder, branch, create }),
      "已新建工作树",
    )
    if (ok) await loadWorktrees(state)
  }

  async function removeWorktreeAction(state: State, worktree: Worktree, force: boolean) {
    if (state.action || state.refreshing || worktree.current) return
    const label = worktree.branch ? `分支 ${worktree.branch}` : "detached HEAD"
    const confirmed = await Dialog.ConfirmAsync({
      title: `${force ? "强制移除" : "移除"}工作树（${label}）？`,
      body: force
        ? `路径：${worktree.path}\n将连同其中未提交的修改一起强制删除该工作树目录（不会删除分支）。此操作无法撤销。`
        : `路径：${worktree.path}\n只移除该工作树目录，不会删除分支；若其中还有未提交修改，git 会拒绝并提示。`,
      confirmLabel: force ? "强制移除" : "移除工作树",
      cancelLabel: "取消",
      destructive: true,
    })
    if (!confirmed) return
    const ok = await runOperation(
      state,
      force ? "worktreeRemoveForce" : "worktreeRemove",
      `${force ? "强制移除" : "移除"}工作树`,
      (cwd) => call<unknown>(state, "worktreeRemove", { cwd, path: worktree.path, force }),
      force ? "已强制移除工作树" : "已移除工作树",
    )
    if (ok) await loadWorktrees(state)
  }

  async function pollState(state: State) {
    if (state.polling || state.refreshing || state.action || !state.started || !state.overview) return
    if (Date.now() - state.loadedAt < 4000) return
    state.polling = true
    try {
      const next = (await call<Overview | null>(state, "overview", { cwd: state.cwd || state.directory })) ?? null
      const changed = JSON.stringify(next) !== JSON.stringify(state.overview)
      state.polling = false
      if (changed && !state.action && !state.refreshing) await refresh(state, true)
    } catch {
      // 轮询失败保留旧数据，等下一次可见时重试。
    } finally {
      state.polling = false
    }
  }

  async function loadDetails(state: State, hash: string) {
    if (state.detailsLoading[hash]) return
    state.detailsLoading[hash] = true
    delete state.detailsError[hash]
    bump(state)
    try {
      const details = await call<CommitDetails>(state, "show", { cwd: state.cwd || state.directory, hash })
      state.details[hash] = details
    } catch (error) {
      state.detailsError[hash] = errorMessage(error)
    } finally {
      state.detailsLoading[hash] = false
      bump(state)
    }
  }

  function toggleCommit(state: State, hash: string) {
    if (state.expandedHash === hash) {
      state.expandedHash = undefined
      bump(state)
      return
    }
    state.expandedHash = hash
    bump(state)
    if (!state.details[hash] && !state.detailsLoading[hash]) void loadDetails(state, hash)
  }

  async function loadDiff(state: State, entry: FileEntry, key: string) {
    try {
      const diff = await call<string>(state, "diff", {
        cwd: state.cwd || state.directory,
        path: entry.file.path,
        staged: entry.staged,
        untracked: entry.file.untracked,
      })
      if (state.selectedFile === key) {
        state.diffText = diff ?? ""
        setDiffDoc(state, state.diffText)
      }
    } catch (error) {
      if (state.selectedFile === key) state.diffError = errorMessage(error)
    } finally {
      if (state.selectedFile === key) {
        state.diffLoading = false
        bump(state)
      }
    }
  }

  function selectFile(state: State, entry: FileEntry) {
    const key = entry.key
    if (state.selectedFile === key) {
      state.selectedFile = undefined
      setDiffDoc(state, undefined)
      state.diffText = undefined
      state.diffError = undefined
      state.diffLoading = false
      bump(state)
      return
    }
    state.selectedFile = key
    setDiffDoc(state, undefined)
    state.diffText = undefined
    state.diffError = undefined
    state.diffLoading = true
    bump(state)
    void loadDiff(state, entry, key)
  }

  function stateForSession(sessionId: string, directory: string): State {
    const existing = states.get(sessionId)
    if (existing && existing.directory === directory) return existing
    const created = createState(sessionId, directory)
    states.set(sessionId, created)
    return created
  }

  function stateFor(props: PanelProps): State {
    return stateForSession(props.sessionId, props.directory)
  }

  function ensureStarted(state: State) {
    if (state.started) return
    state.started = true
    state.loading = true
    task.spawn(async () => {
      await refresh(state, true)
      if (!state.overview) return
      if (state.tab === "changes") void loadStashes(state)
      if (state.tab === "branches") void loadWorktrees(state)
      if (githubEnabled() && state.overview.remote) void loadInbox(state, false, true)
    })
  }

  function buildHeader(view: View, state: State): UiNode {
    const overview = state.overview
    const busy = !!state.action || state.refreshing
    let title = "Git"
    let subtitle = state.directory
    if (overview === null) {
      title = "非 Git 仓库"
      subtitle = state.directory
    } else if (overview) {
      title = overview.name || "Git"
      const parts: string[] = []
      if (overview.branch) parts.push(overview.branch)
      else if (overview.head) parts.push("游离 HEAD")
      if (overview.upstream) parts.push(`→ ${overview.upstream}`)
      if (overview.ahead > 0) parts.push(`↑${overview.ahead}`)
      if (overview.behind > 0) parts.push(`↓${overview.behind}`)
      if (overview.stashes > 0) parts.push(`stash ${overview.stashes}`)
      if (overview.operation) parts.push(`(${overview.operation} 进行中)`)
      subtitle = parts.join(" ") || overview.root
    } else if (state.loading) {
      subtitle = "读取 Git 信息…"
    }
    if (state.action) subtitle = `${subtitle} · 处理中…`
    const currentBranchPr = (state.branchPulls ?? []).find(
      (pr) => pr.head === overview?.branch && pr.state === "OPEN",
    )
    const unreadCount = state.inbox
      ? [...state.inbox.notifications, ...state.inbox.reviews, ...state.inbox.assigned, ...state.inbox.authored].filter((item) => item.unread).length
      : 0
    return ui.col({ w: "full", px: 12, py: 8, gap: 6, fill: "surface-1" }, [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        ui.icon("github", { size: 16, color: "text-weak" }),
        ui.col({ grow: 1, gap: 0, shrink: true }, [
          ui.text(title, { size: 13, weight: "semibold", color: "text-strong", truncate: true, wrap: false }),
          ui.text(subtitle, { size: 11, color: "text-weak", mono: true, truncate: true, wrap: false }),
        ]),
        ui.row({ gap: 4, align: "center", shrink: false }, [
          ...(githubEnabled() && overview?.remote
            ? [
                ui.button({
                  key: "inbox",
                  text: unreadCount > 0 ? `通知 ${unreadCount}` : "通知",
                  icon: "notifications",
                  size: "small",
                  variant: state.inboxOpen ? "neutral" : "ghost",
                  help: state.inboxError ? `GitHub 通知（读取失败：${state.inboxError}）` : unreadCount > 0 ? `GitHub 通知，${unreadCount} 条未读` : "GitHub 通知收件箱",
                  disabled: busy,
                  loading: state.action === "inboxRead",
                  onPress: view.Handler(() => {
                    void toggleInbox(state)
                  }),
                }) as UiNode,
              ]
            : []),
          ...(currentBranchPr
            ? [
                ui.button({
                  key: "header-pr",
                  text: currentBranchPr.draft ? `草稿 PR #${currentBranchPr.number}` : `PR #${currentBranchPr.number}`,
                  icon: "review",
                  size: "small",
                  variant: "ghost",
                  help: `打开当前分支关联的 PR #${currentBranchPr.number}`,
                  disabled: busy,
                  onPress: view.Handler(() => {
                    openBranchPr(state, currentBranchPr)
                  }),
                }) as UiNode,
              ]
            : []),
          ui.button({
            key: "fetch",
            text: "获取",
            icon: "outline-rotate-clockwise",
            size: "small",
            variant: "ghost",
            help: "git fetch --all --prune",
            disabled: !overview || busy,
            loading: state.action === "fetch",
            onPress: view.Handler(() => {
              void runGitAction(state, "fetch")
            }),
          }),
          ui.button({
            key: "pull",
            text: overview && overview.behind > 0 ? `拉取 ${overview.behind}` : "拉取",
            icon: "download",
            size: "small",
            variant: "ghost",
            help: overview?.upstream ? `git pull（上游 ${overview.upstream}）` : "当前分支没有上游分支，请先推送一次",
            disabled: !overview || !overview.upstream || busy,
            loading: state.action === "pull",
            onPress: view.Handler(() => {
              void runGitAction(state, "pull")
            }),
          }),
          ui.button({
            key: "push",
            text: overview && overview.ahead > 0 ? `推送 ${overview.ahead}` : "推送",
            icon: "cloud-upload",
            size: "small",
            variant: "ghost",
            help:
              overview && !overview.upstream
                ? "首次推送会设置上游分支（git push -u origin HEAD）"
                : "git push",
            disabled: !overview || !overview.branch || busy,
            loading: state.action === "push",
            onPress: view.Handler(() => {
              void runGitAction(state, "push")
            }),
          }),
          ui.button({
            key: "refresh",
            text: "刷新",
            icon: "refresh",
            size: "small",
            variant: "ghost",
            loading: state.loading && !state.action,
            disabled: busy,
            onPress: view.Handler(() => {
              void refresh(state)
            }),
          }),
          ui.iconButton({
            key: "git-more",
            icon: "outline-dots",
            label: "更多 Git 操作",
            help: "更多 Git 操作：stash / 恢复 stash / 强制推送",
            size: "small",
            variant: "ghost",
            disabled: !overview || busy,
            onPress: view.Handler(() => {
              void openMoreMenu(state)
            }),
          }),
        ]),
      ]),
    ])
  }

  function buildTabs(view: View, state: State): UiNode {
    const fileCount = state.overview?.files?.length ?? 0
    const tabs = githubEnabled() ? [...TABS, ...GITHUB_TABS] : TABS
    const items: UiTabItem[] = tabs.map((tab) => ({
      id: tab.id,
      label: tab.label,
      icon: tab.icon,
      badge:
        tab.id === "changes" && fileCount > 0
          ? String(fileCount)
          : tab.id === "pulls" && (state.pulls?.items?.length ?? 0) > 0
            ? String(state.pulls?.items.length)
            : tab.id === "issues" && (state.issues?.items?.length ?? 0) > 0
              ? String(state.issues?.items.length)
              : tab.id === "agent" && (state.agentQueue?.actions.filter((action) => action.status === "proposed").length ?? 0) > 0
                ? String(state.agentQueue?.actions.filter((action) => action.status === "proposed").length)
                : undefined,
    }))
    return ui.box({ w: "full", px: 8, py: 4, fill: "bg-base" }, [
      ui.tabs({
        key: "tabs",
        w: "full",
        items,
        value: state.tab,
        variant: "underline",
        size: "small",
        onChange: view.Handler((event) => {
          const next = event.value as Tab | undefined
          if (!next || next === state.tab || (isGithubTab(next) && !githubEnabled())) return
          state.tab = next
          state.detail = undefined
          state.inboxOpen = false
          bump(state)
          if (next === "changes" || next === "history") void loadOutgoing(state)
          if (next === "repo") {
            void loadTags(state)
            void loadRemotes(state)
          }
          if (next === "branches") {
            void loadOutgoing(state)
            void loadBranchPulls(state)
          }
          if (next === "changes" && !state.stashesLoading) void loadStashes(state)
          if (next === "branches" && !state.worktreesLoading) void loadWorktrees(state)
          if (next === "pulls" && !state.pulls && !state.pullsLoading) void loadPulls(state)
          if (next === "issues" && !state.issues && !state.issuesLoading) void loadIssues(state)
          if (next === "agent" && !state.agentQueue && !state.agentLoading) void loadAgentQueue(state)
        }),
      }),
    ])
  }

  function buildErrorRow(view: View, state: State, message: string): UiNode {
    return ui.row(
      { key: "error-row", w: "full", px: 12, py: 6, gap: 8, align: "center", fill: "status-danger-bg", radius: 6 },
      [
        ui.icon("circle-exclamation", { size: 14, color: "status-danger" }),
        ui.text(message, { size: 11, color: "text-base", grow: 1, wrap: true }),
        ui.button({
          key: "retry",
          text: "重试",
          size: "small",
          variant: "neutral",
          onPress: view.Handler(() => {
            void refresh(state)
          }),
        }),
      ],
    )
  }

  function buildNoticeRow(view: View, state: State, notice: Notice): UiNode {
    const danger = notice.tone === "danger"
    return ui.row(
      {
        key: "notice-row",
        w: "full",
        px: 12,
        py: 6,
        gap: 8,
        align: "center",
        fill: danger ? "status-danger-bg" : "status-success-bg",
        radius: 6,
      },
      [
        ui.icon(danger ? "circle-exclamation" : "circle-check", {
          size: 14,
          color: danger ? "status-danger" : "status-success",
        }),
        ui.text(notice.text, { size: 11, color: "text-base", grow: 1, wrap: true, selectable: true }),
        ui.button({
          key: "dismiss",
          text: "关闭",
          size: "small",
          variant: "ghost",
          onPress: view.Handler(() => {
            state.notice = undefined
            bump(state)
          }),
        }),
      ],
    )
  }

  function buildOperationBar(view: View, state: State, operation: string): UiNode {
    const busy = !!state.action || state.refreshing
    const label = operationLabel(operation)
    return ui.row(
      {
        key: "operation-bar",
        w: "full",
        px: 12,
        py: 6,
        gap: 8,
        align: "center",
        fill: "status-warning-bg",
        radius: 6,
      },
      [
        ui.icon("warning", { size: 14, color: "status-warning" }),
        ui.text(`${label}进行中：解决冲突并暂存文件后点「继续」，或中止本次${label}。`, {
          size: 11,
          color: "text-base",
          grow: 1,
          wrap: true,
        }),
        ui.button({
          key: "continue",
          text: "继续",
          icon: "check",
          size: "small",
          variant: "neutral",
          disabled: busy,
          loading: state.action === "continue",
          onPress: view.Handler(() => {
            void continueOperation(state, operation)
          }),
        }),
        ui.button({
          key: "abort",
          text: "中止",
          icon: "close",
          size: "small",
          variant: "danger",
          disabled: busy,
          loading: state.action === "abort",
          onPress: view.Handler(() => {
            void abortOperation(state, operation)
          }),
        }),
      ],
    )
  }

  function buildOutgoingSection(view: View, state: State): UiNode {
    const busy = !!state.action || state.refreshing
    const outgoing = state.outgoing
    const unpushed = outgoing?.unpushed ?? []
    const children: UiNode[] = [
      ui.row({ key: "outgoing-header", w: "full", px: 8, py: 4, gap: 6, align: "center", wrap: true }, [
        ui.icon("cloud-upload", { size: 13, color: "text-weak" }),
        ui.text("未推送提交", { size: 11, weight: "semibold", color: "text-weak" }),
        ui.badge({ key: "outgoing-count", text: String(unpushed.length), variant: unpushed.length > 0 ? "warning" : "subtle", mono: true }),
        ...(outgoing?.base
          ? [
              ui.text(`相对 ${outgoing.base} 领先 ${outgoing.ahead} 个提交`, {
                key: "outgoing-base",
                size: 10,
                color: "text-weaker",
                truncate: true,
                wrap: false,
              }) as UiNode,
            ]
          : []),
        ...(state.outgoingLoading ? [ui.loader({ key: "outgoing-loader", size: 12 }) as UiNode] : []),
        ui.spacer({ grow: 1 }),
        ui.button({
          key: "outgoing-push",
          text: "推送",
          icon: "cloud-upload",
          size: "small",
          variant: "contrast",
          help: "git push（首次推送自动设置上游分支）",
          disabled: busy || !state.overview?.branch || (unpushed.length === 0 && (outgoing?.ahead ?? 0) === 0),
          loading: state.action === "push",
          onPress: view.Handler(() => {
            void runGitAction(state, "push")
          }),
        }),
      ]),
    ]
    if (state.outgoingError) {
      children.push(
        ui.box({ key: "outgoing-error", w: "full", px: 8 }, [
          buildGithubErrorRow(view, `读取未推送提交失败：${state.outgoingError}`, () => {
            void loadOutgoing(state)
          }),
        ]),
      )
    }
    for (const commit of unpushed.slice(0, 10)) {
      children.push(
        ui.row({ key: `outgoing:${commit.hash}`, w: "full", px: 8, py: 3, gap: 6, align: "center" }, [
          ui.badge({ text: commit.hash.slice(0, 7), variant: "neutral", mono: true }),
          ui.text(commit.subject || "(无提交说明)", {
            size: 11,
            color: "text-base",
            grow: 1,
            shrink: true,
            truncate: true,
            wrap: false,
          }),
          ui.text(`${commit.author || "未知作者"} · ${relativeTime(commit.date)}`, {
            size: 10,
            color: "text-weaker",
            shrink: false,
          }),
        ]),
      )
    }
    if (unpushed.length > 10) {
      children.push(ui.text(`… 其余 ${unpushed.length - 10} 个未推送提交`, { key: "outgoing-more", size: 10, color: "text-weaker" }))
    }
    return ui.col(
      { key: "outgoing-section", w: "full", gap: 2, px: 4, pt: 6, pb: 6, fill: "bg-base", border: "border-weak", borderWidth: 1, radius: 6 },
      children,
    )
  }

  function buildStashSection(view: View, state: State): UiNode {
    const busy = !!state.action || state.refreshing
    const stashes = state.stashes ?? []
    const children: UiNode[] = [
      ui.row({ key: "stash-header", w: "full", px: 8, py: 4, gap: 6, align: "center" }, [
        ui.icon("archive", { size: 13, color: "text-weak" }),
        ui.text("Stash 列表", { size: 11, weight: "semibold", color: "text-weak" }),
        ...(state.stashes ? [ui.badge({ key: "stash-count", text: String(stashes.length), variant: "subtle", mono: true }) as UiNode] : []),
        ...(state.stashesLoading ? [ui.loader({ key: "stash-loader", size: 12 }) as UiNode] : []),
        ui.spacer({ grow: 1 }),
        ui.button({
          key: "stash-refresh",
          text: "刷新",
          icon: "refresh",
          size: "small",
          variant: "ghost",
          disabled: state.stashesLoading || busy,
          onPress: view.Handler(() => {
            void loadStashes(state)
          }),
        }),
      ]),
    ]
    if (state.stashesError) {
      children.push(
        ui.box({ key: "stash-error", w: "full", px: 8 }, [
          buildGithubErrorRow(view, `读取 stash 失败：${state.stashesError}`, () => {
            void loadStashes(state)
          }),
        ]),
      )
    }
    if (!state.stashes && state.stashesLoading) {
      children.push(ui.text("读取 stash…", { key: "stash-loading", size: 11, color: "text-weak" }))
    } else if (state.stashes && stashes.length === 0) {
      children.push(ui.text("没有 stash", { key: "stash-empty", size: 11, color: "text-weaker" }))
    }
    for (const stash of stashes.slice(0, 6)) {
      children.push(
        ui.row({ key: `stash:${stash.selector}`, w: "full", px: 8, py: 4, gap: 6, align: "center", radius: 6, hover: "surface-hover" }, [
          ui.badge({ text: stash.selector, variant: "neutral", mono: true }),
          ui.text(stash.message || "(无说明)", { size: 11, color: "text-base", grow: 1, shrink: true, truncate: true, wrap: false }),
          ui.text(relativeIso(stash.date), { size: 10, color: "text-weaker" }),
          ui.button({
            key: `stash-preview:${stash.selector}`,
            text: state.stashPreviewSelector === stash.selector ? "收起" : "预览",
            icon: state.stashPreviewSelector === stash.selector ? "collapse" : "expand",
            size: "small",
            variant: "ghost",
            help: "查看该 stash 的文件统计和差异（git stash show）",
            disabled: busy,
            onPress: view.Handler(() => {
              void toggleStashPreview(state, stash)
            }),
          }),
          ui.button({
            key: `stash-pop:${stash.selector}`,
            text: "恢复",
            icon: "expand",
            size: "small",
            variant: "ghost",
            help: "git stash pop 该 stash（冲突时请在顶部操作条处理）",
            disabled: busy,
            onPress: view.Handler(() => {
              void popStashAction(state, stash.selector)
            }),
          }),
          ui.button({
            key: `stash-drop:${stash.selector}`,
            text: "删除",
            icon: "trash",
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: view.Handler(() => {
              void dropStashAction(state, stash)
            }),
          }),
        ]),
      )
      if (state.stashPreviewSelector === stash.selector) {
        children.push(
          ui.col({ key: `stash-preview:${stash.selector}`, w: "full", gap: 3, px: 8, pb: 6, pt: 2 }, [
            ...(state.stashPreviewLoading
              ? [
                  ui.row({ w: "full", gap: 6, align: "center" }, [
                    ui.loader({ size: 12 }),
                    ui.text("读取 stash 内容…", { size: 11, color: "text-weak" }),
                  ]) as UiNode,
                ]
              : []),
            ...(state.stashPreviewError
              ? [ui.text(`读取 stash 失败：${state.stashPreviewError}`, { size: 11, color: "status-danger", wrap: true }) as UiNode]
              : []),
            ...(state.stashPreview?.stat?.trim()
              ? [
                  ui.text(state.stashPreview.stat, {
                    key: "stash-stat",
                    size: 10,
                    mono: true,
                    color: "text-weak",
                    wrap: true,
                    selectable: true,
                  }) as UiNode,
                ]
              : []),
            ...(state.stashPreview?.patch?.trim()
              ? [
                  ui.box(
                    {
                      key: "stash-patch",
                      w: "full",
                      px: 8,
                      py: 6,
                      fill: "bg-weak",
                      border: "border-weak",
                      borderWidth: 1,
                      radius: 4,
                    },
                    [
                      ui.text(clipDiff(state.stashPreview.patch), {
                        size: 10,
                        mono: true,
                        color: "text-base",
                        wrap: true,
                        selectable: true,
                      }),
                    ],
                  ) as UiNode,
                ]
              : []),
            ...(state.stashPreview && !state.stashPreview.patch.trim() && !state.stashPreviewLoading
              ? [ui.text("(该 stash 没有可显示的差异)", { key: "stash-patch-empty", size: 11, color: "text-weaker" }) as UiNode]
              : []),
          ]),
        )
      }
    }
    if (stashes.length > 6) {
      children.push(ui.text(`… 其余 ${stashes.length - 6} 个 stash`, { key: "stash-more", size: 10, color: "text-weaker" }))
    }
    return ui.col(
      { key: "stash-section", w: "full", gap: 2, px: 4, pt: 6, pb: 6, fill: "bg-base", border: "border-weak", borderWidth: 1, radius: 6 },
      children,
    )
  }

  function buildWorktreeSection(view: View, state: State): UiNode {
    const busy = !!state.action || state.refreshing
    const list = state.worktrees ?? []
    const children: UiNode[] = [
      ui.row({ key: "wt-header", w: "full", px: 8, py: 4, gap: 6, align: "center" }, [
        ui.icon("folder", { size: 13, color: "text-weak" }),
        ui.text("工作树（worktree）", { size: 11, weight: "semibold", color: "text-weak" }),
        ...(state.worktrees ? [ui.badge({ key: "wt-count", text: String(list.length), variant: "subtle", mono: true }) as UiNode] : []),
        ...(state.worktreesLoading ? [ui.loader({ key: "wt-loader", size: 12 }) as UiNode] : []),
        ui.spacer({ grow: 1 }),
        ui.button({
          key: "wt-add",
          text: "新建",
          icon: "plus",
          size: "small",
          variant: "ghost",
          disabled: busy,
          onPress: view.Handler(() => {
            void addWorktreeAction(state)
          }),
        }),
        ui.button({
          key: "wt-refresh",
          text: "刷新",
          icon: "refresh",
          size: "small",
          variant: "ghost",
          disabled: state.worktreesLoading || busy,
          onPress: view.Handler(() => {
            void loadWorktrees(state)
          }),
        }),
      ]),
    ]
    if (state.worktreesError) {
      children.push(
        ui.box({ key: "wt-error", w: "full", px: 8 }, [
          buildGithubErrorRow(view, `读取工作树失败：${state.worktreesError}`, () => {
            void loadWorktrees(state)
          }),
        ]),
      )
    }
    if (!state.worktrees && state.worktreesLoading) {
      children.push(ui.text("读取工作树…", { key: "wt-loading", size: 11, color: "text-weak" }))
    }
    for (const worktree of list.slice(0, 8)) {
      const label = worktree.branch ?? (worktree.detached ? "detached HEAD" : worktree.bare ? "bare" : "未知")
      children.push(
        ui.col({ key: `wt:${worktree.path}`, w: "full", px: 8, py: 4, gap: 2 }, [
          ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
            ui.badge({ text: label, variant: worktree.current ? "accent" : "neutral", mono: true }),
            ...(worktree.current ? [ui.badge({ key: "wt-current", text: "当前", variant: "success" }) as UiNode] : []),
            ...(worktree.locked ? [ui.badge({ key: "wt-locked", text: "locked", variant: "warning" }) as UiNode] : []),
            ...(worktree.prunable ? [ui.badge({ key: "wt-prunable", text: "目录不存在", variant: "danger" }) as UiNode] : []),
            ui.spacer({ grow: 1 }),
            ...(!worktree.current
              ? [
                  ui.button({
                    key: `wt-remove:${worktree.path}`,
                    text: "移除",
                    icon: "close",
                    size: "small",
                    variant: "ghost",
                    disabled: busy,
                    onPress: view.Handler(() => {
                      void removeWorktreeAction(state, worktree, false)
                    }),
                  }) as UiNode,
                  ui.button({
                    key: `wt-force:${worktree.path}`,
                    text: "强制移除",
                    icon: "trash",
                    size: "small",
                    variant: "ghost",
                    disabled: busy,
                    onPress: view.Handler(() => {
                      void removeWorktreeAction(state, worktree, true)
                    }),
                  }) as UiNode,
                ]
              : []),
          ]),
          ui.text(worktree.path, { size: 10, mono: true, color: "text-weak", truncate: true, wrap: false, selectable: true }),
        ]),
      )
    }
    if (list.length > 8) {
      children.push(ui.text(`… 其余 ${list.length - 8} 个工作树`, { key: "wt-more", size: 10, color: "text-weaker" }))
    }
    return ui.col(
      { key: "worktree-section", w: "full", gap: 2, px: 4, pt: 6, pb: 6, fill: "bg-base", border: "border-weak", borderWidth: 1, radius: 6 },
      children,
    )
  }

  function buildChanges(view: View, state: State): UiNode {
    const overview = state.overview
    if (!overview) return messageBox("folder", "当前会话目录不在 Git 仓库中")
    const entries = fileEntries(overview)
    const busy = !!state.action || state.refreshing
    const stagedCount = entries.filter((entry) => entry.section === "staged").length

    const buildFileRow = (entry: FileEntry): UiNode => {
      const status = fileStatus(entry.file, entry.section)
      const selected = state.selectedFile === entry.key
      const label =
        entry.section === "conflict"
          ? "冲突"
          : entry.section === "staged"
            ? "已暂存"
            : entry.file.untracked
              ? "未跟踪"
              : "未暂存"
      const actions: UiNode[] = []
      if (entry.section === "staged") {
        actions.push(
          ui.iconButton({
            key: `unstage:${entry.key}`,
            icon: "minus",
            label: "取消暂存",
            help: "取消暂存此文件",
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: () => {
              void stageFiles(state, [entry.file.path], "unstage")
            },
          }),
        )
      } else if (entry.section === "unstaged") {
        actions.push(
          ui.iconButton({
            key: `stage:${entry.key}`,
            icon: "plus",
            label: "暂存",
            help: "暂存此文件",
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: () => {
              void stageFiles(state, [entry.file.path], "stage")
            },
          }),
        )
        actions.push(
          ui.iconButton({
            key: `discard:${entry.key}`,
            icon: "outline-undo",
            label: "丢弃修改",
            help: entry.file.untracked ? "删除未跟踪文件（不可恢复）" : "丢弃此文件的未暂存修改（不可恢复）",
            size: "small",
            variant: "ghost",
            color: "status-danger",
            disabled: busy,
            onPress: () => {
              void discardEntries(state, [entry])
            },
          }),
        )
      } else {
        actions.push(
          ui.iconButton({
            key: `resolve:${entry.key}`,
            icon: "check",
            label: "标记已解决",
            help: "git add 标记该冲突文件已解决",
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: () => {
              void stageFiles(state, [entry.file.path], "resolve")
            },
          }),
        )
      }
      const children: UiNode[] = [
        ui.row({ key: `rowwrap:${entry.key}`, w: "full", gap: 2, align: "center" }, [
          ui.row(
            {
              key: `row:${entry.key}`,
              grow: 1,
              shrink: true,
              px: 8,
              py: 5,
              gap: 8,
              align: "center",
              radius: 6,
              fill: selected ? "surface-selected" : undefined,
              hover: "surface-hover",
              onPress: () => selectFile(state, entry),
            },
            [
              ui.badge({ text: status, variant: statusVariant(status), mono: true }),
              ui.text(entry.file.origPath ? `${entry.file.origPath} → ${entry.file.path}` : entry.file.path, {
                size: 12,
                mono: true,
                color: "text-base",
                grow: 1,
                shrink: true,
                truncate: true,
                wrap: false,
              }),
              ui.text(label, { size: 11, color: "text-weaker" }),
            ],
          ),
          ...actions,
        ]),
      ]
      if (selected) {
        if (state.diffLoading) {
          children.push(
            ui.row({ key: "diff-loading", w: "full", px: 12, py: 8, gap: 8, align: "center" }, [
              ui.loader({ size: 14 }),
              ui.text("读取差异…", { size: 11, color: "text-weak" }),
            ]),
          )
        } else if (state.diffError) {
          children.push(
            ui.box(
              { key: "diff-error", w: "full", px: 10, py: 8, ml: 28, fill: "status-danger-bg", radius: 6 },
              [ui.text(state.diffError, { size: 11, color: "text-base", wrap: true, selectable: true })],
            ),
          )
        } else if (!(state.diffText ?? "").trim()) {
          children.push(
            ui.box({ key: "diff-empty", w: "full", px: 10, py: 8, ml: 28 }, [
              ui.text("(无文本差异)", { size: 11, color: "text-weaker" }),
            ]),
          )
        } else if (state.diffDoc) {
          const lineCount = (state.diffText ?? "").split(/\r?\n/).length
          const height = Math.max(120, Math.min(460, lineCount * 18 + 28))
          children.push(
            ui.box(
              {
                key: "diff-body",
                w: "full",
                ml: 28,
                mb: 6,
                border: "border-weak",
                borderWidth: 1,
                radius: 6,
                clip: true,
              },
              [ui.diffView({ key: "diff-view", w: "full", h: height, diff: state.diffDoc, mode: "unified" })],
            ),
          )
        } else {
          const rawDiff = state.diffText ?? ""
          const totalLines = rawDiff.split(/\r?\n/).length
          const text = state.diffExpanded ? rawDiff : clipDiff(rawDiff)
          children.push(
            ui.col({ key: "diff-body", w: "full", ml: 28, mb: 6, gap: 4 }, [
              ui.box(
                {
                  key: "diff-text",
                  w: "full",
                  px: 10,
                  py: 8,
                  fill: "bg-weak",
                  border: "border-weak",
                  borderWidth: 1,
                  radius: 6,
                },
                [ui.text(text, { size: 11, mono: true, color: "text-base", wrap: true, selectable: true })],
              ),
              ...(totalLines > 400
                ? [
                    ui.button({
                      key: "diff-toggle",
                      text: state.diffExpanded ? "收起差异" : `展开全部（共 ${totalLines} 行）`,
                      icon: state.diffExpanded ? "collapse" : "expand",
                      size: "small",
                      variant: "ghost",
                      onPress: view.Handler(() => {
                        state.diffExpanded = !state.diffExpanded
                        bump(state)
                      }),
                    }) as UiNode,
                  ]
                : []),
            ]),
          )
        }
      }
      return ui.col({ key: entry.key, w: "full", gap: 2 }, children)
    }

    const groups: { section: Section; title: string; items: FileEntry[] }[] = [
      { section: "conflict", title: "冲突", items: entries.filter((entry) => entry.section === "conflict") },
      { section: "staged", title: "已暂存", items: entries.filter((entry) => entry.section === "staged") },
      { section: "unstaged", title: "未暂存", items: entries.filter((entry) => entry.section === "unstaged") },
    ]

    const nodes: UiNode[] = []
    for (const group of groups) {
      if (group.items.length === 0) continue
      const bulkMode: "stage" | "unstage" | "resolve" =
        group.section === "staged" ? "unstage" : group.section === "conflict" ? "resolve" : "stage"
      const bulkText =
        group.section === "staged" ? "全部取消暂存" : group.section === "conflict" ? "全部标记已解决" : "全部暂存"
      const bulkIcon = group.section === "staged" ? "minus" : group.section === "conflict" ? "check" : "plus"
      nodes.push(
        ui.row({ key: `group:${group.section}`, w: "full", px: 6, pt: 8, pb: 2, gap: 6, align: "center" }, [
          ui.text(group.title, { size: 11, weight: "semibold", color: "text-weak" }),
          ui.badge({ text: String(group.items.length), variant: "subtle", mono: true }),
          ui.spacer({ grow: 1 }),
          ...(group.section === "unstaged"
            ? [
                ui.button({
                  key: `bulk-discard:${group.section}`,
                  text: "全部丢弃",
                  icon: "outline-undo",
                  size: "small",
                  variant: "ghost",
                  disabled: busy,
                  onPress: () => {
                    void discardEntries(state, group.items)
                  },
                }) as UiNode,
              ]
            : []),
          ui.button({
            key: `bulk:${group.section}`,
            text: bulkText,
            icon: bulkIcon,
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: () => {
              void stageFiles(
                state,
                group.items.map((entry) => entry.file.path),
                bulkMode,
              )
            },
          }),
        ]),
      )
      for (const entry of group.items) nodes.push(buildFileRow(entry))
    }

    const commitBox = ui.col({ key: "commit-box", w: "full", gap: 6, px: 8, pt: 8, pb: 6, fill: "surface-1" }, [
      ui.field({
        key: "commit-message",
        editor: commitEditor,
        w: "full",
        minH: 52,
        maxH: 140,
        multiline: true,
        placeholder:
          entries.length === 0
            ? "工作区干净；可填写新的提交说明后点「修改上次提交」"
            : "提交说明（必填）；Ctrl/Cmd+Enter 提交已暂存",
        disabled: busy,
        onSubmit: view.Handler(() => {
          void commitChanges(state, stagedCount > 0 ? "staged" : entries.length > 0 ? "all" : "amend")
        }),
      }),
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.button({
          key: "commit-staged",
          text: "提交已暂存",
          icon: "check",
          size: "small",
          variant: "contrast",
          disabled: busy || stagedCount === 0,
          loading: state.action === "commit",
          onPress: view.Handler(() => {
            void commitChanges(state, "staged")
          }),
        }),
        ui.button({
          key: "commit-all",
          text: "提交全部",
          icon: "checklist",
          size: "small",
          variant: "neutral",
          disabled: busy || entries.length === 0,
          loading: state.action === "commitAll",
          onPress: view.Handler(() => {
            void commitChanges(state, "all")
          }),
        }),
        ui.button({
          key: "commit-push",
          text: "提交并推送",
          icon: "cloud-upload",
          size: "small",
          variant: "neutral",
          help: "有已暂存内容时提交已暂存，否则提交全部；提交成功后立即推送",
          disabled: busy || entries.length === 0,
          loading: state.action === "commitPush",
          onPress: view.Handler(() => {
            void commitAndPush(state)
          }),
        }),
        ui.button({
          key: "commit-amend",
          text: "修改上次提交",
          icon: "edit",
          size: "small",
          variant: "ghost",
          help: "git commit --amend（只包含已暂存内容；未填写说明时保留原提交说明）",
          disabled: busy || !overview.head,
          loading: state.action === "amend",
          onPress: view.Handler(() => {
            void commitChanges(state, "amend")
          }),
        }),
      ]),
    ])

    const stashSection = ui.box({ key: "stash-wrap", w: "full", px: 8, pb: 6 }, [buildStashSection(view, state)])
    const showOutgoing = !!state.outgoingError || (!!state.outgoing && (state.outgoing.unpushed.length > 0 || state.outgoing.ahead > 0))
    const outgoingSection = showOutgoing
      ? ui.box({ key: "outgoing-wrap", w: "full", px: 8, pb: 6 }, [buildOutgoingSection(view, state)])
      : null
    if (entries.length === 0) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [
        commitBox,
        ...(outgoingSection ? [outgoingSection] : []),
        stashSection,
        messageBox(
          "circle-check",
          overview.head ? "工作区干净，没有待处理的变更；可在上方填写新说明并修改上次提交" : "工作区干净，没有待处理的变更",
        ),
      ])
    }

    return ui.col({ w: "full", grow: 1, gap: 0 }, [
      commitBox,
      ...(outgoingSection ? [outgoingSection] : []),
      stashSection,
      ui.col({ key: "changes-list", w: "full", grow: 1, scrollY: true, px: 8, pt: 4, pb: 10, gap: 2 }, nodes),
    ])
  }

  function buildCommitDetails(view: View, state: State, commit: Commit): UiNode {
    const details = state.details[commit.hash]
    if (state.detailsError[commit.hash]) {
      return ui.box(
        { key: `details:${commit.hash}`, w: "full", ml: 30, px: 10, py: 8, fill: "status-danger-bg", radius: 6 },
        [
          ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.text(state.detailsError[commit.hash] ?? "", { size: 11, color: "text-base", grow: 1, wrap: true }),
            ui.button({
              text: "重试",
              size: "small",
              variant: "neutral",
              onPress: () => {
                void loadDetails(state, commit.hash)
              },
            }),
          ]),
        ],
      )
    }
    if (!details) {
      return ui.row({ key: `details:${commit.hash}`, w: "full", ml: 30, px: 10, py: 8, gap: 8, align: "center" }, [
        ui.loader({ size: 14 }),
        ui.text("加载提交详情…", { size: 11, color: "text-weak" }),
      ])
    }
    const shown = details.files.slice(0, 50)
    const children: UiNode[] = [
      ui.text(`${details.author} <${details.email}> · ${formatDate(details.date)}`, {
        key: "meta",
        size: 11,
        color: "text-weak",
        truncate: true,
        wrap: false,
      }),
    ]
    if (details.body) {
      children.push(ui.text(details.body, { key: "body", size: 12, color: "text-base", wrap: true, selectable: true }))
    }
    children.push(ui.divider({ key: "divider", w: "full" }))
    children.push(
      ui.text(`变更文件（${details.files.length}）`, {
        key: "files-title",
        size: 11,
        weight: "semibold",
        color: "text-weak",
      }),
    )
    for (const file of shown) {
      children.push(
        ui.row({ key: `${file.status}:${file.path}`, w: "full", gap: 6, align: "center" }, [
          ui.text(file.status, { size: 11, mono: true, color: "text-weaker", w: 18 }),
          ui.text(file.path, {
            size: 11,
            mono: true,
            color: "text-base",
            grow: 1,
            shrink: true,
            truncate: true,
            wrap: false,
          }),
        ]),
      )
    }
    if (details.files.length > shown.length) {
      children.push(
        ui.text(`… 其余 ${details.files.length - shown.length} 个文件`, {
          key: "more-files",
          size: 11,
          color: "text-weaker",
        }),
      )
    }
    children.push(ui.divider({ key: "actions-divider", w: "full" }))
    const busy = !!state.action || state.refreshing
    children.push(
      ui.row({ key: "commit-actions", w: "full", gap: 4, align: "center", wrap: true }, [
        ui.button({
          key: `commit-copy:${commit.hash}`,
          text: "复制 hash",
          icon: "copy",
          size: "small",
          variant: "ghost",
          onPress: () => copyCommitHash(state, commit.hash),
        }),
        ui.button({
          key: `commit-open:${commit.hash}`,
          text: "GitHub",
          icon: "square-arrow-top-right",
          size: "small",
          variant: "ghost",
          disabled: !state.overview?.remote,
          onPress: () => openCommitOnGithub(state, commit.hash),
        }),
        ui.button({
          key: `commit-cherry:${commit.hash}`,
          text: "拣选",
          icon: "fork",
          size: "small",
          variant: "ghost",
          help: "git cherry-pick 该提交到当前分支",
          disabled: busy,
          onPress: () => {
            void cherryPickHash(state, commit.hash)
          },
        }),
        ui.button({
          key: `commit-revert:${commit.hash}`,
          text: "回滚",
          icon: "outline-undo",
          size: "small",
          variant: "ghost",
          help: "创建一个反向提交来撤销该提交",
          disabled: busy,
          onPress: () => {
            void revertHash(state, commit.hash)
          },
        }),
      ]),
    )
    // 使用纵向布局：ui.box 的子节点会互相叠放，提交详情需要按行依次排列。
    return ui.col(
      {
        key: `details:${commit.hash}`,
        w: "full",
        ml: 30,
        mb: 4,
        gap: 5,
        px: 10,
        py: 8,
        fill: "bg-weak",
        border: "border-weak",
        borderWidth: 1,
        radius: 6,
      },
      children,
    )
  }

  function buildCommitRow(view: View, state: State, index: number): UiNode {
    const commit = state.commits[index]
    if (!commit) return ui.box({})
    const row = state.graph.rows[index]
    const unpushed = state.outgoing?.unpushed.some((item) => item.hash === commit.hash) ?? false
    const expanded = state.expandedHash === commit.hash
    const refBadges: UiNode[] = commit.refs.map((ref) =>
      ui.badge({
        key: `${ref.kind}:${ref.name}`,
        text: refLabel(ref),
        variant: refVariant(ref),
        mono: true,
      }),
    )
    const children: UiNode[] = [
      ui.row(
        {
          key: `main:${commit.hash}`,
          w: "full",
          px: 8,
          py: 6,
          gap: 8,
          align: "center",
          radius: 6,
          fill: expanded ? "surface-selected" : undefined,
          hover: "surface-hover",
          onPress: () => toggleCommit(state, commit.hash),
        },
        [
          row ? graphCanvas(row, state.graph.lanes) : ui.box({ w: 20, h: 30 }),
          ui.col({ grow: 1, shrink: true, gap: 2 }, [
            ui.text(commit.subject || "(无提交说明)", {
              size: 12,
              weight: "medium",
              color: "text-strong",
              truncate: true,
              wrap: false,
            }),
            ui.row({ w: "full", gap: 6, align: "center" }, [
              ui.text(commit.hash.slice(0, 7), { size: 11, mono: true, color: "text-weaker" }),
              ...(unpushed ? [ui.badge({ key: "unpushed", text: "未推送", variant: "warning" }) as UiNode] : []),
              ui.text(commit.author || "未知作者", {
                size: 11,
                color: "text-weak",
                grow: 1,
                shrink: true,
                truncate: true,
                wrap: false,
              }),
              ui.text(relativeTime(commit.date), { size: 11, color: "text-weaker" }),
            ]),
            ...(refBadges.length > 0
              ? [ui.row({ key: `refs:${commit.hash}`, w: "full", gap: 4, align: "center", wrap: true }, refBadges)]
              : []),
          ]),
        ],
      ),
    ]
    if (expanded) children.push(buildCommitDetails(view, state, commit))
    return ui.col({ key: commit.hash, w: "full", gap: 2 }, children)
  }

  function buildHistory(view: View, state: State): UiNode {
    const scopeItems = SCOPES.map((scope) => ({ id: scope.id, label: scope.label }))
    const nodes: UiNode[] = [
      ui.row({ key: "history-toolbar", w: "full", px: 10, pt: 8, pb: 6, gap: 8, align: "center" }, [
        ui.segmented({
          key: "scope",
          items: scopeItems,
          value: state.scope,
          showLabels: true,
          onChange: view.Handler((event) => {
            const next = event.value as Scope | undefined
            if (!next || next === state.scope || state.action || state.refreshing) return
            state.scope = next
            void reloadCommits(state)
          }),
        }),
        ui.text(`最多显示 ${COMMIT_LIMIT} 条`, { size: 11, color: "text-weaker", grow: 1, truncate: true }),
        ui.button({
          key: "history-undo-last",
          text: "撤销上次提交",
          icon: "outline-undo",
          size: "small",
          variant: "ghost",
          disabled: !!state.action || state.refreshing || !state.overview?.head,
          loading: state.action === "undoCommit",
          onPress: view.Handler(() => {
            void undoLastCommitAction(state)
          }),
        }),
      ]),
    ]
    if (state.commits.length === 0) {
      nodes.push(messageBox("branch", state.loading ? "读取提交历史…" : "当前范围内没有提交记录"))
      return ui.col({ w: "full", grow: 1, gap: 0 }, nodes)
    }
    nodes.push(
      ui.virtualList({
        key: "commits",
        w: "full",
        grow: 1,
        count: state.commits.length,
        estimatedRowHeight: 52,
        version: `${state.version}:${state.commits.length}`,
        rowKey: (index) => state.commits[index]?.hash ?? String(index),
        renderRow: (index) => buildCommitRow(view, state, index),
      }),
    )
    return ui.col({ w: "full", grow: 1, gap: 0 }, nodes)
  }

  function buildBranchRow(state: State, branch: Branch, key: string): UiNode {
    const busy = !!state.action || state.refreshing
    const meta: UiNode[] = []
    if (branch.current) meta.push(ui.badge({ key: "current", text: "当前", variant: "accent" }))
    if (branch.gone) meta.push(ui.badge({ key: "gone", text: "上游已删除", variant: "warning" }))
    if (branch.ahead > 0) meta.push(ui.badge({ key: "ahead", text: `↑${branch.ahead}`, variant: "success", mono: true }))
    if (branch.behind > 0) meta.push(ui.badge({ key: "behind", text: `↓${branch.behind}`, variant: "warning", mono: true }))
    // 分支关联 PR：branchPulls 按 head 分支名匹配本地分支。
    const relatedPrs = branch.remote ? [] : (state.branchPulls ?? []).filter((pr) => pr.head === branch.name)
    const prChips: UiNode[] = []
    for (const pr of relatedPrs.slice(0, 3)) {
      const label =
        pr.state === "OPEN"
          ? pr.draft
            ? `草稿 #${pr.number}`
            : `PR #${pr.number}`
          : pr.state === "MERGED"
            ? `已合并 #${pr.number}`
            : `已关闭 #${pr.number}`
      prChips.push(
        ui.row(
          {
            key: `branch-pr:${branch.name}:${pr.number}`,
            gap: 3,
            px: 5,
            py: 1,
            align: "center",
            radius: 4,
            fill: "bg-weak",
            hover: "surface-hover",
            help: `打开 PR #${pr.number}${pr.title ? ` · ${pr.title}` : ""}（${pr.state}）`,
            onPress: () => openBranchPr(state, pr),
          },
          [
            ui.icon("review", { size: 11, color: pr.state === "OPEN" ? "accent" : "text-weak" }),
            ui.text(label, { size: 10, color: "text-base" }),
          ],
        ),
      )
    }
    if (relatedPrs.length > 3) {
      prChips.push(ui.text(`+${relatedPrs.length - 3}`, { key: "branch-pr-more", size: 10, color: "text-weaker" }))
    }
    const detail = [
      branch.upstream ? `→ ${branch.upstream}` : "",
      branch.subject || "(无提交说明)",
      relativeTime(branch.date),
    ]
      .filter(Boolean)
      .join(" · ")
    const actions: UiNode[] = []
    if (!branch.current && !branch.worktree) {
      actions.push(
        ui.iconButton({
          key: `checkout:${key}`,
          icon: "enter",
          label: branch.remote ? `检出 ${remoteLocalName(branch.name)}` : `切换到 ${branch.name}`,
          help: branch.remote
            ? `检出为本地分支 ${remoteLocalName(branch.name)} 并跟踪 ${branch.name}`
            : `切换到分支 ${branch.name}`,
          size: "small",
          variant: "ghost",
          disabled: busy,
          onPress: () => {
            void checkoutBranchAction(state, branch)
          },
        }),
      )
    }
    if (!branch.remote && !branch.current && !branch.worktree) {
      actions.push(
        ui.iconButton({
          key: `delete:${key}`,
          icon: "trash",
          label: `删除分支 ${branch.name}`,
          help: `删除本地分支 ${branch.name}`,
          size: "small",
          variant: "ghost",
          color: "status-danger",
          disabled: busy,
          onPress: () => {
            void deleteBranchAction(state, branch)
          },
        }),
      )
    }
    if (!branch.current) {
      const anchor = `more:${key}`
      actions.push(
        ui.iconButton({
          key: anchor,
          icon: "outline-dots",
          label: `更多分支操作 ${branch.name}`,
          help: "合并 / 变基 / 删除此分支",
          size: "small",
          variant: "ghost",
          disabled: busy,
          onPress: () => {
            void openBranchMenu(state, branch, anchor)
          },
        }),
      )
    }
    return ui.row(
      {
        key,
        w: "full",
        px: 10,
        py: 6,
        gap: 8,
        align: "center",
        hover: "surface-hover",
        radius: 6,
      },
      [
        ui.icon(branch.remote ? "globe" : "branch", {
          size: 14,
          color: branch.current ? "accent" : "text-weak",
        }),
        ui.col({ grow: 1, shrink: true, gap: 2 }, [
          ui.row({ w: "full", gap: 5, align: "center" }, [
            ui.text(branch.name, {
              size: 12,
              mono: true,
              weight: branch.current ? "semibold" : "regular",
              color: "text-base",
              truncate: true,
              wrap: false,
            }),
            ...meta,
          ]),
          ui.text(detail, { size: 11, color: "text-weak", truncate: true, wrap: false }),
          ...(prChips.length > 0
            ? [
                ui.row(
                  { key: `branch-prs:${key}`, w: "full", gap: 4, align: "center", wrap: true },
                  prChips,
                ) as UiNode,
              ]
            : []),
        ]),
        ...(branch.worktree
          ? [
              ui.text(`其它工作区：${branch.worktree}`, {
                size: 10,
                color: "text-weaker",
                maxW: 200,
                truncate: true,
                wrap: false,
                help: `工作树目录：${branch.worktree}`,
              }) as UiNode,
            ]
          : []),
        ...actions,
      ],
    )
  }

  function buildRepoTab(view: View, state: State): UiNode {
    const overview = state.overview
    const sections: UiNode[] = []
    if (overview) {
      const remote = overview.remote
      sections.push(
        ui.col(
          { key: "repo-info", w: "full", gap: 4, px: 10, py: 8, fill: "bg-weak", border: "border-weak", borderWidth: 1, radius: 6 },
          [
            ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
              ui.icon("folder", { size: 14, color: "text-weak" }),
              ui.text(overview.name || "仓库", { size: 13, weight: "semibold", color: "text-strong" }),
              ui.badge({ text: `默认分支 ${overview.defaultBranch ?? "未知"}`, variant: "subtle", mono: true }),
              ui.spacer({ grow: 1 }),
              ui.button({
                key: "repo-copy-path",
                text: "复制路径",
                icon: "copy",
                size: "small",
                variant: "ghost",
                help: "复制仓库根目录路径",
                onPress: view.Handler(() => {
                  System.CopyText(overview.root)
                  state.notice = { tone: "success", text: `已复制仓库路径：${overview.root}` }
                  bump(state)
                }),
              }),
              ...(remote
                ? [
                    ui.button({
                      key: "repo-open-github",
                      text: `${remote.owner}/${remote.repo}`,
                      icon: "square-arrow-top-right",
                      size: "small",
                      variant: "ghost",
                      help: `在浏览器打开 ${remote.web}`,
                      onPress: view.Handler(() => {
                        System.OpenExternal(remote.web)
                      }),
                    }) as UiNode,
                  ]
                : []),
            ]),
            ui.text(`路径：${overview.root}`, { size: 11, color: "text-weak", mono: true, wrap: true, selectable: true }),
            ui.text(
              `远程：${remote ? `${remote.name} → ${remote.web}` : "未配置 GitHub 远程"} · 当前分支：${overview.branch ?? "游离 HEAD"}${
                overview.upstream ? ` → ${overview.upstream}` : ""
              }`,
              { size: 11, color: "text-weak", wrap: true },
            ),
          ],
        ),
      )
    }
    sections.push(buildTagsSection(view, state))
    sections.push(buildRemotesSection(view, state))
    return ui.col({ key: "repo-scroll", w: "full", grow: 1, scrollY: true, px: 10, py: 8, gap: 8 }, sections)
  }

  function buildTagsSection(view: View, state: State): UiNode {
    const busy = !!state.action || state.refreshing
    const tags = state.tags ?? []
    const children: UiNode[] = [
      ui.row({ key: "tags-header", w: "full", gap: 6, align: "center", wrap: true }, [
        ui.icon("archive", { size: 13, color: "text-weak" }),
        ui.text("标签（Tags）", { size: 12, weight: "semibold", color: "text-strong" }),
        ...(state.tags ? [ui.badge({ key: "tags-count", text: String(tags.length), variant: "subtle", mono: true }) as UiNode] : []),
        ...(state.tagsLoading ? [ui.loader({ key: "tags-loader", size: 12 }) as UiNode] : []),
        ui.spacer({ grow: 1 }),
        ui.button({
          key: "tag-new",
          text: "新建标签",
          icon: "plus",
          size: "small",
          variant: "ghost",
          disabled: busy,
          onPress: view.Handler(() => {
            void createTagAction(state)
          }),
        }),
        ui.button({
          key: "tags-push-all",
          text: "推送全部",
          icon: "cloud-upload",
          size: "small",
          variant: "ghost",
          help: "推送所有本地标签到远端（git push <remote> --tags）",
          disabled: busy || tags.length === 0,
          onPress: view.Handler(() => {
            void pushTagAction(state, null)
          }),
        }),
        ui.iconButton({
          key: "tags-refresh",
          icon: "refresh",
          label: "刷新标签",
          help: "重新读取标签列表",
          size: "small",
          variant: "ghost",
          disabled: state.tagsLoading || busy,
          onPress: view.Handler(() => {
            void loadTags(state)
          }),
        }),
      ]),
    ]
    if (state.tagsError) {
      children.push(
        ui.box({ key: "tags-error", w: "full" }, [
          buildGithubErrorRow(view, `读取标签失败：${state.tagsError}`, () => {
            void loadTags(state)
          }),
        ]),
      )
    }
    if (!state.tags && state.tagsLoading) {
      children.push(ui.text("读取标签…", { key: "tags-loading", size: 11, color: "text-weak" }))
    } else if (state.tags && tags.length === 0) {
      children.push(ui.text("没有标签", { key: "tags-empty", size: 11, color: "text-weaker" }))
    }
    for (const tag of tags.slice(0, 30)) {
      children.push(
        ui.col({ key: `tag:${tag.name}`, w: "full", gap: 2, px: 8, py: 5, fill: "bg-weak", radius: 6 }, [
          ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
            ui.badge({ text: tag.name, variant: "accent", mono: true, help: `标签 ${tag.name} → ${tag.target}` }),
            ui.text(tag.target.slice(0, 7), { size: 10, mono: true, color: "text-weaker" }),
            ui.text(tag.subject || "(无说明)", { size: 11, color: "text-base", grow: 1, shrink: true, truncate: true, wrap: false }),
            ui.text(relativeIso(tag.date), { size: 10, color: "text-weaker" }),
            ui.button({
              key: `tag-push:${tag.name}`,
              text: "推送",
              icon: "cloud-upload",
              size: "small",
              variant: "ghost",
              disabled: busy,
              onPress: view.Handler(() => {
                void pushTagAction(state, tag)
              }),
            }),
            ui.button({
              key: `tag-delete:${tag.name}`,
              text: "删除",
              icon: "trash",
              size: "small",
              variant: "ghost",
              disabled: busy,
              onPress: view.Handler(() => {
                void deleteTagAction(state, tag)
              }),
            }),
          ]),
        ]),
      )
    }
    if (tags.length > 30) {
      children.push(ui.text(`… 其余 ${tags.length - 30} 个标签`, { key: "tags-more", size: 10, color: "text-weaker" }))
    }
    return ui.col(
      { key: "tags-section", w: "full", gap: 4, px: 10, py: 8, fill: "bg-base", border: "border-weak", borderWidth: 1, radius: 6 },
      children,
    )
  }

  function buildRemotesSection(view: View, state: State): UiNode {
    const busy = !!state.action || state.refreshing
    const remotes = state.remotes ?? []
    const children: UiNode[] = [
      ui.row({ key: "remotes-header", w: "full", gap: 6, align: "center", wrap: true }, [
        ui.icon("server", { size: 13, color: "text-weak" }),
        ui.text("远程仓库（Remotes）", { size: 12, weight: "semibold", color: "text-strong" }),
        ...(state.remotes ? [ui.badge({ key: "remotes-count", text: String(remotes.length), variant: "subtle", mono: true }) as UiNode] : []),
        ...(state.remotesLoading ? [ui.loader({ key: "remotes-loader", size: 12 }) as UiNode] : []),
        ui.spacer({ grow: 1 }),
        ui.button({
          key: "remote-add",
          text: "添加远程",
          icon: "plus",
          size: "small",
          variant: "ghost",
          disabled: busy,
          onPress: view.Handler(() => {
            void addRemoteAction(state)
          }),
        }),
        ui.iconButton({
          key: "remotes-refresh",
          icon: "refresh",
          label: "刷新远程仓库",
          help: "重新读取远程仓库配置",
          size: "small",
          variant: "ghost",
          disabled: state.remotesLoading || busy,
          onPress: view.Handler(() => {
            void loadRemotes(state)
          }),
        }),
      ]),
    ]
    if (state.remotesError) {
      children.push(
        ui.box({ key: "remotes-error", w: "full" }, [
          buildGithubErrorRow(view, `读取远程仓库失败：${state.remotesError}`, () => {
            void loadRemotes(state)
          }),
        ]),
      )
    }
    if (!state.remotes && state.remotesLoading) {
      children.push(ui.text("读取远程仓库…", { key: "remotes-loading", size: 11, color: "text-weak" }))
    } else if (state.remotes && remotes.length === 0) {
      children.push(ui.text("没有配置远程仓库", { key: "remotes-empty", size: 11, color: "text-weaker" }))
    }
    for (const remote of remotes) {
      children.push(
        ui.col({ key: `remote:${remote.name}`, w: "full", gap: 2, px: 8, py: 5, fill: "bg-weak", radius: 6 }, [
          ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
            ui.badge({ text: remote.name, variant: "accent", mono: true }),
            ui.text(remote.url, { size: 11, mono: true, color: "text-base", grow: 1, shrink: true, truncate: true, wrap: false, selectable: true }),
            ...(remote.web
              ? [
                  ui.button({
                    key: `remote-open:${remote.name}`,
                    text: "打开",
                    icon: "square-arrow-top-right",
                    size: "small",
                    variant: "ghost",
                    help: `在浏览器打开 ${remote.web}`,
                    onPress: view.Handler(() => {
                      if (remote.web) System.OpenExternal(remote.web)
                    }),
                  }) as UiNode,
                ]
              : []),
            ui.button({
              key: `remote-edit:${remote.name}`,
              text: "改地址",
              icon: "edit",
              size: "small",
              variant: "ghost",
              disabled: busy,
              onPress: view.Handler(() => {
                void editRemoteAction(state, remote)
              }),
            }),
            ui.button({
              key: `remote-remove:${remote.name}`,
              text: "移除",
              icon: "trash",
              size: "small",
              variant: "ghost",
              disabled: busy,
              onPress: view.Handler(() => {
                void removeRemoteAction(state, remote)
              }),
            }),
          ]),
          ...(remote.pushUrl
            ? [ui.text(`推送地址：${remote.pushUrl}`, { key: "remote-push", size: 10, mono: true, color: "text-weaker", wrap: true, selectable: true }) as UiNode]
            : []),
        ]),
      )
    }
    return ui.col(
      { key: "remotes-section", w: "full", gap: 4, px: 10, py: 8, fill: "bg-base", border: "border-weak", borderWidth: 1, radius: 6 },
      children,
    )
  }

  function buildBranches(view: View, state: State): UiNode {
    const branches = state.branches
    const busy = !!state.action || state.refreshing
    const toolbar = ui.row({ key: "branches-toolbar", w: "full", px: 10, pt: 8, pb: 6, gap: 8, align: "center" }, [
      ui.text(
        `共 ${branches.length} 个分支${state.branchPullsLoading ? " · 读取关联 PR…" : ""}`,
        { size: 11, color: "text-weaker", grow: 1, truncate: true },
      ),
      ui.button({
        key: "new-branch",
        text: "新建分支",
        icon: "branch-out",
        size: "small",
        variant: "ghost",
        disabled: busy || !state.overview,
        help: "从当前分支创建并立即切换（git switch -c）",
        onPress: view.Handler(() => {
          void createBranchAction(state)
        }),
      }),
    ])
    const branchPullError = state.branchPullsError
      ? ui.box({ key: "branch-pr-error", w: "full", px: 8, pb: 6 }, [
          buildGithubErrorRow(view, `读取分支关联 PR 失败：${state.branchPullsError}`, () => {
            void loadBranchPulls(state, true)
          }),
        ])
      : null
    if (branches.length === 0) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [
        toolbar,
        ...(branchPullError ? [branchPullError] : []),
        messageBox("branch-out", state.loading ? "读取分支信息…" : "没有分支信息"),
      ])
    }
    const locals = branches.filter((branch) => !branch.remote)
    const current = locals.filter((branch) => branch.current)
    const localOthers = locals.filter((branch) => !branch.current)
    const remotes = branches.filter((branch) => branch.remote)
    const rows: BranchListRow[] = []
    const section = (title: string, id: string, items: Branch[]) => {
      if (items.length === 0) return
      rows.push({ key: `section:${id}`, kind: "header", title, count: items.length })
      for (const branch of items) rows.push({ key: `${id}:${branch.name}`, kind: "branch", branch })
    }
    section("当前分支", "current", current)
    section("本地分支", "local", localOthers)
    section("远程分支", "remote", remotes)
    return ui.col({ w: "full", grow: 1, gap: 0 }, [
      toolbar,
      ...(branchPullError ? [branchPullError] : []),
      ui.virtualList({
        key: "branches-list",
        w: "full",
        grow: 1,
        count: rows.length,
        estimatedRowHeight: 52,
        version: `${state.version}:${state.branches.length}`,
        rowKey: (index) => rows[index]?.key ?? String(index),
        renderRow: (index) => {
          const row = rows[index]
          if (!row) return ui.box({})
          if (row.kind === "header") {
            return ui.row({ key: row.key, w: "full", px: 6, pt: 8, pb: 2, gap: 6, align: "center" }, [
              ui.text(row.title ?? "", { size: 11, weight: "semibold", color: "text-weak" }),
              ui.badge({ text: String(row.count ?? 0), variant: "subtle", mono: true }),
            ])
          }
          return buildBranchRow(state, row.branch!, row.key)
        },
      }),
      ui.box({ key: "worktree-wrap", w: "full", px: 8, pb: 8 }, [buildWorktreeSection(view, state)]),
    ])
  }

  function buildGithubErrorRow(view: View, message: string, retry: () => void): UiNode {
    return ui.row(
      { key: "gh-error", w: "full", px: 10, py: 6, gap: 8, align: "center", fill: "status-danger-bg", radius: 6 },
      [
        ui.icon("circle-exclamation", { size: 14, color: "status-danger" }),
        ui.text(message, { size: 11, color: "text-base", grow: 1, wrap: true }),
        ui.button({
          key: "gh-retry",
          text: "重试",
          size: "small",
          variant: "neutral",
          onPress: view.Handler(retry),
        }),
      ],
    )
  }

  function buildPullRequestRow(state: State, pr: Pulls["items"][number]): UiNode {
    return ui.row(
      {
        key: `pr:${pr.number}`,
        w: "full",
        px: 10,
        py: 6,
        gap: 8,
        align: "center",
        hover: "surface-hover",
        radius: 6,
        onPress: () => openGithubItem(state, "pr", pr.number),
      },
      [
        ui.icon("review", { size: 14, color: pr.state === "OPEN" ? "accent" : "text-weak" }),
        ui.col({ grow: 1, shrink: true, gap: 2 }, [
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.badge({ text: githubStateLabel(pr.state, pr.draft), variant: githubStateVariant(pr.state, pr.draft) }),
            ui.text(pr.title || "(无标题)", {
              size: 12,
              weight: "medium",
              color: "text-strong",
              grow: 1,
              shrink: true,
              truncate: true,
              wrap: false,
            }),
          ]),
          ui.text(`#${pr.number} · ${pr.author} · ${pr.head} → ${pr.base} · ${relativeIso(pr.updated)}`, {
            size: 11,
            color: "text-weak",
            truncate: true,
            wrap: false,
          }),
        ]),
        ...(pr.checks !== "none"
          ? [
              ui.badge({
                key: "checks",
                text: pr.checks === "success" ? "检查通过" : pr.checks === "failure" ? "检查失败" : "检查中",
                variant: pr.checks === "success" ? "success" : pr.checks === "failure" ? "danger" : "warning",
              }) as UiNode,
            ]
          : []),
      ],
    )
  }

  function buildIssueRow(state: State, issue: Issues["items"][number]): UiNode {
    const labels = issue.labels.slice(0, 3).map((label) =>
      ui.badge({ key: `label:${label.name}`, text: label.name, variant: "subtle", help: label.color ? `#${label.color}` : undefined }),
    )
    if (issue.labels.length > 3) labels.push(ui.badge({ key: "labels-more", text: `+${issue.labels.length - 3}`, variant: "subtle" }))
    return ui.row(
      {
        key: `issue:${issue.number}`,
        w: "full",
        px: 10,
        py: 6,
        gap: 8,
        align: "center",
        hover: "surface-hover",
        radius: 6,
        onPress: () => openGithubItem(state, "issue", issue.number),
      },
      [
        ui.icon("bubble-5", { size: 14, color: issue.state === "OPEN" ? "accent" : "text-weak" }),
        ui.col({ grow: 1, shrink: true, gap: 2 }, [
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.badge({ text: githubStateLabel(issue.state), variant: githubStateVariant(issue.state) }),
            ui.text(issue.title || "(无标题)", {
              size: 12,
              weight: "medium",
              color: "text-strong",
              grow: 1,
              shrink: true,
              truncate: true,
              wrap: false,
            }),
          ]),
          ui.row({ w: "full", gap: 5, align: "center", wrap: false }, [
            ui.text(`#${issue.number} · ${issue.author} · ${relativeIso(issue.updated)}`, {
              size: 11,
              color: "text-weak",
              truncate: true,
              shrink: true,
            }),
            ...labels,
          ]),
        ]),
      ],
    )
  }

  function draftCommentCard(
    view: View,
    state: State,
    detail: GithubDetail,
    draft: DraftReview,
    comment: DraftComment,
    busy: boolean,
  ): UiNode {
    return ui.col({ key: `draft-comment:${comment.id}`, w: "full", gap: 2, px: 8, py: 5, fill: "bg-base", radius: 4 }, [
      ui.row({ w: "full", gap: 5, align: "center", wrap: true }, [
        ui.badge({ text: `${comment.side === "LEFT" ? "旧行" : "新行"} ${comment.line}`, variant: "subtle", mono: true }),
        ui.text(`${comment.path}${comment.startLine ? `:${comment.startLine}-${comment.line}` : ""}`, {
          size: 10,
          mono: true,
          color: "text-weak",
          grow: 1,
          shrink: true,
          truncate: true,
          wrap: false,
        }),
        ...(comment.source === "agent" ? [ui.badge({ key: "agent", text: "Agent", variant: "subtle" }) as UiNode] : []),
        ...(comment.edited ? [ui.badge({ key: "edited", text: "已编辑", variant: "accent" }) as UiNode] : []),
        ui.button({
          key: `draft-comment-edit:${comment.id}`,
          text: "编辑",
          icon: "edit",
          size: "small",
          variant: "ghost",
          disabled: busy,
          onPress: view.Handler(() => {
            void editDraftCommentAction(state, detail, draft, comment)
          }),
        }),
        ui.button({
          key: `draft-comment-remove:${comment.id}`,
          text: "移除",
          icon: "close",
          size: "small",
          variant: "ghost",
          disabled: busy,
          onPress: view.Handler(() => {
            void removeDraftCommentAction(state, detail, draft, comment)
          }),
        }),
      ]),
      ui.text(comment.body, { size: 11, color: "text-base", wrap: true, selectable: true }),
    ])
  }

  function draftReviewCard(view: View, state: State, detail: GithubDetail, draft: DraftReview, busy: boolean): UiNode {
    const eventLabel = draft.event === "APPROVE" ? "通过" : draft.event === "REQUEST_CHANGES" ? "请求修改" : "评论"
    const variant = draft.event === "APPROVE" ? "success" : draft.event === "REQUEST_CHANGES" ? "warning" : "neutral"
    return ui.col(
      { key: `draft:${draft.sessionID}`, w: "full", gap: 4, px: 10, py: 8, fill: "bg-weak", border: "border-weak", borderWidth: 1, radius: 6 },
      [
        ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
          ui.badge({ text: `草稿 · ${eventLabel}`, variant }),
          ...(draft.source === "agent" ? [ui.badge({ key: "agent", text: "Agent 起草", variant: "subtle" }) as UiNode] : []),
          ...(draft.sessionID === state.sessionId ? [ui.badge({ key: "current", text: "本会话", variant: "accent" }) as UiNode] : []),
          ui.text(
            `head ${draft.sha.slice(0, 7)} · ${draft.comments.length} 条行内评论 · 更新 ${relativeTime(Math.floor(draft.updatedAt / 1000))}`,
            { size: 10, color: "text-weaker", grow: 1, shrink: true, truncate: true, wrap: false },
          ),
        ]),
        ...(draft.note ? [ui.text(`说明：${draft.note}`, { key: "draft-note", size: 10, color: "text-weak", wrap: true }) as UiNode] : []),
        ui.box({ key: "draft-summary", w: "full", px: 8, py: 6, fill: "bg-base", radius: 4 }, [
          ui.text(draft.summary?.trim() ? draft.summary : "(无摘要)", { size: 12, color: "text-base", wrap: true, selectable: true }),
        ]),
        ...draft.comments.map((comment) => draftCommentCard(view, state, detail, draft, comment, busy)),
        ui.row({ key: "draft-actions", w: "full", gap: 6, align: "center", wrap: true }, [
          ui.button({
            key: `draft-add:${draft.sessionID}`,
            text: "添加行内评论",
            icon: "plus",
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: view.Handler(() => {
              void addDraftCommentAction(state, detail)
            }),
          }),
          ui.button({
            key: `draft-summary-edit:${draft.sessionID}`,
            text: "编辑摘要",
            icon: "edit",
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: view.Handler(() => {
              void editDraftSummaryAction(state, detail, draft)
            }),
          }),
          ui.button({
            key: `draft-event-edit:${draft.sessionID}`,
            text: "改结论",
            icon: "checklist",
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: view.Handler(() => {
              void editDraftEventAction(state, detail, draft)
            }),
          }),
          ui.button({
            key: `draft-discard:${draft.sessionID}`,
            text: "丢弃",
            icon: "trash",
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: view.Handler(() => {
              void discardDraftAction(state, detail, draft)
            }),
          }),
          ui.button({
            key: `draft-submit:${draft.sessionID}`,
            text: `提交审查（${eventLabel}）`,
            icon: "check",
            size: "small",
            variant: "contrast",
            disabled: busy,
            loading: state.action === "reviewSubmit",
            onPress: view.Handler(() => {
              void submitDraftAction(state, detail, draft)
            }),
          }),
        ]),
      ],
    )
  }

  /** 可点击的 PR 文件 diff：每一行显示旧/新行号，点击即可在该位置添加草稿行内评论。 */
  function buildPrDiffLines(state: State, detail: GithubDetail, file: ChangedFile): UiNode {
    const display = file.patch ? parsePatchDisplay(file.patch) : null
    const rows: UiNode[] = []
    if (display) {
      display.lines.forEach((line, index) => {
        if (line.kind === "hunk") {
          rows.push(
            ui.text(line.text, {
              key: `prhunk:${file.path}:${index}`,
              size: 10,
              mono: true,
              color: "text-weaker",
              wrap: true,
              selectable: true,
            }),
          )
          return
        }
        if (line.kind === "meta" || !line.side || !line.line) {
          rows.push(
            ui.text(line.text, {
              key: `prmeta:${file.path}:${index}`,
              size: 10,
              mono: true,
              color: "text-weaker",
              wrap: true,
            }),
          )
          return
        }
        const side = line.side
        const lineNo = line.line
        const hits = draftCommentsAt(detail, file.path, side, lineNo)
        rows.push(
          ui.row(
            {
              key: `prline:${file.path}:${side}:${lineNo}:${index}`,
              w: "full",
              gap: 6,
              px: 4,
              py: 1,
              align: "center",
              radius: 3,
              hover: "surface-hover",
              help: `点击在${side === "LEFT" ? "旧行" : "新行"} ${lineNo} 添加草稿行内评论`,
              onPress: () => {
                void addDraftCommentOnLine(state, detail, file.path, lineNo, side)
              },
            },
            [
              ui.text(line.oldNo ? String(line.oldNo) : "", { size: 9, mono: true, color: "text-weaker", w: 28, shrink: false }),
              ui.text(line.newNo ? String(line.newNo) : "", { size: 9, mono: true, color: "text-weaker", w: 28, shrink: false }),
              ui.text(`${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "} ${line.text}`, {
                size: 10,
                mono: true,
                color: line.kind === "add" ? "status-success" : line.kind === "del" ? "status-danger" : "text-base",
                grow: 1,
                shrink: true,
                wrap: true,
              }),
              ...(hits.length > 0
                ? [
                    ui.badge({
                      key: "draft-hit",
                      text: `草稿 ${hits.length}`,
                      variant: "warning",
                      help: hits.map((comment) => comment.body).join("\n").slice(0, 200),
                    }) as UiNode,
                  ]
                : []),
            ],
          ),
        )
      })
      if (display.truncated) {
        rows.push(
          ui.text("… 仅显示前 600 行差异；可用上方「添加行内评论」输入其它有效行号", {
            key: "prdiff-more",
            size: 10,
            color: "text-weaker",
          }),
        )
      }
    }
    if (rows.length === 0) {
      return ui.box(
        {
          key: "prfile-patch-text",
          w: "full",
          px: 10,
          py: 8,
          fill: "bg-weak",
          border: "border-weak",
          borderWidth: 1,
          radius: 6,
        },
        [ui.text("(没有可显示的补丁)", { size: 10, mono: true, color: "text-base", wrap: true })],
      )
    }
    return ui.col(
      { key: "prfile-lines", w: "full", gap: 0, px: 8, py: 6, fill: "bg-weak", border: "border-weak", borderWidth: 1, radius: 6 },
      rows,
    )
  }

  function buildGithubDetail(view: View, state: State, detail: GithubDetail): UiNode {
    const item = detail.item
    const busy = !!state.action || state.refreshing
    const toolbar = ui.row(
      { key: "gh-detail-toolbar", w: "full", px: 10, pt: 8, pb: 6, gap: 6, align: "center" },
      [
        ui.button({
          key: "gh-back",
          text: "返回",
          icon: "arrow-left",
          size: "small",
          variant: "ghost",
          onPress: view.Handler(() => {
            state.detail = undefined
            bump(state)
          }),
        }),
        ui.text(`${detail.repo}#${detail.number}`, {
          size: 12,
          weight: "semibold",
          color: "text-strong",
          grow: 1,
          shrink: true,
          truncate: true,
          wrap: false,
        }),
        ui.iconButton({
          key: "gh-detail-open",
          icon: "square-arrow-top-right",
          label: "在浏览器打开",
          help: "在浏览器打开",
          size: "small",
          variant: "ghost",
          disabled: !item?.url,
          onPress: view.Handler(() => {
            if (item?.url) System.OpenExternal(item.url)
          }),
        }),
        ui.iconButton({
          key: "gh-detail-more",
          icon: "outline-dots",
          label: "编辑 Issue / PR",
          help: "编辑标题、正文、标签、指派人或里程碑",
          size: "small",
          variant: "ghost",
          disabled: busy || !item,
          onPress: view.Handler(() => {
            void editItemAction(state, detail)
          }),
        }),
        ui.iconButton({
          key: "gh-detail-refresh",
          icon: "refresh",
          label: "刷新详情",
          help: "重新读取详情",
          size: "small",
          variant: "ghost",
          disabled: detail.loading,
          onPress: view.Handler(() => {
            void loadGithubDetail(state, detail.kind, detail.repo, detail.number, true)
          }),
        }),
      ],
    )

    if (!item) {
      if (detail.error) {
        return ui.col({ w: "full", grow: 1, gap: 0 }, [
          toolbar,
          ui.box({ w: "full", px: 8, pt: 6 }, [
            buildGithubErrorRow(view, `读取详情失败：${detail.error}`, () => {
              void loadGithubDetail(state, detail.kind, detail.repo, detail.number, true)
            }),
          ]),
        ])
      }
      return ui.col({ w: "full", grow: 1, gap: 0 }, [
        toolbar,
        messageBox("clock", "读取详情中…"),
      ])
    }

    const sections: UiNode[] = []
    sections.push(
      ui.row({ key: "title", w: "full", gap: 6, align: "center", wrap: true }, [
        ui.badge({
          text: githubStateLabel(item.state, item.draft, item.reason),
          variant: githubStateVariant(item.state, item.draft),
          help: item.reason ? `关闭原因：${item.reason}` : undefined,
        }),
        item.kind === "pr" && item.draft ? ui.badge({ text: "草稿", variant: "neutral" }) : null,
        ui.text(item.title || "(无标题)", { size: 14, weight: "semibold", color: "text-strong", grow: 1, wrap: true }),
      ]),
    )
    sections.push(
      ui.text(
        `#${item.number} · ${item.author} · 创建 ${relativeIso(item.created)} · 更新 ${relativeIso(item.updated)}` +
          (item.milestone ? ` · 里程碑 ${item.milestone}` : ""),
        { key: "meta", size: 11, color: "text-weak", wrap: true },
      ),
    )
    if (item.labels.length > 0 || item.assignees.length > 0) {
      sections.push(
        ui.row({ key: "tags", w: "full", gap: 5, align: "center", wrap: true }, [
          ...item.labels.map((label) =>
            ui.badge({ key: `label:${label.name}`, text: label.name, variant: "subtle", help: label.color ? `#${label.color}` : undefined }),
          ),
          ...(item.assignees.length > 0
            ? [ui.text(`指派人：${item.assignees.join(", ")}`, { key: "assignees", size: 11, color: "text-weak" }) as UiNode]
            : []),
        ]),
      )
    }
    const canToggle = !item.can || (item.state === "OPEN" ? item.can.close : item.can.reopen)
    const itemActions: UiNode[] = []
    if (item.kind === "pr" && item.state === "OPEN") {
      itemActions.push(
        ui.button({
          key: "gh-toggle-draft",
          text: item.draft ? "转为就绪" : "转为草稿",
          icon: item.draft ? "eye" : "edit",
          size: "small",
          variant: "ghost",
          disabled: busy,
          loading: state.action === "setDraft",
          onPress: view.Handler(() => {
            void toggleDraftAction(state)
          }),
        }),
      )
      itemActions.push(
        ui.button({
          key: "gh-checkout-pr",
          text: "检出 PR",
          icon: "download",
          size: "small",
          variant: "ghost",
          help: "在本地检出并切换到该 PR 的分支",
          disabled: busy,
          loading: state.action === "checkoutPr",
          onPress: view.Handler(() => {
            void checkoutPrAction(state)
          }),
        }),
      )
    }
    if (item.state !== "MERGED") {
      itemActions.push(
        ui.button({
          key: "gh-toggle-state",
          text: item.state === "OPEN" ? (item.kind === "pr" ? "关闭 PR" : "关闭 Issue") : "重新打开",
          icon: item.state === "OPEN" ? "close" : "reset",
          size: "small",
          variant: item.state === "OPEN" ? "ghost" : "neutral",
          help: canToggle ? undefined : "当前 GitHub 账号无权执行此操作",
          disabled: busy || !canToggle,
          loading: state.action === "closeItem" || state.action === "reopenItem",
          onPress: view.Handler(() => {
            void closeOrReopenItem(state)
          }),
        }),
      )
    }
    if (itemActions.length > 0) {
      sections.push(ui.row({ key: "item-actions", w: "full", gap: 6, align: "center", wrap: true }, itemActions))
    }

    sections.push(
      ui.box(
        { key: "body", w: "full", px: 10, py: 8, fill: "bg-weak", border: "border-weak", borderWidth: 1, radius: 6 },
        [ui.text(item.body?.trim() ? item.body : "(没有描述)", { size: 12, color: "text-base", wrap: true, selectable: true })],
      ),
    )
    if (item.links && item.links.length > 0) {
      sections.push(
        ui.row({ key: "links", w: "full", gap: 5, align: "center", wrap: true }, [
          ui.text("关联：", { size: 11, color: "text-weak" }),
          ...item.links.map((link) => ui.badge({ key: `${link.repo}#${link.number}`, text: `${link.repo}#${link.number}`, variant: "subtle" })),
        ]),
      )
    }

    if (item.pr) {
      const pr = item.pr
      const checks = pr.checks.slice(0, 15).map((check, index) =>
        ui.row(
          {
            key: `check:${index}:${check.name}`,
            w: "full",
            gap: 6,
            align: "center",
            radius: 4,
            ...(check.url ? { hover: "surface-hover", onPress: () => System.OpenExternal(check.url!) } : {}),
          },
          [
            ui.badge({ text: checkLabel(check.state), variant: checkVariant(check.state) }),
            ui.text(check.name, { size: 11, color: "text-base", grow: 1, truncate: true, wrap: false }),
            ...(check.url ? [ui.icon("square-arrow-top-right", { size: 11, color: "text-weaker" }) as UiNode] : []),
          ],
        ),
      )
      const prChildren: UiNode[] = [
        ui.text(
          `${pr.head} → ${pr.base} · +${pr.additions} -${pr.deletions} · ${pr.files} 个文件` +
            (pr.sha ? ` · head ${pr.sha.slice(0, 7)}` : "") +
            (pr.review ? ` · 审查：${pr.review}` : "") +
            (pr.mergeable && pr.mergeable !== "UNKNOWN" ? ` · 可合并：${pr.mergeable}` : ""),
          { key: "pr-meta", size: 11, color: "text-weak", wrap: true },
        ),
        ...(pr.cross
          ? [
              ui.badge({
                key: "pr-cross",
                text: "来自 fork 的 PR",
                variant: "warning",
                help: "PR 的 head 分支位于 fork 仓库，不是本地同名分支",
              }) as UiNode,
            ]
          : []),
        ...(pr.requested.length > 0
          ? [ui.text(`请求审查：${pr.requested.join(", ")}`, { key: "pr-requested", size: 11, color: "text-weak", wrap: true }) as UiNode]
          : []),
        ...(checks.length > 0 ? [ui.divider({ key: "pr-divider", w: "full" }) as UiNode, ...checks] : []),
        ...(pr.checks.length > 15
          ? [ui.text(`… 其余 ${pr.checks.length - 15} 项检查`, { key: "pr-more-checks", size: 11, color: "text-weaker" }) as UiNode]
          : []),
      ]
      sections.push(
        ui.col(
          { key: "pr-box", w: "full", px: 10, py: 8, gap: 4, fill: "bg-weak", border: "border-weak", borderWidth: 1, radius: 6 },
          prChildren,
        ),
      )
    }
    if (item.kind === "pr" && item.state === "OPEN") {
      const mergeMethod = detail.mergeMethod ?? "merge"
      sections.push(
        ui.row({ key: "pr-merge", w: "full", gap: 6, align: "center", wrap: true }, [
          ui.text("合并方式", { size: 11, color: "text-weak" }),
          ui.segmented({
            key: "merge-method",
            items: [
              { id: "merge", label: "Merge" },
              { id: "squash", label: "Squash" },
              { id: "rebase", label: "Rebase" },
            ],
            value: mergeMethod,
            showLabels: true,
            onChange: view.Handler((event) => {
              const next = event.value as MergeMethod | undefined
              if (!next || next === mergeMethod) return
              detail.mergeMethod = next
              bump(state)
            }),
          }),
          ui.checkbox({
            key: "merge-delete-branch",
            text: "合并后删除分支",
            checked: !!detail.deleteBranch,
            onChange: view.Handler((event) => {
              detail.deleteBranch = event.checked === true
              bump(state)
            }),
          }),
          ui.button({
            key: "merge-pr",
            text: "合并 PR",
            icon: "check",
            size: "small",
            variant: "contrast",
            help: item.can?.merge === false ? "当前 GitHub 账号无权合并此 PR" : undefined,
            disabled: busy || item.can?.merge === false,
            loading: state.action === "mergePr",
            onPress: view.Handler(() => {
              void mergePullRequestAction(state)
            }),
          }),
        ]),
      )
    }
    if (item.kind === "pr") {
      const files = detail.files ?? []
      sections.push(
        ui.row({ key: "pr-files-title", w: "full", gap: 6, align: "center" }, [
          ui.text(`变更文件（${files.length || item.pr?.files || 0}）`, {
            size: 12,
            weight: "semibold",
            color: "text-weak",
          }),
          ...(detail.filesLoading ? [ui.loader({ key: "files-loader", size: 12 }) as UiNode] : []),
          ui.spacer({ grow: 1 }),
          ui.button({
            key: "pr-files-refresh",
            text: "刷新",
            icon: "refresh",
            size: "small",
            variant: "ghost",
            disabled: detail.filesLoading === true || busy,
            onPress: view.Handler(() => {
              void loadGithubDetail(state, "pr", detail.repo, detail.number, true)
            }),
          }),
        ]),
      )
      if (detail.filesError) {
        sections.push(
          ui.box({ key: "pr-files-error", w: "full" }, [
            buildGithubErrorRow(view, `读取 PR 文件失败：${detail.filesError}`, () => {
              void loadGithubDetail(state, "pr", detail.repo, detail.number, true)
            }),
          ]),
        )
      }
      for (const file of files) {
        const selected = detail.selectedFile === file.path
        const variant =
          file.status === "added"
            ? "success"
            : file.status === "removed"
              ? "danger"
              : file.status === "renamed"
                ? "accent"
                : "neutral"
        sections.push(
          ui.col({ key: `prfile:${file.path}`, w: "full", gap: 2 }, [
            ui.row(
              {
                key: `prfile-row:${file.path}`,
                w: "full",
                px: 8,
                py: 5,
                gap: 6,
                align: "center",
                radius: 6,
                fill: selected ? "surface-selected" : undefined,
                hover: "surface-hover",
                onPress: () => {
                  detail.selectedFile = selected ? undefined : file.path
                  bump(state)
                },
              },
              [
                ui.badge({ text: file.status, variant }),
                ui.text(file.previous ? `${file.previous} → ${file.path}` : file.path, {
                  size: 11,
                  mono: true,
                  grow: 1,
                  shrink: true,
                  truncate: true,
                  wrap: false,
                }),
                ui.text(`+${file.additions} -${file.deletions}`, {
                  size: 10,
                  mono: true,
                  color: "text-weaker",
                }),
              ],
            ),
            ...(selected
              ? [
                  ui.col({ key: `prfile-patch:${file.path}`, w: "full", ml: 16, gap: 4 }, [
                    buildPrDiffLines(state, detail, file),
                    ui.row({ key: "prfile-patch-actions", w: "full", gap: 6, align: "center", justify: "end" }, [
                      ui.text("点击任意 diff 行可直接添加草稿评论", {
                        key: "prfile-diff-hint",
                        size: 10,
                        color: "text-weaker",
                        grow: 1,
                        wrap: true,
                      }),
                      ui.button({
                        key: `prfile-comment:${file.path}`,
                        text: "添加行内评论",
                        icon: "comment",
                        size: "small",
                        variant: "ghost",
                        help: "在审查草稿中添加行内评论（提交草稿时一并发送到 GitHub）",
                        disabled: busy || !item.pr,
                        onPress: view.Handler(() => {
                          void addDraftCommentAction(state, detail, file.path)
                        }),
                      }),
                    ]),
                  ]) as UiNode,
                ]
              : []),
          ]),
        )
      }
      if (files.length === 0 && !detail.filesLoading && !detail.filesError) {
        sections.push(ui.text("没有变更文件", { key: "pr-files-empty", size: 11, color: "text-weaker" }))
      }
    }
    if (item.kind === "pr") {
      const reviews = detail.reviews
      sections.push(
        ui.row({ key: "pr-reviews-title", w: "full", gap: 6, align: "center", wrap: true }, [
          ui.text(
            `审查与讨论${reviews ? `（${reviews.reviews.length} 条审查 / ${reviews.threads.length} 个讨论）` : ""}`,
            { size: 12, weight: "semibold", color: "text-weak" },
          ),
          ...(reviews?.mine
            ? [
                ui.badge({
                  key: "reviews-mine",
                  text: "我的 PR",
                  variant: "subtle",
                  help: "这是你创建的 PR：GitHub 不允许通过或请求修改自己的 PR",
                }) as UiNode,
              ]
            : []),
          ...(detail.reviewsLoading ? [ui.loader({ key: "reviews-loader", size: 12 }) as UiNode] : []),
        ]),
      )
      if (detail.reviewsError) {
        sections.push(
          ui.box({ key: "pr-reviews-error", w: "full" }, [
            buildGithubErrorRow(view, `读取审查失败：${detail.reviewsError}`, () => {
              void loadGithubDetail(state, "pr", detail.repo, detail.number, true)
            }),
          ]),
        )
      }
      if (reviews) {
        for (let index = 0; index < reviews.reviews.length; index++) {
          const review = reviews.reviews[index]!
          const variant =
            review.state === "APPROVED" ? "success" : review.state === "CHANGES_REQUESTED" ? "danger" : "neutral"
          sections.push(
            ui.col({ key: `review:${review.id || index}`, w: "full", px: 10, py: 8, gap: 3, fill: "bg-weak", radius: 6 }, [
              ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
                ui.badge({ text: review.state || "COMMENTED", variant }),
                ui.text(
                  `${review.author} · ${review.submitted ? relativeIso(review.submitted) : "未提交"}`,
                  { size: 11, color: "text-weak", grow: 1, truncate: true, wrap: false },
                ),
              ]),
              ...(review.body
                ? [ui.text(review.body, { size: 12, color: "text-base", wrap: true, selectable: true }) as UiNode]
                : []),
            ]),
          )
        }
        for (const thread of reviews.threads) {
          const threadChildren: UiNode[] = [
            ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
              ui.badge({ text: thread.resolved ? "已解决" : "未解决", variant: thread.resolved ? "success" : "warning" }),
              ...(thread.outdated ? [ui.badge({ key: "outdated", text: "已过期", variant: "neutral" }) as UiNode] : []),
              ui.text(
                `${thread.path}${thread.line ? `:${thread.line}` : ""}${thread.side ? `（${thread.side === "LEFT" ? "旧行" : "新行"}）` : ""}`,
                {
                  size: 11,
                  mono: true,
                  grow: 1,
                  shrink: true,
                  truncate: true,
                  wrap: false,
                },
              ),
              ui.button({
                key: `thread-reply:${thread.id}`,
                text: "回复",
                icon: "comment",
                size: "small",
                variant: "ghost",
                disabled: busy,
                onPress: view.Handler(() => {
                  void replyThreadAction(state, thread.id)
                }),
              }),
              ui.button({
                key: `thread-resolve:${thread.id}`,
                text: thread.resolved ? "重新打开" : "标记已解决",
                icon: thread.resolved ? "reset" : "check",
                size: "small",
                variant: "ghost",
                disabled: busy,
                onPress: view.Handler(() => {
                  void toggleThreadResolved(state, thread.id, !thread.resolved)
                }),
              }),
            ]),
          ]
          for (const comment of thread.comments) {
            threadChildren.push(
              ui.col(
                { key: `thread-comment:${comment.id}`, w: "full", gap: 2, px: 6, py: 4, fill: "bg-base", radius: 4 },
                [
                  ui.text(`${comment.author} · ${relativeIso(comment.created)}`, {
                    size: 10,
                    color: "text-weaker",
                    truncate: true,
                    wrap: false,
                  }),
                  ui.text(comment.body, { size: 12, color: "text-base", wrap: true, selectable: true }),
                  ...(comment.hunk?.trim()
                    ? [
                        ui.box(
                          {
                            key: "hunk",
                            w: "full",
                            px: 6,
                            py: 4,
                            mt: 2,
                            fill: "bg-weak",
                            border: "border-weak",
                            borderWidth: 1,
                            radius: 4,
                          },
                          [
                            ui.text(clipDiff(comment.hunk), {
                              size: 10,
                              mono: true,
                              color: "text-weak",
                              wrap: true,
                              selectable: true,
                            }),
                          ],
                        ) as UiNode,
                      ]
                    : []),
                ],
              ),
            )
          }
          sections.push(
            ui.col(
              {
                key: `thread:${thread.id}`,
                w: "full",
                px: 10,
                py: 8,
                gap: 4,
                fill: "bg-weak",
                border: "border-weak",
                borderWidth: 1,
                radius: 6,
              },
              threadChildren,
            ),
          )
        }
      }
      const drafts = detail.drafts ?? []
      if (detail.draftsError || detail.draftsLoading || drafts.length > 0) {
        sections.push(
          ui.row({ key: "drafts-title", w: "full", gap: 6, align: "center", wrap: true }, [
            ui.text(`审查草稿（${drafts.length}）`, { size: 12, weight: "semibold", color: "text-weak" }),
            ...(detail.draftsLoading ? [ui.loader({ key: "drafts-loader", size: 12 }) as UiNode] : []),
            ui.spacer({ grow: 1 }),
            ui.button({
              key: "draft-add-global",
              text: "添加行内评论",
              icon: "plus",
              size: "small",
              variant: "ghost",
              help: "在草稿审查中添加行内评论（提交草稿时发送到 GitHub）",
              disabled: busy || !item.pr,
              onPress: view.Handler(() => {
                void addDraftCommentAction(state, detail)
              }),
            }),
          ]),
        )
        if (detail.draftsError) {
          sections.push(
            ui.box({ key: "drafts-error", w: "full" }, [
              buildGithubErrorRow(view, `读取审查草稿失败：${detail.draftsError}`, () => {
                void reloadDrafts(state, detail)
              }),
            ]),
          )
        }
        for (const draft of drafts) sections.push(draftReviewCard(view, state, detail, draft, busy))
      }
      const reviewEvent = detail.reviewEvent ?? "COMMENT"
      sections.push(
        ui.col(
          { key: "review-form", w: "full", gap: 6, px: 10, py: 8, fill: "bg-weak", border: "border-weak", borderWidth: 1, radius: 6 },
          [
            ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
              ui.text("提交审查", { size: 12, weight: "semibold", color: "text-weak" }),
              ui.segmented({
                key: "review-event",
                items: [
                  { id: "COMMENT", label: "评论" },
                  { id: "APPROVE", label: "通过" },
                  { id: "REQUEST_CHANGES", label: "请求修改" },
                ],
                value: reviewEvent,
                showLabels: true,
                onChange: view.Handler((event) => {
                  const next = event.value as ReviewEvent | undefined
                  if (!next || next === reviewEvent) return
                  detail.reviewEvent = next
                  bump(state)
                }),
              }),
            ]),
            ui.field({
              key: "review-body",
              editor: reviewEditor,
              w: "full",
              minH: 48,
              maxH: 120,
              multiline: true,
              placeholder: "审查意见（Approve 可留空）",
              disabled: busy,
            }),
            ui.row({ w: "full", gap: 6, align: "center", justify: "end" }, [
              ui.button({
                key: "review-submit",
                text: "提交审查",
                icon: "check",
                size: "small",
                variant: "contrast",
                disabled: busy,
                loading: state.action === "review",
                onPress: view.Handler(() => {
                  void submitReviewAction(state)
                }),
              }),
            ]),
          ],
        ),
      )
    }
    if (item.kind === "pr") {
      const runs = detail.ciRuns
      sections.push(
        ui.row({ key: "ci-title", w: "full", gap: 6, align: "center" }, [
          ui.text(`CI / 工作流运行${runs ? `（${runs.length}）` : ""}`, {
            size: 12,
            weight: "semibold",
            color: "text-weak",
          }),
          ...(detail.ciLoading ? [ui.loader({ key: "ci-loader", size: 12 }) as UiNode] : []),
          ui.spacer({ grow: 1 }),
          ui.button({
            key: "ci-refresh",
            text: runs ? "刷新" : "读取运行",
            icon: "refresh",
            size: "small",
            variant: "ghost",
            disabled: detail.ciLoading === true || busy,
            onPress: view.Handler(() => {
              void loadCiRuns(state, detail)
            }),
          }),
        ]),
      )
      if (detail.ciError) {
        sections.push(
          ui.box({ key: "ci-error", w: "full" }, [
            buildGithubErrorRow(view, `读取 CI 运行失败：${detail.ciError}`, () => {
              void loadCiRuns(state, detail)
            }),
          ]),
        )
      }
      if (runs && runs.length === 0) {
        sections.push(ui.text("没有工作流运行", { key: "ci-empty", size: 11, color: "text-weaker" }))
      }
      for (const run of (runs ?? []).slice(0, 8)) {
        const expanded = detail.activeRunId === run.id
        const details = detail.runDetails?.[run.id]
        const detailsLoading = detail.runDetailsLoading?.[run.id]
        const detailsError = detail.runDetailsError?.[run.id]
        const active = ["in_progress", "queued", "waiting", "requested"].includes(run.status)
        const runChildren: UiNode[] = [
          ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
            ui.badge({ text: ciRunLabel(run), variant: ciRunVariant(run) }),
            ui.text(`#${run.id} ${run.title || run.workflow || "workflow"}`, {
              size: 12,
              weight: "medium",
              grow: 1,
              shrink: true,
              truncate: true,
              wrap: false,
            }),
            ui.text(relativeIso(run.created), { size: 10, color: "text-weaker" }),
          ]),
          ui.text(
            `${run.workflow || "workflow"} · ${run.event || "event"} · ${run.branch || "branch"} · ${run.sha?.slice(0, 7) ?? ""}` +
              (run.attempt > 1 ? ` · 第 ${run.attempt} 次尝试` : ""),
            {
              size: 10,
              color: "text-weaker",
              mono: true,
              truncate: true,
              wrap: false,
            },
          ),
          ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
            ui.button({
              key: `ci-details:${run.id}`,
              text: expanded ? "收起详情" : "查看任务",
              icon: expanded ? "collapse" : "expand",
              size: "small",
              variant: "ghost",
              disabled: !!detailsLoading,
              onPress: view.Handler(() => {
                void toggleCiRunDetails(state, detail, run.id)
              }),
            }),
            ...(active
              ? [
                  ui.button({
                    key: `ci-cancel:${run.id}`,
                    text: "取消运行",
                    icon: "close",
                    size: "small",
                    variant: "ghost",
                    disabled: busy,
                    loading: state.action === "cancelRun",
                    onPress: view.Handler(() => {
                      void cancelRunAction(state, detail, run.id)
                    }),
                  }) as UiNode,
                ]
              : []),
            ui.button({
              key: `ci-rerun-failed:${run.id}`,
              text: "重跑失败",
              icon: "refresh",
              size: "small",
              variant: "ghost",
              disabled: busy,
              onPress: view.Handler(() => {
                void rerunAction(state, detail, run.id, true)
              }),
            }),
            ui.button({
              key: `ci-rerun-all:${run.id}`,
              text: "重跑全部",
              icon: "refresh",
              size: "small",
              variant: "ghost",
              disabled: busy,
              onPress: view.Handler(() => {
                void rerunAction(state, detail, run.id, false)
              }),
            }),
            ui.button({
              key: `ci-open:${run.id}`,
              text: "打开",
              icon: "square-arrow-top-right",
              size: "small",
              variant: "ghost",
              onPress: view.Handler(() => {
                if (run.url) System.OpenExternal(run.url)
              }),
            }),
          ]),
        ]
        if (expanded) {
          if (detailsLoading) {
            runChildren.push(
              ui.row({ key: "ci-run-loading", w: "full", gap: 6, align: "center" }, [
                ui.loader({ size: 12 }),
                ui.text("读取任务…", { size: 11, color: "text-weak" }),
              ]),
            )
          }
          if (detailsError) {
            runChildren.push(
              buildGithubErrorRow(view, `读取运行详情失败：${detailsError}`, () => {
                void toggleCiRunDetails(state, detail, run.id)
              }),
            )
          }
          for (const job of details?.jobs ?? []) {
            const log = detail.logs?.[job.id]
            const logLoading = detail.logLoading?.[job.id]
            const logError = detail.logError?.[job.id]
            const duration = jobDurationLabel(job)
            const jobChildren: UiNode[] = [
              ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
                ui.badge({ text: job.conclusion || job.status || "unknown", variant: ciJobVariant(job) }),
                ui.text(job.name, {
                  size: 11,
                  weight: "medium",
                  grow: 1,
                  shrink: true,
                  truncate: true,
                  wrap: false,
                }),
                ...(duration ? [ui.text(duration, { key: "job-duration", size: 10, color: "text-weaker", shrink: false }) as UiNode] : []),
                ui.button({
                  key: `job-log:${job.id}`,
                  text: "查看日志",
                  icon: "code",
                  size: "small",
                  variant: "ghost",
                  disabled: !!logLoading,
                  loading: !!logLoading,
                  onPress: view.Handler(() => {
                    void loadJobLog(state, detail, job.id)
                  }),
                }),
              ]),
            ]
            if (job.steps?.length) {
              jobChildren.push(
                ui.text(
                  job.steps
                    .map(
                      (step) =>
                        `${step.status === "completed" ? "✓" : step.status === "in_progress" ? "…" : "·"} ${step.number}. ${step.name}${step.conclusion ? ` (${step.conclusion})` : ""}`,
                    )
                    .join("\n"),
                  { size: 10, color: "text-weaker", mono: true, wrap: true, selectable: true },
                ),
              )
            }
            if (logError) {
              jobChildren.push(
                ui.text(`读取日志失败：${logError}`, { size: 11, color: "status-danger", wrap: true }),
              )
            }
            if (log !== undefined) {
              jobChildren.push(
                ui.box({ key: `job-log-text:${job.id}`, w: "full", px: 8, py: 6, fill: "bg-weak", radius: 4 }, [
                  ui.text(clipCiLog(log || "(空日志)"), {
                    size: 10,
                    mono: true,
                    color: "text-base",
                    wrap: true,
                    selectable: true,
                  }),
                ]),
              )
            }
            runChildren.push(
              ui.col(
                {
                  key: `ci-job:${job.id}`,
                  w: "full",
                  gap: 3,
                  px: 8,
                  py: 6,
                  fill: "bg-base",
                  radius: 4,
                  border: "border-weak",
                  borderWidth: 1,
                },
                jobChildren,
              ),
            )
          }
        }
        sections.push(
          ui.col(
            {
              key: `ci-run:${run.id}`,
              w: "full",
              gap: 4,
              px: 10,
              py: 8,
              fill: "bg-weak",
              border: "border-weak",
              borderWidth: 1,
              radius: 6,
            },
            runChildren,
          ),
        )
      }
    }
    sections.push(
      ui.row({ key: "comments-title", w: "full", gap: 6, align: "center" }, [
        ui.text(`评论（${item.comments.length}）`, { size: 12, weight: "semibold", color: "text-weak" }),
      ]),
    )
    const shownComments = item.comments.slice(0, 50)
    for (let index = 0; index < shownComments.length; index++) {
      const comment = shownComments[index]!
      sections.push(
        ui.col(
          { key: `comment:${index}`, w: "full", px: 10, py: 8, gap: 4, fill: "bg-weak", radius: 6 },
          [
            ui.text(`${comment.author} · ${relativeIso(comment.created)}`, { size: 11, color: "text-weak", truncate: true, wrap: false }),
            ui.text(comment.body || "(空评论)", { size: 12, color: "text-base", wrap: true, selectable: true }),
          ],
        ),
      )
    }
    if (item.comments.length > shownComments.length) {
      sections.push(
        ui.text(`… 其余 ${item.comments.length - shownComments.length} 条评论`, {
          key: "comments-more",
          size: 11,
          color: "text-weaker",
        }),
      )
    }
    sections.push(
      ui.col(
        { key: "comment-form", w: "full", gap: 6, px: 10, py: 8, fill: "bg-weak", border: "border-weak", borderWidth: 1, radius: 6 },
        [
          ui.text("发表评论", { key: "comment-form-title", size: 12, weight: "semibold", color: "text-weak" }),
          ui.field({
            key: "comment-body",
            editor: commentEditor,
            w: "full",
            minH: 48,
            maxH: 120,
            multiline: true,
            placeholder: "输入评论内容…",
            disabled: busy,
          }),
          ui.row({ w: "full", gap: 6, align: "center", justify: "end" }, [
            ui.button({
              key: "comment-submit",
              text: "发表评论",
              icon: "comment",
              size: "small",
              variant: "contrast",
              disabled: busy,
              loading: state.action === "comment",
              onPress: view.Handler(() => {
                void commentAction(state)
              }),
            }),
          ]),
        ],
      ),
    )

    return ui.col({ w: "full", grow: 1, gap: 0 }, [
      toolbar,
      ...(detail.error
        ? [
            ui.box({ key: "gh-detail-stale-error", w: "full", px: 8, pb: 6 }, [
              buildGithubErrorRow(view, `刷新详情失败：${detail.error}`, () => {
                void loadGithubDetail(state, detail.kind, detail.repo, detail.number, true)
              }) as UiNode,
            ]),
          ]
        : []),
      ui.col({ key: "gh-detail-scroll", w: "full", grow: 1, scrollY: true, px: 10, pb: 12, gap: 8 }, sections),
    ])
  }

  function inboxEntryRow(state: State, sectionName: string, entry: InboxEntry, index: number): UiNode {
    const busy = !!state.action || state.refreshing
    return ui.row(
      {
        key: `inbox:${sectionName}:${entry.repo}#${entry.number ?? "x"}:${index}`,
        w: "full",
        px: 10,
        py: 6,
        gap: 8,
        align: "center",
        hover: "surface-hover",
        radius: 6,
        onPress: () => {
          if (!busy) void openInboxEntry(state, entry)
        },
      },
      [
        ui.icon(entry.kind === "pr" ? "review" : entry.kind === "issue" ? "bubble-5" : "notifications", {
          size: 14,
          color: entry.unread ? "accent" : "text-weak",
        }),
        ui.col({ grow: 1, shrink: true, gap: 2 }, [
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ...(entry.unread ? [ui.badge({ key: "unread", text: "未读", variant: "accent" }) as UiNode] : []),
            ui.badge({ text: inboxReasonLabel(entry.reason), variant: "subtle" }),
            ui.text(entry.title || "(无标题)", {
              size: 12,
              weight: entry.unread ? "semibold" : "medium",
              color: "text-strong",
              grow: 1,
              shrink: true,
              truncate: true,
              wrap: false,
            }),
          ]),
          ui.text(`${entry.repo}${entry.number ? `#${entry.number}` : ""} · ${relativeIso(entry.updated)}`, {
            size: 11,
            color: "text-weak",
            truncate: true,
            wrap: false,
          }),
        ]),
      ],
    )
  }

  function buildInbox(view: View, state: State): UiNode {
    const busy = !!state.action || state.refreshing
    const inbox = state.inbox
    const unread = inbox
      ? [...inbox.notifications, ...inbox.reviews, ...inbox.assigned, ...inbox.authored].filter((item) => item.unread).length
      : 0
    const toolbar = ui.row(
      { key: "inbox-toolbar", w: "full", px: 10, pt: 8, pb: 6, gap: 6, align: "center", wrap: true },
      [
        ui.button({
          key: "inbox-back",
          text: "返回",
          icon: "arrow-left",
          size: "small",
          variant: "ghost",
          onPress: view.Handler(() => {
            state.inboxOpen = false
            bump(state)
          }),
        }),
        ui.icon("notifications", { size: 14, color: "text-weak" }),
        ui.text("GitHub 收件箱", { size: 12, weight: "semibold", color: "text-strong" }),
        ...(unread > 0 ? [ui.badge({ key: "inbox-unread", text: `未读 ${unread}`, variant: "accent" }) as UiNode] : []),
        ...(state.inboxLoading ? [ui.loader({ key: "inbox-loader", size: 12 }) as UiNode] : []),
        ui.spacer({ grow: 1 }),
        ui.button({
          key: "inbox-read-all",
          text: "全部标为已读",
          icon: "check",
          size: "small",
          variant: "ghost",
          disabled: busy || unread === 0,
          onPress: view.Handler(() => {
            void markAllInboxRead(state)
          }),
        }),
        ui.iconButton({
          key: "inbox-refresh",
          icon: "refresh",
          label: "刷新收件箱",
          help: "重新读取 GitHub 通知",
          size: "small",
          variant: "ghost",
          disabled: state.inboxLoading || busy,
          onPress: view.Handler(() => {
            void loadInbox(state, true)
          }),
        }),
      ],
    )
    if (!inbox && state.inboxLoading) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [toolbar, messageBox("clock", "读取 GitHub 通知…")])
    }
    if (!inbox && state.inboxError) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [
        toolbar,
        ui.box({ w: "full", px: 8, pt: 6 }, [
          buildGithubErrorRow(view, `读取 GitHub 通知失败：${state.inboxError}`, () => {
            void loadInbox(state, true)
          }),
        ]),
      ])
    }
    const sections: UiNode[] = []
    if (state.inboxError) {
      sections.push(
        ui.box({ key: "inbox-error", w: "full" }, [
          buildGithubErrorRow(view, `刷新收件箱失败：${state.inboxError}`, () => {
            void loadInbox(state, true)
          }),
        ]),
      )
    }
    const groups: { id: string; title: string; items: InboxEntry[] }[] = [
      { id: "notifications", title: "通知", items: inbox?.notifications ?? [] },
      { id: "reviews", title: "待我审查", items: inbox?.reviews ?? [] },
      { id: "assigned", title: "指派给我", items: inbox?.assigned ?? [] },
      { id: "authored", title: "我发起的 PR", items: inbox?.authored ?? [] },
    ]
    let total = 0
    for (const group of groups) {
      total += group.items.length
      if (group.items.length === 0) continue
      sections.push(
        ui.row({ key: `inbox-group:${group.id}`, w: "full", px: 6, pt: 8, pb: 2, gap: 6, align: "center" }, [
          ui.text(group.title, { size: 11, weight: "semibold", color: "text-weak" }),
          ui.badge({ text: String(group.items.length), variant: "subtle", mono: true }),
        ]),
      )
      group.items.slice(0, 30).forEach((entry, index) => sections.push(inboxEntryRow(state, group.id, entry, index)))
      if (group.items.length > 30) {
        sections.push(
          ui.text(`… 其余 ${group.items.length - 30} 条`, { key: `inbox-more:${group.id}`, size: 10, color: "text-weaker" }),
        )
      }
    }
    if (total === 0 && !state.inboxError) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [toolbar, messageBox("notifications", "收件箱是空的")])
    }
    return ui.col({ w: "full", grow: 1, gap: 0 }, [
      toolbar,
      ui.col({ key: "inbox-scroll", w: "full", grow: 1, scrollY: true, px: 8, pb: 10, gap: 4 }, sections),
    ])
  }

  function buildPrForm(view: View, state: State): UiNode {
    const busy = !!state.action || state.refreshing
    const branch = state.overview?.branch ?? "(游离 HEAD)"
    return ui.col({ key: "pr-form", w: "full", grow: 1, scrollY: true, px: 10, py: 8, gap: 8 }, [
      ui.text("新建 Pull Request", { size: 13, weight: "semibold", color: "text-strong" }),
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.text(`${branch} → ${state.prFormBase ?? ""}`, { size: 11, color: "text-weak", mono: true, grow: 1 }),
        ...(state.prDefaultsLoading ? [ui.loader({ key: "pr-defaults-loader", size: 12 }) as UiNode] : []),
        ui.button({
          key: "pr-base-change",
          text: "更改目标分支",
          icon: "branch",
          size: "small",
          variant: "ghost",
          disabled: busy || state.prDefaultsLoading === true,
          onPress: view.Handler(() => {
            void changePrBaseAction(state)
          }),
        }),
      ]),
      ui.field({
        key: "pr-title",
        editor: prTitleEditor,
        w: "full",
        placeholder: "标题（必填）",
        disabled: busy,
      }),
      ui.field({
        key: "pr-body",
        editor: prBodyEditor,
        w: "full",
        minH: 140,
        maxH: 320,
        multiline: true,
        placeholder: "描述内容（可选，已自动填入提交摘要/PR 模板）",
        disabled: busy,
      }),
      ui.checkbox({
        key: "pr-draft",
        text: "创建为草稿 PR",
        checked: !!state.prFormDraft,
        disabled: busy,
        onChange: view.Handler((event) => {
          state.prFormDraft = event.checked === true
          bump(state)
        }),
      }),
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.button({
          key: "pr-create-submit",
          text: "创建 PR",
          icon: "check",
          size: "small",
          variant: "contrast",
          disabled: busy,
          loading: state.action === "createPr",
          onPress: view.Handler(() => {
            void createPrAction(state)
          }),
        }),
        ui.button({
          key: "pr-create-cancel",
          text: "取消",
          icon: "close",
          size: "small",
          variant: "ghost",
          disabled: busy,
          onPress: view.Handler(() => {
            state.prFormOpen = false
            bump(state)
          }),
        }),
      ]),
    ])
  }

  function buildPulls(view: View, state: State): UiNode {
    if (state.detail && state.detail.kind === "pr") return buildGithubDetail(view, state, state.detail)
    if (state.pullSearch) return buildSearchView(view, state, "pulls")
    const data = state.pulls
    const toolbar = ui.row(
      { key: "pulls-toolbar", w: "full", px: 10, pt: 8, pb: 6, gap: 8, align: "center" },
      [
        ui.icon("review", { size: 14, color: "text-weak" }),
        ui.text("Pull Requests", { size: 12, weight: "semibold", color: "text-strong" }),
        ...((data?.items?.length ?? 0) > 0
          ? [ui.badge({ key: "pulls-count", text: String(data?.items.length), variant: "subtle", mono: true }) as UiNode]
          : []),
        ui.spacer({ grow: 1 }),
        ui.button({
          key: "pulls-new",
          text: "新建 PR",
          icon: "plus",
          size: "small",
          variant: "ghost",
          help: "从当前分支向目标分支创建 Pull Request（自动填入提交摘要/PR 模板）",
          disabled: !!state.action || state.refreshing || state.prDefaultsLoading === true,
          onPress: view.Handler(() => {
            void openPrForm(state)
          }),
        }),
        ui.button({
          key: "pulls-search",
          text: "搜索",
          icon: "magnifying-glass",
          size: "small",
          variant: "ghost",
          onPress: view.Handler(() => {
            void promptSearch(state, "pulls")
          }),
        }),
        ui.button({
          key: "pulls-refresh",
          text: "刷新",
          icon: "refresh",
          size: "small",
          variant: "ghost",
          loading: state.pullsLoading,
          disabled: state.pullsLoading,
          onPress: view.Handler(() => {
            void loadPulls(state, true)
          }),
        }),
      ],
    )
    if (state.prFormOpen) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [toolbar, buildPrForm(view, state)])
    }
    if (!data && state.pullsLoading) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [toolbar, messageBox("clock", "读取 Pull Requests…")])
    }
    if (!data && state.pullsError) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [
        toolbar,
        ui.box({ w: "full", px: 8, pt: 6 }, [
          buildGithubErrorRow(view, `读取 PR 失败：${state.pullsError}`, () => {
            void loadPulls(state, true)
          }),
        ]),
      ])
    }
    if (!data) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [
        toolbar,
        messageBox("review", "打开 PR 标签页以读取 Pull Requests"),
      ])
    }
    if (data.error) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [
        toolbar,
        ui.box({ w: "full", px: 8, pt: 6 }, [
          buildGithubErrorRow(
            view,
            `无法读取 Pull Requests：${data.error}。请确认已安装 gh 并登录（gh auth login），且仓库有 GitHub 远程。`,
            () => {
              void loadPulls(state, true)
            },
          ),
        ]),
      ])
    }
    if (data.items.length === 0) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [toolbar, messageBox("review", "没有 Pull Request")])
    }
    return ui.col({ w: "full", grow: 1, gap: 0 }, [
      toolbar,
      ui.col(
        { key: "pulls-list", w: "full", grow: 1, scrollY: true, px: 8, pb: 10, gap: 2 },
        data.items.map((pr) => buildPullRequestRow(state, pr)),
      ),
    ])
  }

  function buildIssues(view: View, state: State): UiNode {
    if (state.detail && state.detail.kind === "issue") return buildGithubDetail(view, state, state.detail)
    if (state.issueSearch) return buildSearchView(view, state, "issues")
    const data = state.issues
    const filterItems = ISSUES_FILTERS.map((item) => ({ id: item.id, label: item.label }))
    const toolbar = ui.row(
      { key: "issues-toolbar", w: "full", px: 10, pt: 8, pb: 6, gap: 8, align: "center" },
      [
        ui.icon("bubble-5", { size: 14, color: "text-weak" }),
        ui.text("Issues", { size: 12, weight: "semibold", color: "text-strong" }),
        ...((data?.items?.length ?? 0) > 0
          ? [ui.badge({ key: "issues-count", text: String(data?.items.length), variant: "subtle", mono: true }) as UiNode]
          : []),
        ui.spacer({ grow: 1 }),
        ui.button({
          key: "issues-new",
          text: "新建",
          icon: "plus",
          size: "small",
          variant: "ghost",
          disabled: state.action === "createIssue",
          onPress: view.Handler(() => {
            state.issueFormOpen = true
            bump(state)
          }),
        }),
        ui.button({
          key: "issues-search",
          text: "搜索",
          icon: "magnifying-glass",
          size: "small",
          variant: "ghost",
          onPress: view.Handler(() => {
            void promptSearch(state, "issues")
          }),
        }),
        ui.segmented({
          key: "issues-filter",
          items: filterItems,
          value: state.issuesFilter,
          showLabels: true,
          onChange: view.Handler((event) => {
            const next = event.value as IssuesFilter | undefined
            if (!next || next === state.issuesFilter) return
            state.issuesFilter = next
            state.issues = undefined
            state.issuesError = undefined
            bump(state)
            void loadIssues(state, false)
          }),
        }),
        ui.button({
          key: "issues-refresh",
          text: "刷新",
          icon: "refresh",
          size: "small",
          variant: "ghost",
          loading: state.issuesLoading,
          disabled: state.issuesLoading,
          onPress: view.Handler(() => {
            void loadIssues(state, true)
          }),
        }),
      ],
    )
    if (state.issueFormOpen) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [toolbar, buildIssueForm(view, state)])
    }
    if (!data && state.issuesLoading) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [toolbar, messageBox("clock", "读取 Issues…")])
    }
    if (!data && state.issuesError) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [
        toolbar,
        ui.box({ w: "full", px: 8, pt: 6 }, [
          buildGithubErrorRow(view, `读取 Issue 失败：${state.issuesError}`, () => {
            void loadIssues(state, true)
          }),
        ]),
      ])
    }
    if (!data) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [toolbar, messageBox("bubble-5", "打开 Issue 标签页以读取 Issues")])
    }
    if (data.error) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [
        toolbar,
        ui.box({ w: "full", px: 8, pt: 6 }, [
          buildGithubErrorRow(
            view,
            `无法读取 Issues：${data.error}。请确认已安装 gh 并登录（gh auth login），且仓库有 GitHub 远程。`,
            () => {
              void loadIssues(state, true)
            },
          ),
        ]),
      ])
    }
    if (data.items.length === 0) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [toolbar, messageBox("bubble-5", "没有 Issue")])
    }
    return ui.col({ w: "full", grow: 1, gap: 0 }, [
      toolbar,
      ui.col(
        { key: "issues-list", w: "full", grow: 1, scrollY: true, px: 8, pb: 10, gap: 2 },
        data.items.map((issue) => buildIssueRow(state, issue)),
      ),
    ])
  }

  function buildSearchRow(state: State, item: SearchItem): UiNode {
    const kindLabel = item.kind === "pr" ? "PR" : "Issue"
    const labels = item.labels.slice(0, 4).map((label) =>
      ui.badge({ key: `label:${label.name}`, text: label.name, variant: "subtle", help: label.color ? `#${label.color}` : undefined }),
    )
    const meta = [
      `#${item.number}`,
      item.author,
      `${item.comments} 评论`,
      relativeIso(item.updated),
      item.kind === "pr" && item.head && item.base ? `${item.head} → ${item.base}` : "",
    ]
      .filter(Boolean)
      .join(" · ")
    return ui.row(
      {
        key: `search:${item.kind}:${item.repo}#${item.number}`,
        w: "full",
        px: 10,
        py: 6,
        gap: 8,
        align: "center",
        hover: "surface-hover",
        radius: 6,
        onPress: () => openGithubItem(state, item.kind, item.number, item.repo),
      },
      [
        ui.icon(item.kind === "pr" ? "review" : "bubble-5", {
          size: 14,
          color: item.state === "OPEN" ? "accent" : "text-weak",
        }),
        ui.col({ grow: 1, shrink: true, gap: 2 }, [
          ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.badge({
              key: "search-state",
              text: githubStateLabel(item.state, item.draft, item.reason),
              variant: githubStateVariant(item.state, item.draft),
              help: item.reason ? `关闭原因：${item.reason}` : undefined,
            }),
            ui.badge({ text: kindLabel, variant: "subtle" }),
            ui.text(item.title || "(无标题)", {
              size: 12,
              weight: "medium",
              color: "text-strong",
              grow: 1,
              shrink: true,
              truncate: true,
              wrap: false,
            }),
          ]),
          ui.text(meta, { size: 11, color: "text-weak", truncate: true, wrap: false }),
          ...(labels.length > 0 ? [ui.row({ w: "full", gap: 4, align: "center", wrap: true }, labels) as UiNode] : []),
        ]),
        ...(item.kind === "pr" && item.checks !== "none"
          ? [
              ui.badge({
                key: "checks",
                text: item.checks === "success" ? "检查通过" : item.checks === "failure" ? "检查失败" : "检查中",
                variant: item.checks === "success" ? "success" : item.checks === "failure" ? "danger" : "warning",
              }) as UiNode,
            ]
          : []),
      ],
    )
  }

  function buildSearchView(view: View, state: State, scope: "pulls" | "issues"): UiNode {
    const search = searchFor(state, scope)
    if (!search) return ui.box({})
    const busy = !!state.action || state.refreshing
    const title = scope === "pulls" ? "搜索 Pull Requests" : "搜索 Issues"
    const toolbar = ui.row(
      { key: "gh-search-toolbar", w: "full", px: 10, pt: 8, pb: 6, gap: 8, align: "center" },
      [
        ui.icon("magnifying-glass", { size: 14, color: "text-weak" }),
        ui.text(title, { size: 12, weight: "semibold", color: "text-strong" }),
        ui.badge({ key: "search-total", text: `共 ${search.total} 条`, variant: "subtle", mono: true }),
        ui.spacer({ grow: 1 }),
        ui.text(search.query, { size: 11, color: "text-weak", shrink: true, truncate: true, wrap: false }),
        ui.button({
          key: "search-edit",
          text: "改条件",
          icon: "edit",
          size: "small",
          variant: "ghost",
          disabled: search.loading || busy,
          onPress: view.Handler(() => {
            void promptSearch(state, scope)
          }),
        }),
        ui.button({
          key: "search-clear",
          text: "清除",
          icon: "close",
          size: "small",
          variant: "ghost",
          disabled: search.loading,
          onPress: view.Handler(() => clearSearch(state, scope)),
        }),
        ui.iconButton({
          key: "search-refresh",
          icon: "refresh",
          label: "刷新搜索",
          size: "small",
          variant: "ghost",
          disabled: search.loading,
          onPress: view.Handler(() => {
            void runSearch(state, scope, search.query, null, false)
          }),
        }),
      ],
    )
    const children: UiNode[] = [toolbar]
    if (search.error) {
      children.push(
        ui.box({ key: "search-error", w: "full", px: 8, pt: 6 }, [
          buildGithubErrorRow(view, `搜索失败：${search.error}`, () => {
            void runSearch(state, scope, search.query, null, false)
          }),
        ]),
      )
    }
    if (search.loading && search.items.length === 0) {
      children.push(messageBox("clock", "搜索中…"))
    } else if (search.items.length === 0 && !search.error) {
      children.push(messageBox("magnifying-glass", "没有匹配结果"))
    } else if (search.items.length > 0) {
      const rows: UiNode[] = search.items.map((item) => buildSearchRow(state, item))
      if (search.cursor) {
        rows.push(
          ui.row({ key: "search-more-row", w: "full", px: 10, py: 8, align: "center" }, [
            ui.button({
              key: "search-more",
              text: search.loading ? "加载中…" : "加载更多",
              icon: "expand",
              size: "small",
              variant: "ghost",
              disabled: search.loading,
              onPress: view.Handler(() => {
                if (search.cursor) void runSearch(state, scope, search.query, search.cursor, true)
              }),
            }),
          ]),
        )
      } else {
        rows.push(
          ui.text(`已显示全部 ${search.items.length} 条`, {
            key: "search-end",
            size: 11,
            color: "text-weaker",
          }),
        )
      }
      children.push(
        ui.col({ key: "gh-search-list", w: "full", grow: 1, scrollY: true, px: 8, pb: 10, gap: 2 }, rows),
      )
    }
    return ui.col({ w: "full", grow: 1, gap: 0 }, children)
  }

  function buildIssueForm(view: View, state: State): UiNode {
    const busy = !!state.action || state.refreshing
    return ui.col({ key: "issue-form", w: "full", grow: 1, scrollY: true, px: 10, py: 8, gap: 8 }, [
      ui.text("新建 Issue", { size: 13, weight: "semibold", color: "text-strong" }),
      ui.field({
        key: "issue-title",
        editor: issueTitleEditor,
        w: "full",
        placeholder: "标题（必填）",
        disabled: busy,
        onSubmit: view.Handler(() => {
          void createIssueAction(state)
        }),
      }),
      ui.field({
        key: "issue-body",
        editor: issueBodyEditor,
        w: "full",
        minH: 120,
        maxH: 300,
        multiline: true,
        placeholder: "描述内容（可选）",
        disabled: busy,
      }),
      ui.row({ w: "full", gap: 6, align: "center" }, [
        ui.button({
          key: "issue-create-submit",
          text: "创建 Issue",
          icon: "check",
          size: "small",
          variant: "contrast",
          disabled: busy,
          loading: state.action === "createIssue",
          onPress: view.Handler(() => {
            void createIssueAction(state)
          }),
        }),
        ui.button({
          key: "issue-create-cancel",
          text: "取消",
          icon: "close",
          size: "small",
          variant: "ghost",
          disabled: busy,
          onPress: view.Handler(() => {
            state.issueFormOpen = false
            bump(state)
          }),
        }),
      ]),
    ])
  }

  function buildAgentActionCard(view: View, state: State, action: AgentAction): UiNode {
    const busy = !!state.action || state.refreshing
    const payload = agentPayloadSummary(action)
    const children: UiNode[] = [
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, [
        ui.badge({ text: agentKindLabel(action.kind), variant: "subtle" }),
        ui.badge({ text: agentStatusLabel(action.status), variant: agentStatusVariant(action.status) }),
        ...(action.edited ? [ui.badge({ key: "edited", text: "用户已编辑", variant: "accent" }) as UiNode] : []),
        ui.text(`${action.repo}#${action.number}${action.title ? ` · ${action.title}` : ""}`, {
          size: 12,
          weight: "medium",
          color: "text-strong",
          grow: 1,
          shrink: true,
          truncate: true,
          wrap: false,
        }),
        ui.text(relativeTime(Math.floor((action.createdAt || Date.now()) / 1000)), {
          size: 10,
          color: "text-weaker",
        }),
      ]),
    ]
    if (payload) {
      children.push(ui.text(payload, { size: 11, color: "text-base", wrap: true, selectable: true }))
    }
    if (action.note) {
      children.push(ui.text(`说明：${action.note}`, { size: 10, color: "text-weak", wrap: true }))
    }
    if (action.error) {
      children.push(ui.text(`错误：${action.error}`, { size: 11, color: "status-danger", wrap: true, selectable: true }))
    }
    if (action.status === "proposed") {
      const editable = action.kind === "comment" || action.kind === "close" || action.kind === "reopen" || action.kind === "label" || action.kind === "assign"
      children.push(
        ui.row({ w: "full", gap: 6, align: "center", justify: "end" }, [
          ...(editable
            ? [
                ui.button({
                  key: `agent-edit:${action.id}`,
                  text: "编辑",
                  icon: "edit",
                  size: "small",
                  variant: "ghost",
                  disabled: busy,
                  onPress: view.Handler(() => {
                    void editAgentAction(state, action)
                  }),
                }) as UiNode,
              ]
            : []),
          ui.button({
            key: `agent-skip:${action.id}`,
            text: "跳过",
            icon: "close",
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: view.Handler(() => {
              void decideAgentActions(state, [action.id], "skip")
            }),
          }),
          ui.button({
            key: `agent-approve:${action.id}`,
            text: "批准",
            icon: "check",
            size: "small",
            variant: "contrast",
            disabled: busy,
            onPress: view.Handler(() => {
              void decideAgentActions(state, [action.id], "approve")
            }),
          }),
        ]),
      )
    } else {
      const actions: UiNode[] = []
      if (action.status === "done") {
        actions.push(
          ui.button({
            key: `agent-undo:${action.id}`,
            text: "撤销",
            icon: "outline-undo",
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: view.Handler(() => {
              void agentUndoAction(state, action.id)
            }),
          }),
        )
      }
      if (action.status === "failed") {
        actions.push(
          ui.button({
            key: `agent-retry:${action.id}`,
            text: "重试",
            icon: "refresh",
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: view.Handler(() => {
              void agentRetryAction(state, action.id)
            }),
          }),
        )
      }
      if (action.status === "skipped") {
        actions.push(
          ui.button({
            key: `agent-reset:${action.id}`,
            text: "重新待审",
            icon: "reset",
            size: "small",
            variant: "ghost",
            disabled: busy,
            onPress: view.Handler(() => {
              void decideAgentActions(state, [action.id], "reset")
            }),
          }),
        )
      }
      if (actions.length > 0) {
        children.push(ui.row({ w: "full", gap: 6, align: "center", justify: "end" }, actions))
      }
    }
    return ui.col(
      {
        key: `agent:${action.id}`,
        w: "full",
        px: 10,
        py: 8,
        gap: 4,
        fill: "bg-weak",
        border: "border-weak",
        borderWidth: 1,
        radius: 6,
      },
      children,
    )
  }

  function buildAgent(view: View, state: State): UiNode {
    const busy = !!state.action || state.refreshing
    const queue = state.agentQueue
    const pending = (queue?.actions ?? [])
      .filter((action) => action.status === "proposed")
      .slice()
      .sort((a, b) => a.createdAt - b.createdAt)
    const recent = (queue?.actions ?? [])
      .filter((action) => action.status !== "proposed")
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const toolbar = ui.row(
      { key: "agent-toolbar", w: "full", px: 10, pt: 8, pb: 6, gap: 8, align: "center", wrap: true },
      [
        ui.icon("checklist", { size: 14, color: "text-weak" }),
        ui.text("Agent GitHub 操作", { size: 12, weight: "semibold", color: "text-strong" }),
        ...(pending.length > 0
          ? [ui.badge({ key: "agent-pending-count", text: `待审批 ${pending.length}`, variant: "warning" }) as UiNode]
          : []),
        ui.spacer({ grow: 1 }),
        ui.text("自动执行", { size: 11, color: "text-weak" }),
        ui.switch({
          key: "agent-auto",
          checked: !!queue?.auto,
          disabled: busy || state.agentLoading || !queue,
          onChange: view.Handler((event) => {
            const next = event.checked === true
            if (next === !!queue?.auto) return
            void toggleAgentAuto(state, next)
          }),
        }),
        ui.iconButton({
          key: "agent-refresh",
          icon: "refresh",
          label: "刷新 Agent 操作",
          help: "重新读取本会话的 Agent GitHub 操作",
          size: "small",
          variant: "ghost",
          disabled: state.agentLoading || busy,
          onPress: view.Handler(() => {
            void loadAgentQueue(state)
          }),
        }),
      ],
    )
    if (!queue && state.agentLoading) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [toolbar, messageBox("clock", "读取 Agent GitHub 操作…")])
    }
    if (!queue && state.agentError) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [
        toolbar,
        ui.box({ w: "full", px: 8, pt: 6 }, [
          buildGithubErrorRow(view, `读取 Agent 操作失败：${state.agentError}`, () => {
            void loadAgentQueue(state)
          }),
        ]),
      ])
    }
    if (!queue) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [toolbar, messageBox("checklist", "打开审批标签页以读取 Agent 操作")])
    }
    const sections: UiNode[] = []
    if (state.agentError) {
      sections.push(
        ui.box({ key: "agent-error", w: "full" }, [
          buildGithubErrorRow(view, `刷新失败：${state.agentError}`, () => {
            void loadAgentQueue(state)
          }),
        ]),
      )
    }
    if (pending.length > 0) {
      sections.push(
        ui.row({ key: "agent-pending-header", w: "full", gap: 6, align: "center", wrap: true }, [
          ui.text("待审批", { size: 11, weight: "semibold", color: "text-weak" }),
          ui.badge({ text: String(pending.length), variant: "subtle", mono: true }),
          ui.spacer({ grow: 1 }),
          ...(pending.length > 1
            ? [
                ui.button({
                  key: "agent-skip-all",
                  text: "全部跳过",
                  icon: "close",
                  size: "small",
                  variant: "ghost",
                  disabled: busy,
                  onPress: view.Handler(() => {
                    void decideAgentActions(
                      state,
                      pending.map((action) => action.id),
                      "skip",
                    )
                  }),
                }) as UiNode,
                ui.button({
                  key: "agent-approve-all",
                  text: "全部批准",
                  icon: "check",
                  size: "small",
                  variant: "contrast",
                  disabled: busy,
                  onPress: view.Handler(() => {
                    void decideAgentActions(
                      state,
                      pending.map((action) => action.id),
                      "approve",
                    )
                  }),
                }) as UiNode,
              ]
            : []),
        ]),
      )
      for (const action of pending) sections.push(buildAgentActionCard(view, state, action))
    } else {
      sections.push(
        ui.row({ key: "agent-pending-empty", w: "full", px: 10, py: 8, gap: 6, align: "center" }, [
          ui.icon("circle-check", { size: 14, color: "status-success" }),
          ui.text("没有待审批的 Agent GitHub 操作", { size: 12, color: "text-weak" }),
        ]),
      )
    }
    if (recent.length > 0) {
      sections.push(
        ui.row({ key: "agent-recent-header", w: "full", gap: 6, align: "center" }, [
          ui.text("最近操作", { size: 11, weight: "semibold", color: "text-weak" }),
          ui.badge({ text: String(recent.length), variant: "subtle", mono: true }),
        ]),
      )
      for (const action of recent.slice(0, 30)) sections.push(buildAgentActionCard(view, state, action))
    }
    if (queue.actions.length === 0) {
      sections.push(messageBox("checklist", "本会话还没有 Agent 提议或执行的 GitHub 操作"))
    }
    return ui.col({ w: "full", grow: 1, gap: 0 }, [
      toolbar,
      ui.col({ key: "agent-scroll", w: "full", grow: 1, scrollY: true, px: 10, pb: 12, gap: 6 }, sections),
    ])
  }

  function buildSidebar(view: View): UiNode {
    const routed = Sessions.Routed()
    if (!routed || !routed.directory) {
      return ui.box({ w: "full", px: 8, py: 2 }, [
        ui.row({ w: "full", px: 8, py: 6, gap: 8, align: "center" }, [
          ui.icon("github", { size: 15, color: "text-weaker" }),
          ui.col({ grow: 1, gap: 0 }, [
            ui.text("Git", { size: 12, weight: "semibold", color: "text-weak", truncate: true, wrap: false }),
            ui.text("打开会话后显示仓库信息", { size: 10, color: "text-weaker", truncate: true, wrap: false }),
          ]),
        ]),
      ])
    }
    const state = stateForSession(routed.id, routed.directory)
    ensureStarted(state)
    const overview = state.overview
    const branch = overview?.branch ?? undefined
    const fileCount = overview?.files?.length ?? 0
    let detail = "点击打开 Git 面板"
    let detailColor: Color = "text-weaker"
    if (state.error && !overview) {
      detail = "Git 读取失败"
      detailColor = "status-danger"
    } else if (overview === undefined) {
      detail = state.loading ? "读取 Git 信息…" : "点击打开 Git 面板"
    } else if (overview === null) {
      detail = "非 Git 仓库"
    } else {
      const bits = [fileCount > 0 ? `${fileCount} 项变更` : "工作区干净"]
      if (overview.ahead > 0) bits.push(`↑${overview.ahead}`)
      if (overview.behind > 0) bits.push(`↓${overview.behind}`)
      if (overview.stashes > 0) bits.push(`stash ${overview.stashes}`)
      detail = bits.join(" · ")
    }
    const children: UiNode[] = [
      ui.icon("github", { size: 15, color: overview ? "text-base" : "text-weaker" }),
      ui.col({ grow: 1, shrink: true, gap: 1 }, [
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.text("Git", { size: 12, weight: "semibold", color: "text-base" }),
          ...(branch
            ? [
                ui.text(branch, {
                  key: "branch",
                  size: 11,
                  mono: true,
                  color: "text-weak",
                  grow: 1,
                  shrink: true,
                  truncate: true,
                  wrap: false,
                }) as UiNode,
              ]
            : []),
        ]),
        ui.text(detail, { key: "detail", size: 10, color: detailColor, truncate: true, wrap: false }),
      ]),
    ]
    if (overview && fileCount > 0) {
      children.push(ui.badge({ key: "files", text: String(fileCount), variant: "accent", mono: true }))
    }
    return ui.box({ w: "full", px: 8, py: 2 }, [
      ui.row(
        {
          w: "full",
          px: 8,
          py: 6,
          gap: 8,
          align: "center",
          radius: 6,
          hover: "surface-hover",
          onPress: view.Handler(() => {
            Layout.OpenPanel("main", { sessionId: routed.id })
          }),
        },
        children,
      ),
    ])
  }

  function buildHeaderChip(view: View, props: SessionHeaderSlotProps): UiNode | null {
    const sessionId = props.sessionId
    const directory = props.directory
    if (!sessionId || !directory) return null
    const state = stateForSession(sessionId, directory)
    ensureStarted(state)
    const overview = state.overview
    const branch = overview?.branch ?? undefined
    const fileCount = overview?.files?.length ?? 0
    const clipped = branch && branch.length > 18 ? `${branch.slice(0, 17)}…` : branch
    const label =
      overview === undefined
        ? state.loading
          ? "Git…"
          : "Git"
        : overview === null
          ? "非 Git 仓库"
          : `${clipped ?? "游离 HEAD"}${fileCount > 0 ? ` · ${fileCount} 项变更` : ""}`
    const help =
      overview && overview.files
        ? `${overview.name} · ${overview.branch ?? "游离 HEAD"} · ${fileCount > 0 ? `${fileCount} 项变更` : "工作区干净"}`
        : "打开 Git 面板"
    return ui.button({
      key: "git",
      text: label,
      icon: "branch",
      size: "small",
      variant: "ghost",
      help,
      onPress: view.Handler(() => {
        Layout.OpenPanel("main", { sessionId })
      }),
    })
  }

  function buildPanel(view: View, state: State, props: PanelProps): UiNode {
    const overviewLoaded = state.overview !== undefined
    const children: UiNode[] = [buildHeader(view, state)]
    if (state.overview?.operation) {
      children.push(
        ui.box({ key: "operation-wrap", w: "full", px: 8, pt: 6 }, [
          buildOperationBar(view, state, state.overview.operation),
        ]),
      )
    }
    if (overviewLoaded) children.push(buildTabs(view, state))
    if (state.error && (overviewLoaded || !state.loading)) {
      children.push(ui.box({ w: "full", px: 8, pt: 6 }, [buildErrorRow(view, state, state.error)]))
    }
    if (state.notice) {
      children.push(ui.box({ w: "full", px: 8, pt: 6 }, [buildNoticeRow(view, state, state.notice)]))
    }

    let content: UiNode
    if (!overviewLoaded) {
      content = state.loading
        ? messageBox("clock", "正在读取 Git 信息…")
        : messageBox("github", "打开 Git 面板以读取仓库信息")
    } else if (state.overview === null) {
      content = messageBox("folder", `当前目录不在 Git 仓库中：\n${props.directory}`)
    } else if (state.inboxOpen && githubEnabled()) {
      content = buildInbox(view, state)
    } else if (state.tab === "changes") {
      content = buildChanges(view, state)
    } else if (state.tab === "history") {
      content = buildHistory(view, state)
    } else if (state.tab === "branches") {
      content = buildBranches(view, state)
    } else if (state.tab === "repo") {
      content = buildRepoTab(view, state)
    } else if (state.tab === "pulls" && githubEnabled()) {
      content = buildPulls(view, state)
    } else if (state.tab === "issues" && githubEnabled()) {
      content = buildIssues(view, state)
    } else if (state.tab === "agent" && githubEnabled()) {
      content = buildAgent(view, state)
    } else {
      content = buildChanges(view, state)
    }
    children.push(ui.box({ key: "content", w: "full", grow: 1, fill: "bg-base" }, [content]))
    return ui.col({ w: "full", h: "full", fill: "bg-base", gap: 0 }, children)
  }

  ctx.AddCommand({
    id: "git.open",
    title: "Git：打开 Git 面板",
    run: () => {
      Layout.TogglePanel("main")
    },
  })

  ctx.AddSetting({
    id: "github-tabs",
    title: "显示 GitHub PR / Issue / 审批 标签",
    description: "在 Git 面板中显示 Pull Requests、Issues 与 Agent 待审批操作（需要本机 gh 已登录）",
    keywords: "github pull request issue pr 标签",
    render: (view) =>
      ui.switch({
        key: "github-tabs-setting",
        checked: githubEnabled(),
        onChange: view.Handler((event) => {
          const next = typeof event.checked === "boolean" ? event.checked : !githubEnabled()
          setGithubEnabled(next)
        }),
      }),
  })

  ctx.AddPanel({
    id: "main",
    title: "Git",
    description: "查看提交历史、分支与工作区变更（V2 精简版）",
    icon: "github",
    wide: true,
    mobile: { title: "Git", order: 46, kind: "menu", icon: "github" },
    onFocus: (props) => {
      const state = stateFor(props)
      if (!state.started) {
        ensureStarted(state)
        return
      }
      if (!state.refreshing && !state.polling && !state.action && Date.now() - state.loadedAt > REFRESH_AFTER_MS) {
        void refresh(state)
      }
    },
    render: (view, props) => {
      const state = stateFor(props)
      ensureStarted(state)
      return view.Memo("git-panel", `${state.version}`, () => buildPanel(view, state, props))
    },
  })

  // 左侧会话栏的紧凑 Git 入口：显示当前分支与工作区摘要，点击打开右侧完整 Git 面板。
  ctx.AddSlot({
    id: "git-sidebar",
    at: "sidebar.section",
    order: 80,
    render: (view) => view.Memo("git-sidebar", `${chromeVersion}`, () => buildSidebar(view)),
  })

  // 会话头部（左侧主区域标题栏右侧动作区）的紧凑 Git 入口：左侧导航栏收起时也能看到。
  ctx.AddSlot({
    id: "git-header",
    at: "session.header",
    order: 30,
    render: (view, props) =>
      view.Memo(
        "git-header",
        `${chromeVersion}:${props.sessionId ?? ""}:${props.directory ?? ""}`,
        () => buildHeaderChip(view, props),
      ),
  })

  // 面板可见时每 5 秒轻量检查一次 overview；只有状态真的变化才全量刷新，减少常驻 git 调用。
  const pollTimer = setInterval(() => {
    for (const state of states.values()) {
      if (!state.started || state.polling || state.refreshing || state.action) continue
      const where = Layout.PanelState("main", state.sessionId)
      if (where !== "visible" && where !== "selected") continue
      void pollState(state)
    }
  }, 5000)

  ctx.Disposing.Connect(() => {
    clearInterval(pollTimer)
    for (const state of states.values()) {
      state.diffDoc?.Close()
      state.diffDoc = undefined
    }
  })
})
