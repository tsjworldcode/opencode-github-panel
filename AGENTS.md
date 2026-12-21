# opencode-github-panel 仓库规则（OpenCode / Codex 入口）

本仓库是公开的 OpenCode Desktop V2 fork：`tsjworldcode/opencode-github-panel`（上游 `neriousy/opencode-github-panel`，MIT）。

- **规则来源**：`.cursor/rules/*.mdc`。本项目当前始终生效的规则是 `.cursor/rules/10-release-versioning.mdc`；任何代码改动前先读并遵守。
- **版本发布（硬约束）**：有新功能或修复时，同步更新 `package.json` 与 `gui/plugin.toml` 的 `version`、`README.md` 顶部当前版本，然后打 `vX.Y.Z` tag、发布 GitHub Release，并发布 npm 包 `@tsjworldcode/opencode-github-panel`；不能只推送 commit。推荐在提交代码后运行：

  ```sh
  node scripts/release.mjs patch --notes <release-notes.md>
  ```

  npm 发布使用 Passkey（WebAuthn）2FA：npm CLI 需 >= 11.15.0（旧版会 `EOTP`，脚本会自动回退到 `npx --yes npm@11.15.0`），并须在可交互终端运行、在浏览器用 Passkey 确认；发布后确认 npm 页面可匿名访问。

- **提交信息**使用中文：`<模块>：<动作> <对象> — <具体做了什么 / 效果>`。
- **验证**：改动后至少运行 `npx tsgo --noEmit` 与 `npx tsgo --noEmit -p gui/tsconfig.json`；GUI 可见改动需在真实 OpenCode Desktop V2 检查，未能检查时在回复中说明原因。
- **干净仓库**：测试临时文件、临时仓库不得留在本仓库或其他项目仓库；测试后还原被测试仓库的状态。
