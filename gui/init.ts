import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { layout, type GraphRow } from "./graph"
import type { Branch, Commit, CommitDetails, FileChange, Overview, Ref } from "./types"

// Minimal V2 (Psychoscript) GUI for the existing github-panel server part.
// Read-only by design: history, branches and working-tree changes come from the server's `github-panel` RPC.

const COMMIT_LIMIT = 80
const DIFF_PREVIEW_LINES = 400
const REFRESH_AFTER_MS = 10_000

type Tab = "changes" | "history" | "branches"
type Scope = "current" | "local" | "all"
type Section = "conflict" | "staged" | "unstaged"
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
  { id: "branches", label: "分支", icon: "branch" },
]

const SCOPES: { id: Scope; label: string }[] = [
  { id: "current", label: "当前分支" },
  { id: "local", label: "本地" },
  { id: "all", label: "全部" },
]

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

function remoteLocalName(name: string): string {
  const slash = name.indexOf("/")
  return slash === -1 ? name : name.slice(slash + 1)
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
  const redraw = ctx.CreateSignal()
  const commitEditor = ctx.CreateEditor("")
  const states = new Map<string, State>()
  let chromeVersion = 0

  // 输入提交说明时宿主不会自动重绘面板：监听编辑器变化，刷新面板以同步文字、占位符与按钮状态。
  commitEditor.Changed.Connect(() => {
    for (const state of states.values()) state.version++
    redraw.Fire()
  })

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
    if (choice === "stash") {
      await runOperation(state, "stash", "暂存改动", (cwd) => call<unknown>(state, "stash", { cwd }), "已暂存当前改动")
    } else if (choice === "stash-pop") {
      await runOperation(state, "stashPop", "恢复 stash", (cwd) => call<unknown>(state, "stashPop", { cwd }), "已恢复最近 stash")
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
    task.spawn(() => refresh(state, true))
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
    return ui.col({ w: "full", px: 12, py: 8, gap: 6, fill: "surface-1" }, [
      ui.row({ w: "full", gap: 8, align: "center" }, [
        ui.icon("github", { size: 16, color: "text-weak" }),
        ui.col({ grow: 1, gap: 0, shrink: true }, [
          ui.text(title, { size: 13, weight: "semibold", color: "text-strong", truncate: true, wrap: false }),
          ui.text(subtitle, { size: 11, color: "text-weak", mono: true, truncate: true, wrap: false }),
        ]),
        ui.row({ gap: 4, align: "center", shrink: false }, [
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
    const items: UiTabItem[] = TABS.map((tab) => ({
      id: tab.id,
      label: tab.label,
      icon: tab.icon,
      badge: tab.id === "changes" && fileCount > 0 ? String(fileCount) : undefined,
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
          if (!next || next === state.tab) return
          state.tab = next
          bump(state)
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

    if (entries.length === 0) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [
        commitBox,
        messageBox(
          "circle-check",
          overview.head ? "工作区干净，没有待处理的变更；可在上方填写新说明并修改上次提交" : "工作区干净，没有待处理的变更",
        ),
      ])
    }

    return ui.col({ w: "full", grow: 1, gap: 0 }, [
      commitBox,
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
    return ui.box(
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
        ]),
        ...(branch.worktree
          ? [ui.text("其它工作区", { size: 10, color: "text-weaker" }) as UiNode]
          : []),
        ...actions,
      ],
    )
  }

  function buildBranches(view: View, state: State): UiNode {
    const branches = state.branches
    const busy = !!state.action || state.refreshing
    const toolbar = ui.row({ key: "branches-toolbar", w: "full", px: 10, pt: 8, pb: 6, gap: 8, align: "center" }, [
      ui.text(`共 ${branches.length} 个分支`, { size: 11, color: "text-weaker", grow: 1, truncate: true }),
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
    if (branches.length === 0) {
      return ui.col({ w: "full", grow: 1, gap: 0 }, [
        toolbar,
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
    } else if (state.tab === "changes") {
      content = buildChanges(view, state)
    } else if (state.tab === "history") {
      content = buildHistory(view, state)
    } else {
      content = buildBranches(view, state)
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
