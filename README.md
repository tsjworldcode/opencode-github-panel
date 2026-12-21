# opencode-github-panel

A Git and GitHub side panel for OpenCode Desktop, in the spirit of GitLens.

**Public OpenCode Desktop V2 fork** — current version **0.8.3** (`package.json` / `gui/plugin.toml`), maintained by
[tsjworldcode](https://github.com/tsjworldcode). Based on the original
[neriousy/opencode-github-panel](https://github.com/neriousy/opencode-github-panel) (MIT). Releases and the full
changelog of this fork live at [tsjworldcode/opencode-github-panel](https://github.com/tsjworldcode/opencode-github-panel).

## Quick start — OpenCode Desktop V2

OpenCode Desktop V2 (2.6.x) no longer loads the legacy Electron `.cjs` GUI bundle. This fork keeps the original server part and ships a Psychoscript GUI in `gui/` (`gui/plugin.toml`, entry `gui/init.ts`); `./gui-experimental` in `package.json` points at that manifest.

**Requirements**

- OpenCode Desktop V2.
- `git`.
- For GitHub features only: GitHub CLI (`gh`) installed, **on `PATH`**, and signed in (`gh auth login`). The pure Git panel (Changes / History / Branches / Repo) works without `gh`; if `gh` is missing or not on `PATH`, GitHub tabs show a readable error instead of breaking the panel.

### Option A — npm package (recommended, one command)

The fork is published on the public npm registry as an **independent scoped package**
([npm page](https://www.npmjs.com/package/@tsjworldcode/opencode-github-panel)), separate from the legacy upstream
`opencode-github-panel@0.2.3`:

```sh
opencode plugin add @tsjworldcode/opencode-github-panel
```

Or put the package spec directly in `~/.config/opencode/opencode.json` (or `opencode.jsonc` if that is your config
file; Windows: `%USERPROFILE%\.config\opencode\opencode.json`):

```jsonc
{
  "plugins": ["@tsjworldcode/opencode-github-panel"]
}
```

- This installs from the npm registry, so it is **not** affected by the CLI 2.6.6 Git-dependency bug described in
  Option C (verified on CLI 2.6.6 in isolated profiles with `@tsjworldcode/opencode-github-panel@0.8.0` and `0.8.2`:
  `opencode plugin add` exits 0 and `opencode plugin list` reports
  `github-panel 0.8.2 @tsjworldcode/opencode-github-panel`).
- **Remove old entries** (`"opencode-github-panel"` legacy npm 0.2.3, or a previous local clone path) so only the
  scoped V2 fork loads. `opencode plugin add` **appends** to `plugins` instead of replacing existing entries, so when
  switching from a local clone run `opencode plugin remove <old-path>` afterwards (or edit `opencode.json` by hand).
- Verify with `opencode plugin list` (should list a single `github-panel <version> @tsjworldcode/opencode-github-panel`).
  OpenCode Desktop hot-reloads plugin config when `opencode.json` changes: approve the **Enable plugin "GitHub Panel
  (V2 Lite)"** prompt (`capabilities = ["server-write"]`, store `prefs`), then open the **Git** panel in the right
  sidebar (or the Git & GitHub sidebar entry). No full restart is required when hot reload succeeds; reload the window
  or restart Desktop if the prompt does not appear.
- Upgrade later with `opencode plugin add @tsjworldcode/opencode-github-panel` (or `opencode plugin update`), then
  approve the prompt if the version bump triggers it.

#### Switching from a local clone to the npm package

Already have a local clone path (for example `E:/project/opencode-github-panel`) in `plugins`? Replace it with the
following commands:

```powershell
opencode plugin add @tsjworldcode/opencode-github-panel
opencode plugin remove "E:/project/opencode-github-panel"   # use the exact old entry from opencode.json
opencode plugin list                                        # expect one: github-panel <version> @tsjworldcode/opencode-github-panel
```

On macOS/Linux use the same commands with your local path (for example
`~/.config/opencode/local-plugins/opencode-github-panel`). OpenCode Desktop applies the change live: approve the plugin
prompt once, then click the **Git** tab in the right panel. Verified on Windows + OpenCode Desktop 2.6.6 by switching a
running profile from a local path to `@tsjworldcode/opencode-github-panel@0.8.2`: config hot reload, the enable prompt,
and the Git panel loading the current repository all worked without restarting the app.

### Option B — local install from a release tag (offline / fallback)

Use this if you prefer not to use npm (offline/internal network) or want to pin a single release directory. Clone the
tag into a folder that OpenCode does **not** auto-scan:

```powershell
# 1. Clone a release tag. Do NOT use ~/.config/opencode/plugins/ (auto-loaded folders can register twice).
$dir = "$env:USERPROFILE\.config\opencode\local-plugins\opencode-github-panel"
New-Item -ItemType Directory -Force -Path (Split-Path $dir) | Out-Null
git clone --branch v0.8.3 --depth 1 https://github.com/tsjworldcode/opencode-github-panel.git $dir
```

macOS / Linux equivalent:

```sh
git clone --branch v0.8.3 --depth 1 https://github.com/tsjworldcode/opencode-github-panel.git \
  ~/.config/opencode/local-plugins/opencode-github-panel
```

```jsonc
// 2. Edit ~/.config/opencode/opencode.json (or opencode.jsonc).
//    Windows: %USERPROFILE%\.config\opencode\opencode.json
{
  "plugins": [
    "C:/Users/<you>/.config/opencode/local-plugins/opencode-github-panel"
  ]
}
```

- Remove any old `"opencode-github-panel"` (npm legacy 0.2.3) or previous local path from `plugins`.
- Absolute paths in JSON may use forward slashes on Windows.
- Verify with `opencode plugin list` (should show `github-panel local <path>`), then reload Desktop and approve the
  plugin prompt (`server-write` + `prefs`).
- Upgrade later: `cd` into the folder and run `git fetch --tags && git checkout vX.Y.Z`.

### Option C — `opencode plugin add github:...` (known CLI 2.6.6 issue)

```sh
opencode plugin add github:tsjworldcode/opencode-github-panel
```

On OpenCode CLI 2.6.6 the Git-spec install path currently fails at git dependency preparation (`git dep preparation
failed` / `Unrecognized flag: --force in command opencode`). Use **Option A** (npm package) or **Option B** (local
clone) instead.

### 中文快速安装

1. **推荐：一键 npm 安装**（不依赖 GitHub 依赖准备，绕开 CLI 2.6.6 的 git 插件 bug）：

   ```powershell
   opencode plugin add @tsjworldcode/opencode-github-panel
   ```

   或在 `%USERPROFILE%\.config\opencode\opencode.json`（若使用 `.jsonc` 则编辑该文件）的 `plugins` 中直接写：

   ```json
   "plugins": ["@tsjworldcode/opencode-github-panel"]
   ```

   - `opencode plugin add` 会向 `plugins` **追加** npm 包，不会自动替换旧条目；请从 `plugins` 中移除旧的 `"opencode-github-panel"`（npm 上的 0.2.3 旧版）或旧的本地路径（可用 `opencode plugin remove <旧路径>`），避免重复加载。
   - `opencode plugin list` 确认只有一条 `github-panel <版本> @tsjworldcode/opencode-github-panel`。
   - 修改 `opencode.json` 后 OpenCode Desktop 会自动热重载插件配置（通常无需整机重启）：弹出“启用插件 GitHub Panel (V2 Lite)?”提示时点击**启用**（申请 `server-write` 能力，manifest 含 `prefs` 存储），随后在右侧 **Git** 标签页即可看到面板；若提示没有出现，再刷新窗口或重启 OpenCode Desktop。
   - **从本地克隆切换到 npm 包**：

     ```powershell
     opencode plugin add @tsjworldcode/opencode-github-panel
     opencode plugin remove "E:/project/opencode-github-panel"   # 换成 opencode.json 里原来的旧路径
     opencode plugin list   # 应只显示 github-panel x.y.z @tsjworldcode/opencode-github-panel
     ```

     已在 Windows + OpenCode Desktop 2.6.6 实测：运行中的配置从本地路径切到 `@tsjworldcode/opencode-github-panel@0.8.2` 后热重载生效，点击启用提示后右侧 Git 面板正常加载当前仓库，无需重启应用。
2. **离线/兜底：本地克隆发布 tag**：

   ```powershell
   git clone --branch v0.8.3 --depth 1 https://github.com/tsjworldcode/opencode-github-panel.git "$env:USERPROFILE\.config\opencode\local-plugins\opencode-github-panel"
   ```

   不要放进 `%USERPROFILE%\.config\opencode\plugins\`（自动扫描目录会导致重复注册）；在 `opencode.json` 的
   `plugins` 中填该目录绝对路径（Windows 可用正斜杠），`opencode plugin list` 应显示
   `github-panel local <路径>`。
3. **GitHub 功能**要求 `gh` 已安装、已加入 `PATH` 并执行过 `gh auth login`；若 `gh` 不在 `PATH`，纯 Git 面板仍可用，GitHub 标签页会显示错误提示。
4. 后续升级：npm 安装可重新执行 `opencode plugin add @tsjworldcode/opencode-github-panel`（或 `opencode plugin update`）；本地安装进入目录执行 `git fetch --tags && git checkout vX.Y.Z`，然后重启/启用插件。

### Why the `github:` install command can fail on CLI 2.6.6

`opencode plugin add` on CLI 2.6.6 delegates Git/npm dependency installation to a package-manager layer that passes
npm flags (`--force`, `--cache`, `--prefer-offline`, …) to an `opencode` command which rejects them, so **any GitHub
git-spec plugin install** fails with `git dep preparation failed` before the package loads. npm registry packages use
a different install path (verified working on CLI 2.6.6), which is why the scoped npm package is the recommended
one-command install; the local clone remains the offline fallback.

## Versioning & releases

- Version lives in `package.json`, `gui/plugin.toml` and the `current version **x.y.z**` line at the top of this
  README. SemVer: features → minor, fixes/docs → patch.
- Every feature or fix merged to `main` also ships an annotated tag `vX.Y.Z`, a published GitHub Release
  (see [Releases](https://github.com/tsjworldcode/opencode-github-panel/releases)) and a published npm version of
  `@tsjworldcode/opencode-github-panel` on the public registry; pushing a commit alone is not enough.
- After committing code changes on a clean `main`, one command bumps all three version locations, runs TypeScript
  checks, commits, pushes the commit and tag, creates the Release, publishes to npm and verifies both the Release
  and `npm view @tsjworldcode/opencode-github-panel version`:

  ```sh
  node scripts/release.mjs patch --notes ../release-notes.md
  # minor / major / explicit X.Y.Z also supported; --dry-run previews; --title "..." overrides the release title
  # --skip-npm skips npm publish for offline testing
  ```

- **npm publish needs npm CLI >= 11.15.0 and an interactive terminal**: the npm account uses Passkey (WebAuthn) 2FA,
  and older CLIs (such as npm 10.8.2) fail with `EOTP` instead of offering browser authentication. npm 11.15+ prints
  or opens an authentication URL; confirm it in a browser with the saved npm Passkey and the publish continues
  automatically. If the global npm is older, `scripts/release.mjs` automatically falls back to
  `npx --yes npm@11.15.0`. A non-interactive shell only prints the auth URL and exits with `EOTP`; rerun the publish
  command from a normal terminal window. npm 11 may accept the upload asynchronously (`PUT ... 202`, "package is being
  processed"), so the script polls `npm view` for up to ~8 minutes until `latest` points at the new version.
- Release notes should include the change summary, install command
  `opencode plugin add @tsjworldcode/opencode-github-panel` (not `github:...`), upgrade notes
  (manifest/store/permission changes) and verification results. Changing `gui/plugin.toml` version/capability triggers
  the plugin approval prompt on OpenCode Desktop.

## OpenCode Desktop V2 fork features

The V2 GUI covers the daily Git and GitHub workflow:

- **Fetch / Pull / Push**: buttons in the panel header (requires the `server-write` capability); results and git errors
  show in a notice row and the repository state refreshes afterwards.
- **Conflict / operation bar**: when a merge, rebase, `git am`, cherry-pick or revert is in progress, shows Continue and
  Abort (Abort asks for confirmation) above the tabs.
- **Changes**: grouped conflicted, staged and unstaged files with per-file and bulk Stage / Unstage / Mark resolved /
  Discard (destructive confirmation) actions; the commit box supports commit staged, commit all, commit & push, and
  amend (with confirmation when amending a pushed commit) and stays visible even when the working tree is clean so the
  last commit can be amended from there; clicking a file opens a native syntax-highlighted unified diff (`ui.diffView`);
  very long patches over 1500 lines fall back to a plain text preview with an expand-all toggle.
- **More actions menu**: stash current changes (`stash --include-untracked`), pop the latest stash, and force push with
  `--force-with-lease` (asks for confirmation first).
- **History**: topo-ordered commit list with lane graph, refs, author/time and expandable commit details (files/body);
  scopes: current branch, local, or all.
- **Branches**: current, local and remote branches with upstream, ahead/behind, last commit and worktree marker; a
  virtualized list; buttons to create a branch, switch/checkout (local or remote tracking), delete a local branch
  (asks before deletion and again before force-deleting an unmerged branch), and a per-branch more menu to merge that
  branch into the current branch or rebase the current branch onto it.
- **Live refresh**: while the panel is visible it checks the repository overview every 5 seconds and only reloads
  history/branches/diff when something actually changed.
- **GitHub PR / Issue tabs** (on by default; toggle in Settings → Plugins → GitHub Panel or the header `…` menu):
  Pull Request list and detail page (state, draft, branch/diff stats, requested reviewers, checks, body, comments,
  open in browser) and Issue list with Open / Closed / All filter and detail page. Requires `gh` installed and logged
  in (`gh auth login`) and a GitHub remote. The toggle is persisted in the plugin `prefs` store.
- **PR list & create form**: the PR toolbar has a New PR button that pre-fills the title/body from `prDefaults`
  (commit subjects and PR template), lets you change the base branch, mark it as a draft, and creates the PR via
  `createPr` after confirmation (pushes the branch first when needed) then opens the new PR detail. Each PR row
  shows state/draft, branch → base and check badge; closed/merged PRs and other authors' PRs remain reachable via
  Search.
- **PR detail — files, reviews, drafts, merge, CI**: changed files with per-file additions/deletions and expandable
  clickable diffs (old/new line numbers, added/removed coloring, draft-comment markers; click any diff line to comment);
  reviews and review threads (reply, mark resolved/reopen) with inline comment hunks, side and line numbers;
  the PR's own badge when you authored it; submit a review as comment, approve or request changes; merge with
  merge/squash/rebase and optional branch deletion; toggle draft, check out the PR branch, close/reopen and comment.
  Shows the head SHA, fork-PR badge, issue close reason (completed / not_planned / duplicate), label color tooltips,
  clickable check rows (`Check.url`), and respects GitHub's `can` permissions (close/reopen/merge buttons disabled when
  not allowed). When `gh` reports checks, CI runs show attempt number, jobs with duration, expandable steps, the last
  300 log lines per job, rerun failed/all, cancel active runs, and open on GitHub.
- **Draft reviews & inline comments**: PR detail loads the session's review drafts (`reviewDrafts`). Expand a changed
  file and click any line in its diff to add a draft comment at that exact path/line/side (added and context lines use
  `RIGHT` new line numbers, removed lines use `LEFT` old line numbers), or use the 添加行内评论 button to pick a file,
  side and line from the prompt (the prompt lists valid lines parsed from the patch). Draft cards let you edit the
  summary, change the verdict (COMMENT / APPROVE / REQUEST_CHANGES), edit or remove comments, discard the draft
  (`reviewDiscard`), and submit it (`reviewSubmit`); when the PR head moved and comments would move into the summary,
  a second confirmation resubmits with `force`. Nothing reaches GitHub until submission. (The current Psychoscript
  `ui.diffView` API exposes no line-click callback, so the V2 GUI renders its own clickable diff-line list.)
- **Issues — write actions**: create an Issue (title + body) from the Issues toolbar; comment, close (with
  completed / not_planned / duplicate reason), reopen, and edit title, body, labels, assignees or milestone from the
  detail `…` menu.
- **Unpushed commits (`outgoing`)**: whenever the Changes/History tab refreshes, a compact section lists commits not
  on any remote yet plus how far the branch is ahead of its base, with a Push button; commits in History rows carry an
  `未推送` badge.
- **Branch PR badges (`branchPulls`)**: local branch rows in the Branches tab show clickable chips for their pull
  requests (open `PR #N`, draft `草稿 #N`, `已合并 #N`, `已关闭 #N`); the header shows a current-branch PR button
  (`PR #N`) when one is open. Clicking either opens the PR detail directly.
- **GitHub inbox**: a header bell/通知 button shows the unread count from `inbox` (notifications, review requests,
  assigned issues, authored PRs); clicking opens the inbox view with sections, unread badges, per-entry mark-read +
  open detail (or browser fallback), refresh, and “全部标为已读” (`markRead`).
- **Search & pagination**: PR and Issue toolbars have a Search button (prompt accepts GitHub search qualifiers,
  excluding `repo:` / `is:pr` / `is:issue`); results show the total and load more pages with the server cursor.
- **Agent approval tab (`审批`)**: reads the current session's Agent GitHub actions via `agentActions` and shows the
  pending count badge. Proposed actions can be approved, skipped, reset or edited (comment body, close reason/duplicate
  target, label/assignee lists); done actions can be undone and failed ones retried; finished actions stay in a recent
  list. The Auto-run switch toggles `agentAuto` for the session.
- **History operations**: expandable commit details now include copy hash, open on GitHub, cherry-pick and revert
  (with confirmation); the History toolbar offers Undo last commit (`undoCommit`, keeps changes staged).
- **Stash & worktree management**: the Changes tab lists stashes (`stashList`) with preview (toggle showing
  `stashShow` file stats and patch, including untracked files when git supports it), pop (any `stash@{N}`) and drop
  (confirmation) actions; the Branches tab lists worktrees (`worktrees`) and can add a worktree on a new branch, an
  existing branch or detached HEAD, and remove (or force-remove, with confirmation) linked worktrees.
- **Repo tab (`仓库`)**: shows repository root path (copy), default branch, GitHub remote link, and two management
  sections: **Tags** (`tags`, `tagCreate`, `tagDelete`, `tagPush`) listing name/target/subject/date with new
  lightweight or annotated tag, delete local tag and push single or all tags (all with confirmations); and
  **Remotes** (`remotes`, `remoteAdd`, `remoteSetUrl`, `remoteRemove`) listing fetch URL, separate push URL when
  present and GitHub web link with add/edit URL/remove actions.
- **Left sidebar / session header entry**: a compact Git row in the session sidebar and a Git chip in the session
  header show the current session's branch and working-tree summary (changed files, ahead/behind, stash count);
  clicking opens the full Git panel on the right.

The GitHub issue/PR tools from the server part remain unchanged and install with the same plugin (see
[Quick start](#quick-start--opencode-desktop-v2) above).

The legacy SolidJS GUI source under `src/` and `dist/gui-experimental.cjs` is kept for reference and V1 builds only.

The panel has a top bar for the repository (name, the four tabs, an inbox bell with the unread count, and a menu with
fetch, workflow runs and open on GitHub). Branch details appear only on the two local tabs.

- **Branch bar** (Changes and History): the branch picker, pull ↓ and push ↑ (or publish) with counts, fetch, and a menu
  with new branch, create pull request, force push, stash and pop. Under it, a merge, rebase, `git am`, cherry-pick or
  revert in progress shows Continue and Abort (Abort asks first). A strip shows the current branch's pull request,
  checks, review state and the next step (Push, Ready for review, Merge), or "No pull request · N ahead" with Create PR.
- **Branch picker**: searchable, with current, recent, branches with an open pull request, local and remote branches,
  each with ahead/behind, its pull request and last commit; checkout, merge into current, rebase onto, push, delete and
  more. A branch checked out in another worktree shows that worktree's folder, and opens a session there instead of
  checking out. **Clean up…** lists branches whose pull request was merged or closed, whose upstream is gone, or that
  are merged into the default branch, with the reason for each; branches with unpushed work start unchecked, and
  branches checked out in a worktree are left out.
- **Changes**: staged, unstaged and conflicted files with inline diffs; stage, unstage and discard per file or all at
  once; commit, commit all, commit & push, amend (⌘⏎ commits; amending a pushed commit asks first). **Unpushed
  commits** lists what is not on the remote yet, with Push, Amend and Undo last commit.
- **History**: a commit graph with lanes, merge curves, branch, remote and tag badges, and the pull request of each
  branch. Shows local branches with their upstreams, the current branch, or everything. Click a commit for its files,
  message and actions: checkout, new branch from here, cherry-pick, revert, copy hash, open on GitHub.
- **Pull requests** and **Issues**: GitHub search, newest first, 30 at a time with only the visible rows rendered.
  Presets plus your own saved searches; a search box with autocomplete for qualifiers, labels, people and milestones;
  Filter and Sort menus (newest, oldest, recently updated, most commented, most reactions…), with filters shown as
  removable chips. Rows come comfortable or compact, with checks, comments and time on the right, and a dot on items
  opened (or a ring on items updated) since your last visit. Keyboard: ↑↓ or j/k, Enter, `/` to search, `a` to ask the
  agent, `.` for the row menu.
- **Bulk actions**: a checkbox takes a row's state icon on hover; click it, shift-click for a range, `x` for the active
  row, ⌘A for every loaded row, Esc to clear. While rows are picked, a bar replaces the results line: Close (reason and
  an optional comment), Label, Comment, and in its menu Reopen, Assign, "Ask agent about these N" (quotes a compact list
  into the chat) and "Triage these N with agent". Bulk writes go through the same queue as the agent's, already
  approved: they run paced, show their progress in a toast and on the Agent activity page, and can be undone. Closing or
  reopening more than one asks first.
- **Saved replies**: comment texts per repository (list menu › Saved replies…), insertable in the bulk Comment and Close
  dialogs and when editing a proposal, and offered to triage runs.
- **Triage with agent** (list menu, or the bulk bar for picked rows): rules in your words, the saved replies to use and a
  batch size. Start opens a new session in the same folder with a prompt that lists the search (or the numbers), the
  rules and replies, and how to work: only propose, a note on each proposal, identical actions in one call, and after
  each batch wait for your review with the `actions` tool. Its Agent activity page shows the run (search, rules,
  "12 of 40 reviewed · 8 approved · 4 skipped") and groups proposals by batch; keys `a` approve the batch and `u` take
  back the last decision while it has not run. The agent is told which proposals you skipped or edited, and how.
- **Issue and pull request tabs**: click any issue or PR (in the lists, a branch badge, a PR chip, or the timeline) to
  open it in its own side tab: state, labels, description and comments, a comment box, close (as completed, not planned or duplicate, optionally with the typed comment) and reopen, and an edit
  menu for labels, assignees, reviewers, milestone and draft. Long content folds so there is less to scroll: long
  descriptions and comments clamp, bot comments and resolved threads start folded, long conversations hide the middle,
  and Fold all / Unfold all is one click (turn it off with "Fold long content"). Pull requests add **Files** (changed
  files list, Collapse all, a Viewed checkbox per file, inline review comments) and **Checks** (failing first; passed
  folded), with Checkout and Merge. **Add to chat** quotes the issue or PR into your next prompt.
- **CI runs**: jobs fold (failed ones open with their failing step), logs show the last 3,000 lines with ANSI codes
  stripped, and running jobs poll; re-run and cancel.
- **Inbox** (the bell): notifications grouped by repository, marked read only when you open one or ask to.
- **Timeline mentions**: in the session timeline, `#123`, `owner/repo#123` and github.com issue or pull links are
  clickable. Hover one for a card with its state, author, size and checks; click it to open its tab; ⌘-click still
  opens GitHub; right-click for a menu (open, copy link or reference, start working, ask the agent, close with a
  reason or reopen, check out or merge a pull request). Bare `#123` resolves against the session's repository. This uses a CSS highlight and document
  listeners, since the timeline has no plugin API for it; it never changes the timeline's DOM.
- **Session header chip**: the session's branch, a dot for uncommitted changes, and its pull request. Click it to open
  the panel. Turn it off from the panel's menu or the command palette.

- **Agent GitHub tools**: the server part gives the agent its own tools in the `github_panel` namespace (`search`,
  `view`, `comment`, `close`, `reopen`, `label`, `assign`, `actions`). Reads run at once. Writes become **proposed
  actions** in a per-session queue (kept in the server's plugin storage) that you approve, edit or skip; a per-session
  **Auto-run** switch runs them at once instead. Approved actions run one at a time, about one write a second, and back
  off on GitHub's rate limits. Done actions can be undone (reopen, delete the posted comment, remove the labels or
  assignees that were really added). `gh issue|pr close|reopen|comment|edit|merge|review|lock` commands the agent runs in
  the shell are recorded too. In the window: a composer pill ("GitHub · 3 to approve"), the **Agent activity** page
  (the checklist button in the top bar; keys y, n, e, a, u, o, j/k), a banner on the issue or pull request tab, and a mark
  on list rows. The `actions` tool can wait (`wait: true`) until the user has decided, and reports the user's edits as
  "you proposed X; the user changed it to Y".
- **Start working on an issue**: one dialog creates the branch (`123-slug`, from the freshly fetched default branch or
  the current one) and starts the agent with the issue. **Where**: a **new worktree** (the default; a separate folder
  made by the OpenCode server, so this checkout and its changes stay as they are) or **this checkout** (switch here,
  stashing or carrying your changes). A branch already checked out in another worktree is worked on there. The agent
  starts at once in a new session, in a background tab, with a toast to open it; in this checkout it can also go into
  this session's chat. The branch strip then shows the issue, the PR and, once merged, "Issue closed" with Switch to the
  default branch and delete the branch, or, in a worktree, Remove worktree & delete branch. Create PR fills in the
  title, your PR template and "Fixes #N". Issue tabs list their linked branches (with Open for one in a worktree) and
  pull requests.
- **Agent sessions start at once**: "Work on it in a new session", "Pre-review with agent", a CI job's new session and
  Start working create the session with the composer's model and send its first prompt, then open it in a background
  tab. Servers that cannot create sessions get a draft with the prompt instead.
- **Review mode**: "Pre-review with agent" on a pull request starts a session that reads the diff (`diff` tool) and
  drafts a review (`review` tool): a summary, a suggested verdict and inline comments, checked against the diff. Nothing
  reaches GitHub until you submit: the draft shows as a banner, inline draft comments you can edit or delete (add your
  own by clicking a line number), and a bar with the verdict, the summary and Submit review.

Palette commands (all under "Git"): toggle the panel (⌘⇧G or `/git`), fetch, pull, push, commit, create and switch
branches, create or open the pull request for the current branch, new issue, open an issue or PR by number or URL,
and open the repository on GitHub.

## How it works

The plugin has three parts that share one backend (`src/backend.ts`, `src/github.ts`). It runs `git`, and talks to
GitHub over one kept-alive HTTPS connection with the token `gh` keeps (`gh auth token`), falling back to `gh` itself when
there is none; a `gh` process per request costs a process start and a new TLS handshake, about half a second each on
Windows:

- **Server part** (`src/index.ts`, `.` export): serves the backend over RPC (`src/rpc.ts`) from the OpenCode server, next
  to the repository. This is what makes remote servers work.
- **GUI** (`dist/gui-experimental.cjs`): the panel, tabs, timeline mentions and hover cards. It calls the backend on the
  **routed session's server** (`src/transport.ts`), with the session's directory as the RPC location.
- **Main process** (`src/main.ts`): the same backend over an Ipc. Only a fallback, used when the session's server runs on
  this machine but has no server part.

The GUI keeps its data in TanStack Query (`src/queries.ts`), one client per window. Lists, items, reviews, files, runs
and the inbox stay cached while you switch sessions, files, tabs or sections, and refresh in the background when stale;
hovering a row (or resting on it with the keyboard) prefetches its tab, an item's tab shows the list row's title, state
and labels while its conversation loads, and opening a pull request prefetches its files. Calls to one server take turns
two at a time: writes first, then what you are waiting for, then refreshes of what is already on screen, which never
take both turns. Local git changes refresh git
views only; commands that talk to the remote also refresh GitHub data. The server adds its own short caches for things
that cannot change (files per head commit, finished runs and their logs). Writes to one repository run one at a time.
The panel polls git every 4 seconds while it is visible. It needs `git`, and `gh` signed in
(`gh auth login`) for GitHub features, on the machine that hosts the repository.

## Remote servers

When the desktop app on one machine (say Windows) is connected to an OpenCode server on another (say a Mac), git and gh
run on the server, where the repository is. Install the plugin on both machines:

1. **On the server machine** (the Mac): add the plugin to `~/.config/opencode/opencode.jsonc` so the server loads its
   server part, install `gh`, and run `gh auth login`. Restart the OpenCode server.
2. **On the desktop machine** (Windows): the desktop app loads GUI parts only from its own background server, so add
   the plugin there too, in `%USERPROFILE%\.config\opencode\opencode.jsonc`:

   ```jsonc
   "plugins": ["opencode-github-panel"]
   ```

If the session's server has no server part, the panel says so instead of running git on the wrong machine.
Commands outside a session, such as the inbox on Home, use the desktop machine's own server.

## Legacy V1 install (upstream project only)

This section is for the original **V1 Electron GUI** from upstream
[neriousy/opencode-github-panel](https://github.com/neriousy/opencode-github-panel). It is **not** the way to install
this V2 fork.

- OpenCode Desktop **V2** users: follow [Quick start](#quick-start--opencode-desktop-v2) above. On CLI 2.6.6 use
  **Option A** (npm package `@tsjworldcode/opencode-github-panel`) or **Option B** (local clone from a tag + explicit
  path in `opencode.json`). Do **not** leave the legacy npm `"opencode-github-panel"` (0.2.3) in `plugins` alongside
  the V2 fork; remove the old entry so only one plugin loads.
- V1 users: install upstream `opencode-github-panel` from npm as documented in the upstream README, or clone upstream
  and run `bun install && bun run build` to produce `dist/gui-experimental.cjs`.

## Development

```bash
bun run typecheck
bun test                        # parsers, the graph layout, branch clean-up and agent action plans
bun scripts/smoke.ts <repo>     # runs the main-process code against a repository, outside Electron
```

Performance: `perf/panel.bench.ts` measures the panel's CPU work (the History graph, a pull request's diff) with
[strobe](https://github.com/Hona/strobe):

```bash
bunx strobe bench perf/panel.bench.ts --check                     # does it run?
bunx strobe bench perf/panel.bench.ts --base origin/main --head .  # did a change make it faster?
```

To see what the panel costs inside the app, start OpenCode with `--remote-debugging-port=9333` and record its window
while you use the panel: `bunx strobe record cdp:<browser WebSocket URL from http://127.0.0.1:9333/json/version>
--probes attribution --for 30s`, then `strobe query <rec> insights` and `hotspots --by file`.

When a rebuild changes `src/contract.ts`, reload the window (⌘R) as well. The app caches each Ipc client by id, so a
window keeps encoding calls with the previous schemas until it reloads.

The OpenCode server reloads the server part when a file it imports changes. If it reloads while an edit is half done
(one file already importing a name another does not export yet), Bun can keep the broken module cached and every later
reload fails with the same error ("Export named … not found"), while the old code keeps serving. The server log shows
it (`failed to load plugin`); `opencode service restart` clears it. Edit the server files in one go, or stop the server
while doing multi-file refactors.
