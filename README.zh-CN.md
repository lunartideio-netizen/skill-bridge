# Skill Bridge

[English](./README.md) | 简体中文

**面向 Google Antigravity 的跨 AI 动态 Skill 发现、零预算借用、描述瘦身优化、多 AI 双向同步、安全体检与无损 Vault 治理插件。**

> 告别把几百个 Skill 暴力塞进每个 AI 工具、撑爆上下文被截断的痛点：只读扫描 **12+ 主流 AI 工具**，平时零冗余常驻、干活自动借用，一键瘦身消歧、跨工具双向同步，并实测真实 `input_tokens` 降幅。

## 核心特性

- **4 层只读跨 AI 动态发现**：覆盖 Claude Code、Codex、Cursor（含 `skills-cursor`、`.mdc`）、Windsurf、OpenCode、GitHub Copilot、Cline、Roo Code、Trae、Kiro、Gemini CLI（`.toml`）、Antigravity、嵌套 `plugins/` 与 `vendor_imports/`、WSL 及自定义环境变量目录（`GEMINI_HOME`、`CLAUDE_CONFIG_DIR`、`CODEX_HOME`、`XDG_CONFIG_HOME`）；`fs.realpathSync()` 多跳软链去重，检测同名**物理分叉副本并内置行级 Diff**，追踪安装日期。
- **零预算自动借用**：轻规则 `rules/AGENTS.md` + BM25/拼写容错/使用频次加权检索（中英双语）+ `load_skill_now`，仅在当轮借用命中技能。
- **Description 自动瘦身消歧 + L2 回归**：一键压缩冗余描述、划清冲突边界，实时展示优化前后 Token 与 L2 路由 F1 对比，无损挂载至适配层（绝不修改原文件）。
- **离线遥测 + 30 天冷技能降级**：纯本地统计调用频次，一键降级长期零触发常驻技能。
- **Auto-Pilot 项目感知 + `.skillpack.json` + 团队 Lockfile**：按项目技术栈自动切换 Preset，支持技能包导出/导入，以及 `skill-bridge.lock.json` 哈希/预算/安全 CI 门禁。
- **GitHub URL 安检安装 + 多 AI 双向同步**：远端 `SKILL.md` 先安全体检再入统一 Hub，一键同步（软链/拷贝，自动保护已有非桥接目录，支持一键解除）至 Claude Code、Cursor、Codex、Windsurf、OpenCode、Gemini CLI。
- **4 目录无损 Vault 治理 + 真实 Token 实测**：覆盖 Antigravity 全部 4 个自动加载全局目录，自动保护被外部软链引用的条目，附零依赖 `restore.mjs` 还原脚本与 `agy` 真实 `input_tokens` 实测。
- **加固安全审计与能力标签**：识别 `curl|sh`、`rm -rf`、敏感路径、同级 `scripts/`、隐藏 HTML 注释提示注入及零宽字符混淆（`SECURITY_HIGH`），自动标注能力权限（`W`/`SH`/`NET`/`WEB`）。
- **零废话 macOS Liquid Glass 极简界面**：单文件 MCP App（约 563 KB），60fps 虚拟滚动列表、键盘流操作（`/`、`j/k`、`Enter`、`Space`、`Esc`）、目录热监听自动刷新、中英切换及 `@container` 窄屏响应式。

## 安装方式

### 方式一：从 GitHub Release 安装（推荐，免 `npm install`）
下载 Release 中的 `skill-bridge-vX.Y.Z.tar.gz`（或 `.zip`），解压后运行：

```bash
node ./skill-bridge/dist/cli.mjs install
```

### 方式二：源码构建安装

```bash
git clone https://github.com/lunartideio-netizen/skill-bridge.git
cd skill-bridge
npm install && npm run build
node dist/cli.mjs install
```

> **macOS `nvm` / `fnm` / `volta` / `mise` 用户**：安装脚本会自动固化版本管理器中的 Node 绝对路径到 `mcp_config.json`，避免桌面端启动找不到 `node`。

## 命令行工具（CLI）

```bash
node dist/cli.mjs install     # 安装 / 更新 Antigravity 插件
node dist/cli.mjs doctor      # 跨 AI 预算、安全与冷技能体检
node dist/cli.mjs lock        # 生成工作区 skill-bridge.lock.json
node dist/cli.mjs check       # CI 门禁：校验哈希、预算与高危技能
node dist/cli.mjs autopilot   # 按工作区技术栈自动应用匹配 Preset
```

## 安全底线

- 扫描严格只读；双向同步拒绝覆盖用户已有的非桥接目录。
- **绝不读取或修改** `~/.gemini/config/config.json`。
- 所有写操作与高危/配额工具锁死 `visibility: ["app"]`，Model 不可见也无法越权触发。
- 工作区扫描强制 `realpath` 仓库边界校验；远端安装强制 HTTPS 并拦截私网/本机 SSRF。

## 开发与测试

```bash
npm run build   # 类型检查 + 前端单文件打包 + 服务端与 CLI 打包
npm test        # 50+ 跨系统、红队安全与 10 环境端到端测试
```

## 开源协议

[MIT](./LICENSE)
