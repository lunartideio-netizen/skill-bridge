# Skill Bridge

[English](./README.md) | 简体中文

**面向 Google Antigravity 的跨 AI 动态 Skill 发现、按需挂载、安全体检、无损 Vault 治理与 A/B 评测插件。**

> 告别把几百个 Skill 暴力拷贝进每个 AI 工具、撑爆上下文预算被静默截断的痛点。只读动态扫描本机 **12+ 主流 AI 编程工具**，平时 0 冗余常驻，需要时 AI 自动秒搜秒借，并可实测归档前后的真实 `input_tokens` 节省。

## 核心特性

- **4 层只读跨 AI 动态发现**：覆盖 Claude Code、Codex、Cursor（含 `skills-cursor`）、Windsurf、OpenCode、GitHub Copilot、Cline、Roo Code、Trae、Kiro、Gemini CLI、Antigravity，自动深挖嵌套 `plugins/` 与 `vendor_imports/`、WSL 跨侧路径及未知 `~/.*` 工具；基于 `fs.realpathSync()` 合并多跳软链，并自动识别每个 Skill 的**安装日期**与排序。
- **0 预算自动按需借用（`rules/AGENTS.md` + `load_skill_now`）**：内置 ~100 tokens 轻规则与中英大白话同义词检索（搜“剪视频加字幕”直接命中英文 `embedded-captions`）。平时保持上下文极简，干专业活时 AI 自动跨全机搜索并借用命中的那 1 个 Skill。
- **双端非侵入挂载 + 异构格式自动转译**：
  - **全局挂载**：通过 `~/.gemini/config/skills.json` 的 `inherits` 零拷贝直连外部 Skill，不改动用户手写配置，一键干净剥离。
  - **工作区挂载**：自动通过 `.agents/.skill-bridge-cache/`（带 `.gitignore` 不污染 Git）满足 Antigravity 工作区 `realpath` 沙箱。
  - **异构适配**：自动补全缺 frontmatter 的 Claude Skill，转译 `commands/*.md`、Cursor `.mdc`、Gemini `.toml` 并注入工具名映射提示。
- **4 目录无损 Vault 治理 + 真实 Token 实测对照**：
  - 统一覆盖 Antigravity 自动加载的全部 4 个全局目录（`~/.gemini/config/skills`、`~/.agents/skills`、`~/.agent/skills`、`~/.gemini/skills`）。
  - 自动检测并保护被 Claude/Cursor/Trae/Kiro 等外部软链引用的条目，绝不断链。
  - 归档存放于插件外独立目录（`~/.gemini/skill-bridge-vault/`）并附带零依赖 `restore.mjs`，卸载插件也能 100% 还原。
  - 内置**真实 `input_tokens` 实测按钮**，归档前后真机实证省下多少 Token。
- **L1 安全审计 + L2/L3 评测实验室**：实时预算进度条、倒排索引描述冲突检测、5 级优先级遮蔽分析、缺失 CLI 依赖探针，扫描 `SKILL.md` 与同级 `scripts/` 高危载荷并默认锁定；提供 0 配额 L2 路由仿真与隔离 L3 `agy -p` A/B 消融跑分。
- **Apple 液态玻璃响应式 MCP App 界面**：单文件自包含 HTML（约 617 KB），跟随亮/暗主题、中英双语自动切换、`@container` 容器响应式从极窄侧边栏到全屏均不挤压。

## 安装方式

### 方式一：从 GitHub Release 安装（推荐，免 `npm install`）
下载 Release 中的 `skill-bridge-vX.Y.Z.tar.gz`（或 `.zip`），解压后运行：

```bash
node ./skill-bridge/scripts/install.mjs
```

### 方式二：源码构建安装

```bash
git clone https://github.com/lunartideio-netizen/skill-bridge.git
cd skill-bridge
npm install && npm run build
node scripts/install.mjs
```

> **macOS `nvm` / `fnm` / `volta` / `mise` 用户提示**：`scripts/install.mjs` 会自动检测版本管理器中的 Node 并将其绝对路径写入插件的 `mcp_config.json`，避免从桌面图标启动 Antigravity Desktop 时找不到 `node`。也可手动传 `--pin-node` 强制固化路径。

### 官方校验

```bash
agy plugin validate ~/.gemini/config/plugins/skill-bridge
```

## 安全底线

- 所有外部 AI 工具目录（`~/.claude`、`~/.codex`、`~/.cursor` 等）**严格只读**。
- **绝不读取或修改** `~/.gemini/config/config.json`。
- 高危写操作与配额评测工具全部锁死为 `visibility: ["app"]`，Model 不可见也无法被提示注入劫持调用。
- 工作区扫描强制 `realpath` 边界检查，拦截恶意仓库通过软链窃取仓库外敏感文件。

## 开发与测试

```bash
npm run build   # 类型检查 + 前端单文件打包 + 服务端单文件打包
npm test        # 跨平台与红队安全边界全套单测
```

## 开源协议

[MIT](./LICENSE)
