# Skill Bridge

[简体中文](./README.zh-CN.md) | English

**Cross-AI Dynamic Skill Discovery, Zero-Budget Borrowing, Description Optimizer, Bidirectional Sync, Security Auditing, and Lossless Vault Governance for Google Antigravity.**

> Discover skills across **12+ AI tools** without blowing your context budget, auto-borrow skills on demand, compress conflicting descriptions with L2 routing checks, sync cleanly across AI tools, and verify real `input_tokens` savings.

## Highlights

- **4-Layer Read-Only Cross-AI Discovery**: Scans Claude Code, Codex, Cursor (`skills` + `skills-cursor` + `.mdc`), Windsurf, OpenCode, GitHub Copilot, Cline, Roo Code, Trae, Kiro, Gemini CLI (`.toml`), Antigravity, nested `plugins/` & `vendor_imports/`, WSL paths, and custom env roots (`GEMINI_HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `XDG_CONFIG_HOME`). Deduplicates multi-hop symlinks via `fs.realpathSync()`, detects **divergent physical copies** with inline line-by-line **Diff**, and tracks install dates.
- **Zero-Budget On-Demand Borrowing**: Lightweight `rules/AGENTS.md` + BM25/typo/usage-weighted `search_skills` (EN/ZH) + `load_skill_now` borrows only the exact skill needed for a turn.
- **Description Optimizer + L2 Regression**: 1-click compression & conflict disambiguation with instant before/after token & L2 routing F1 comparison, mounted non-invasively via the adapted layer (source `SKILL.md` untouched).
- **Usage Telemetry & Cold-Skill GC**: Offline local usage tracking identifies 30-day unused active skills for 1-click demotion.
- **Auto-Pilot Presets + `.skillpack.json` + Team Lockfile**: Bind workspace stack signals (`react`, `python`, `rust`, `video`, etc.) to presets, share portable `.skillpack.json` packs, and enforce `skill-bridge.lock.json` integrity/budget/security gates in CI.
- **GitHub URL Safe Installer & Multi-AI Bidirectional Sync**: Audits remote `SKILL.md` URLs before installing into unified Hub storage, then syncs via symlink/copy (with non-bridge directory protection & 1-click unsync) to Claude Code, Cursor, Codex, Windsurf, OpenCode, and Gemini CLI.
- **Lossless 4-Dir Vault + Real Token Probe**: Covers all 4 Antigravity auto-loaded global dirs (`~/.gemini/config/skills`, `~/.agents/skills`, `~/.agent/skills`, `~/.gemini/skills`), auto-protects externally symlinked entries, ships zero-dependency `restore.mjs`, and measures real `agy` `input_tokens`.
- **Hardened Security & Capability Badges**: Flags `curl|sh`, `rm -rf`, sensitive paths, sibling `scripts/` payloads, hidden HTML comment prompt injections, and zero-width/BiDi obfuscation (`SECURITY_HIGH`); labels capabilities (`W`/`SH`/`NET`/`WEB`).
- **Zero-Prose macOS Liquid Glass Inspector UI**: Modular single-file MCP App (`~563 KB`), 60fps virtualized skill list, keyboard navigation (`/`, `j/k`, `Enter`, `Space`, `Esc`), live `fs.watch` refresh, EN/ZH toggle, and `@container` responsive layout.

## Installation

### Option 1: From GitHub Release (Recommended — Zero `npm install`)
Download `skill-bridge-vX.Y.Z.tar.gz` (or `.zip`) from Releases, extract it, and run:

```bash
node ./skill-bridge/dist/cli.mjs install
```

### Option 2: Build from Source

```bash
git clone https://github.com/lunartideio-netizen/skill-bridge.git
cd skill-bridge
npm install && npm run build
node dist/cli.mjs install
```

> **macOS `nvm` / `fnm` / `volta` / `mise` users:** the installer automatically pins the absolute `node` path in `~/.gemini/config/plugins/skill-bridge/mcp_config.json` so GUI-launched Antigravity Desktop always finds Node.

## CLI Commands

```bash
node dist/cli.mjs install     # Install/update Antigravity plugin
node dist/cli.mjs doctor      # Cross-AI budget, security & cold-skill audit
node dist/cli.mjs lock        # Generate workspace skill-bridge.lock.json
node dist/cli.mjs check       # CI gate: verify hashes, budget & SECURITY_HIGH
node dist/cli.mjs autopilot   # Apply matching Auto-Pilot preset for workspace
```

## Security Model

- Discovery is strictly read-only; bidirectional sync refuses to overwrite existing non-bridge directories.
- `~/.gemini/config/config.json` is **never read or modified**.
- All privileged mutations (`app_vault_*`, `app_hub_*`, `app_force_enable_high_risk`, `app_run_eval`, `app_optimize_*`, `app_lockfile_*`) are locked to `visibility: ["app"]`.
- Workspace scans enforce strict repo-boundary `realpath` containment; remote URL previews enforce HTTPS-only and block private/localhost SSRF targets.

## Development

```bash
npm run build   # tsc --noEmit + Vite single-file UI + esbuild server & CLI
npm test        # 50+ cross-OS, adversarial security & 10-env E2E tests
```

## License

[MIT](./LICENSE)
