#!/usr/bin/env node
// 版本发布脚本：校验版本一致、跑类型检查、同步版本号、提交、打 tag、推送并创建 GitHub Release。
// 用法：
//   node scripts/release.mjs patch|minor|major|X.Y.Z --notes <file> [--title "..."] [--skip-checks] [--dry-run]
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const pkgPath = path.join(root, "package.json")
const manifestPath = path.join(root, "gui", "plugin.toml")
const readmePath = path.join(root, "README.md")
// npm 10.x 对 Passkey 2FA 账号执行 publish 只报 EOTP；npm >= 11.15 才支持在交互终端里走浏览器 WebAuthn 认证。
const MIN_PUBLISH_NPM = "11.15.0"

const args = process.argv.slice(2)
const flagsWithValue = new Set(["--notes", "--title"])
const positional = []
let notesArg = null
let titleArg = null
let dryRun = false
let skipChecks = false
let skipNpm = false
for (let index = 0; index < args.length; index++) {
  const arg = args[index]
  if (arg === "--dry-run") dryRun = true
  else if (arg === "--skip-checks") skipChecks = true
  else if (arg === "--skip-npm") skipNpm = true
  else if (arg === "--notes") notesArg = args[++index] ?? null
  else if (arg === "--title") titleArg = args[++index] ?? null
  else if (arg.startsWith("--")) fail(`未知参数：${arg}`)
  else positional.push(arg)
}

function fail(message) {
  console.error(`release: ${message}`)
  process.exit(1)
}

function git(args, options = {}) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: options.stdio ?? ["ignore", "pipe", "pipe"],
    ...options,
  })
}

function run(command, args) {
  console.log(`$ ${command} ${args.join(" ")}`)
  execFileSync(command, args, {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32" && (command === "npx" || command === "npm"),
  })
}

function compareSemver(a, b) {
  const pa = a.split(".").map(Number)
  const pb = b.split(".").map(Number)
  for (let index = 0; index < 3; index++) {
    const diff = (pa[index] || 0) - (pb[index] || 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

function resolvePublishNpm() {
  let version = ""
  try {
    version = execFileSync("npm", ["--version"], {
      cwd: root,
      encoding: "utf8",
      shell: process.platform === "win32",
    }).trim()
  } catch {
    version = ""
  }
  if (version && compareSemver(version, MIN_PUBLISH_NPM) >= 0) {
    return { command: "npm", prefix: [], version }
  }
  // 旧版 npm 无法完成 Passkey 浏览器认证，回退到 npx 拉取支持 WebAuthn 的新版 npm 发布。
  console.log(`release: 全局 npm ${version || "(未检测到)"} 低于 ${MIN_PUBLISH_NPM}，改用 npx --yes npm@${MIN_PUBLISH_NPM}`)
  return { command: "npx", prefix: ["--yes", `npm@${MIN_PUBLISH_NPM}`], version: `${MIN_PUBLISH_NPM} (npx)` }
}

const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"))
const current = pkg.version
if (!/^\d+\.\d+\.\d+$/.test(current)) fail(`package.json 版本不是 SemVer：${current}`)

const manifest = fs.readFileSync(manifestPath, "utf8")
const manifestVersion = /^version = "([^"]+)"$/m.exec(manifest)?.[1]
if (manifestVersion !== current) {
  fail(`版本不一致：package.json=${current}，gui/plugin.toml=${manifestVersion ?? "(缺失)"}`)
}

const requested = positional[0] ?? "patch"
let next
if (requested === "patch" || requested === "minor" || requested === "major") {
  const [major, minor, patch] = current.split(".").map(Number)
  next = requested === "major" ? `${major + 1}.0.0` : requested === "minor" ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`
} else if (/^\d+\.\d+\.\d+$/.test(requested)) {
  next = requested
} else {
  fail(`版本参数无效：${requested}（可用 patch|minor|major|X.Y.Z）`)
}
if (next === current) fail(`新版本与当前版本相同：${current}`)
const tag = `v${next}`

if (!dryRun) {
  const branch = git(["branch", "--show-current"]).trim()
  if (branch !== "main") fail(`请在 main 分支发布（当前：${branch || "detached"}）`)
  const dirty = git(["status", "--porcelain"]).trim()
  if (dirty) fail(`工作区不干净，请先提交或清理：\n${dirty}`)
  if (git(["tag", "--list", tag]).trim()) fail(`tag ${tag} 已存在`)
}
if (notesArg && !fs.existsSync(path.resolve(notesArg))) fail(`Release notes 文件不存在：${notesArg}`)

const readme = fs.readFileSync(readmePath, "utf8")
if (!readme.includes(`current version **${current}**`)) {
  fail(`README.md 未找到版本标记 \`current version **${current}**\`，请先同步 README 当前版本行`)
}
// 本仓库同时配置了 origin(自有 fork) 与 upstream 两个 remote，gh 默认可能指向 upstream；显式从 package.json 解析自有仓库。
const repoUrl = typeof pkg.repository === "string" ? pkg.repository : (pkg.repository?.url ?? "")
const repoMatch = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(repoUrl)
if (!repoMatch) fail(`package.json repository.url 无法解析出 GitHub 仓库：${repoUrl || "(缺失)"}`)
const repo = `${repoMatch[1]}/${repoMatch[2]}`
if (dryRun) {
  console.log(`release: dry-run ${current} -> ${next} (${tag}) on ${repo}`)
  console.log("  将更新：package.json、gui/plugin.toml、README.md")
  console.log("  将执行：typecheck → git commit → git tag -a → git push main/tag → gh release create → npm publish" + (skipNpm ? "（已用 --skip-npm 跳过）" : ""))
  process.exit(0)
}

if (!skipChecks) {
  run("npx", ["tsgo", "--noEmit"])
  run("npx", ["tsgo", "--noEmit", "-p", "gui/tsconfig.json"])
}

// 同步三个位置的版本信息（package.json / plugin.toml / README 当前版本标记）。
pkg.version = next
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n")
fs.writeFileSync(manifestPath, manifest.replace(/^version = "([^"]+)"$/m, `version = "${next}"`))
// 同时更新本地克隆示例里的 --branch vX.Y.Z，避免 README 版本号与发布 tag 脱节。
fs.writeFileSync(
  readmePath,
  readme
    .replace(`current version **${current}**`, `current version **${next}**`)
    .replace(/--branch v\d+\.\d+\.\d+/g, `--branch v${next}`),
)

const releaseTitle = titleArg || `v${next}`
const commitMessage = `release：发布 v${next} — 同步 package.json / gui/plugin.toml / README 版本并打 tag、发布 GitHub Release`

run("git", ["add", "package.json", "gui/plugin.toml", "README.md"])
run("git", ["commit", "-m", commitMessage])
run("git", ["tag", "-a", tag, "-m", `v${next}${titleArg ? ` — ${titleArg.replace(/^v\d+\.\d+\.\d+\s*—?\s*/, "")}` : ""}`])
run("git", ["push", "origin", "main"])
run("git", ["push", "origin", tag])

let tempNotes = null
let notesFile = notesArg ? path.resolve(notesArg) : null
if (!notesFile) {
  // 未提供 notes 文件时，用上一个 tag 以来的提交自动生成一份最小的 Release notes。
  let previous = ""
  try {
    previous = git(["describe", "--tags", "--abbrev=0", `${tag}^`]).trim()
  } catch {
    previous = ""
  }
  const range = previous ? `${previous}..${tag}` : tag
  const subjects = git(["log", "--format=- %s", range]).split(/\r?\n/).filter(Boolean)
  const lines = [
    `# ${releaseTitle}`,
    "",
    "## Changes",
    "",
    ...(subjects.length > 0 ? subjects : ["- Release " + tag]),
    "",
    "## Install",
    "",
    "```sh",
    `opencode plugin add ${pkg.name}`,
    "```",
    "",
  ]
  tempNotes = path.join(os.tmpdir(), `opencode-github-panel-release-${next}.md`)
  fs.writeFileSync(tempNotes, lines.join("\n"))
  notesFile = tempNotes
}

try {
  run("gh", ["release", "create", tag, "--repo", repo, "--title", releaseTitle, "--notes-file", notesFile])
} catch (error) {
  console.error(`release: 提交与 tag ${tag} 已推送到 origin，但创建 GitHub Release 失败。修复后执行：`)
  console.error(`  gh release create ${tag} --repo ${repo} --title "${releaseTitle}" --notes-file <notes.md>`)
  throw error
} finally {
  if (tempNotes) fs.rmSync(tempNotes, { force: true })
}

const info = JSON.parse(
  execFileSync("gh", ["release", "view", tag, "--repo", repo, "--json", "tagName,url,isDraft,isPrerelease,publishedAt"], {
    cwd: root,
    encoding: "utf8",
  }),
)
if (info.isDraft === true) fail(`Release ${tag} 仍是草稿，请手动检查`)
console.log(`release: GitHub Release 完成 → ${info.tagName} ${info.url} publishedAt=${info.publishedAt}`)

if (skipNpm) {
  console.log("release: 已按 --skip-npm 跳过 npm publish")
} else {
  const publishNpm = resolvePublishNpm()
  const npmPublishArgs = [...publishNpm.prefix, "publish", "--access", "public"]
  const npmViewArgs = [...publishNpm.prefix, "view", pkg.name, "version"]
  try {
    // 需在可交互终端运行：npm >= 11.15 会给出认证链接，在浏览器用 Passkey 确认后自动继续发布。
    run(publishNpm.command, npmPublishArgs)
  } catch (error) {
    console.error(`release: Git tag ${tag} 与 GitHub Release 已完成，但 npm publish 失败。`)
    console.error(`  需在可交互终端（TTY）运行，并在浏览器用 npm 账号的 Passkey 确认；npm CLI 需 >= ${MIN_PUBLISH_NPM}。`)
    console.error(`  修复后可重跑：${publishNpm.command} ${npmPublishArgs.join(" ")}`)
    throw error
  }
  const published = execFileSync(publishNpm.command, npmViewArgs, {
    cwd: root,
    encoding: "utf8",
    shell: process.platform === "win32",
  }).trim()
  if (published !== next) fail(`npm 最新版本校验失败：期望 ${next}，实际 ${published || "(空)"}`)
  console.log(`release: npm 发布完成 → ${pkg.name}@${published} (npm ${publishNpm.version})`)
}
