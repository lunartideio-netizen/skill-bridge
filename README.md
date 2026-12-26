# Skill Bridge

[简体中文](./README.zh-CN.md) | English

**Cross-AI Dynamic Skill Discovery, On-Demand Mounting, Static Security Auditing, Lossless Vault Governance, and A/B Evaluation for Google Antigravity.**

> Stop blindly copying hundreds of skills into every AI coding tool and blowing your context budget. Discover skills across **12+ AI tools** read-only, keep your context lean, let Antigravity auto-borrow skills on demand, and measure real `input_tokens` savings.

## Highlights

- **4-Layer Read-Only Cross-AI Discovery**: Scans Claude Code, Codex, Cursor (including `skills-cursor`), Windsurf, OpenCode, GitHub Copilot, Cline, Roo Code, Trae, Kiro, Gemini CLI, Antigravity, nested `plugins/` & `vendor_imports/`, WSL cross-side paths, and unknown `~/.*` tools — deduplicating multi-hop symlinks via `fs.realpathSync()` and tracking each skill's **install date**.
- **Zero-Budget Auto-Borrowing (`rules/AGENTS.md` + `load_skill_now`)**: Keep 95% of skills unmounted (0 permanent tokens). When you ask for a specialized workflow, Antigravity automatically searches your full local cross-AI library (with English + Chinese intent expansion) and borrows only the exact skill needed for that turn.
- **Non-Invasive Mounting & Heterogeneous Adaptation**:
  - **Global Scope**: Zero-copy mounting via `~/.gemini/config/skills.json` `inherits` without touching your hand-written `entries`/`exclude`.
  - **Workspace Scope**: Automatic `.agents/.skill-bridge-cache/` (with `.gitignore`) to satisfy Antigravity's workspace realpath sandbox cleanly.
  - **Auto-Adapter**: Converts headless Claude skills, `commands/*.md`, Cursor `.mdc`, and Gemini `.toml` on the fly with tool-name mapping hints.
- **Lossless 4-Dir Vault + Ground-Truth Token Measurement**:
  - Covers all 4 Antigravity auto-loaded global dirs (`~/.gemini/config/skills`, `~/.agents/skills`, `~/.agent/skills`, `~/.gemini/skills`).
  - Automatically skips entries referenced by external AI symlinks (Claude/Cursor/Trae/Kiro) so other tools never break.
  - Stored outside plugin data (`~/.gemini/skill-bridge-vault/`) with a zero-dependency `restore.mjs` script that works even after uninstalling the plugin.
  - Built-in **Real `input_tokens` Probe** to verify actual token savings before and after archiving.
- **L1 Security Audit & L2/L3 Eval Lab**: Detects description conflicts (inverted-index pruned), 5-level priority shadowing, missing CLI deps, and `SECURITY_HIGH` payloads in both `SKILL.md` and sibling `scripts/`. Includes zero-quota L2 routing simulation and isolated L3 `agy -p` A/B ablation.
- **Apple Liquid Glass Responsive MCP App UI**: Single self-contained HTML bundle (`~617 KB`), automatic light/dark theming, EN/ZH i18n, and `@container` responsive layout from narrow sidebars to full-screen global views.

## Installation

### Option 1: From GitHub Release (Recommended — Zero `npm install`)
Download `skill-bridge-vX.Y.Z.tar.gz` (or `.zip`) from Releases, extract it, and run:

```bash
node ./skill-bridge/scripts/install.mjs
```

### Option 2: Build from Source

```bash
git clone https://github.com/lunartideio-netizen/skill-bridge.git
cd skill-bridge
npm install && npm run build
node scripts/install.mjs
```

> **macOS `nvm` / `fnm` / `volta` / `mise` users:** `scripts/install.mjs` automatically detects version-managed Node binaries and pins the absolute `node` path in `~/.gemini/config/plugins/skill-bridge/mcp_config.json` so GUI-launched Antigravity Desktop always finds Node. You can also force pinning with `node scripts/install.mjs --pin-node`.

### Validate

```bash
agy plugin validate ~/.gemini/config/plugins/skill-bridge
```

## Security Model

- External AI tool directories (`~/.claude`, `~/.codex`, `~/.cursor`, etc.) are **strictly read-only**.
- `~/.gemini/config/config.json` is **never read or modified**.
- Destructive/privileged operations (`app_vault_apply`, `app_vault_rollback`, `app_force_enable_high_risk`, `app_run_eval`, `app_manage_custom_roots`) are locked to `visibility: ["app"]` so untrusted prompt text cannot trigger them from the LLM.
- Workspace scans enforce strict repo-boundary `realpath` containment to prevent malicious repositories from exfiltrating local files via symlinks.

## Development

```bash
npm run build   # tsc --noEmit + Vite single-file UI + esbuild single-file server
npm test        # Vitest cross-platform & adversarial edge-case suite
```

## License

[MIT](./LICENSE)
