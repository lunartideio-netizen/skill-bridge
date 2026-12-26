# Changelog

## [2.0.0] - 2026-12-26

### Added
- **Zero-Prose Modular UI**: Split 1,857-line monolith into modular components with virtualized 60fps list, keyboard navigation (`/`, `j/k`, `Enter`, `Space`, `Esc`), and stripped all explanatory prose across every tab.
- **Description Optimizer + L2 Regression**: 1-click description compression & conflict disambiguation with instant before/after L2 routing simulation and non-invasive adapted-layer apply.
- **Local Usage Telemetry & Cold-Skill GC**: Offline usage tracking + 30-day unused active skill demotion + BM25/typo/usage-weighted search.
- **Auto-Pilot Workspace Presets**: Stack signal matching (`react`, `python`, `rust`, `video`, etc.) bound to presets for automatic switching.
- **Bidirectional Multi-AI Sync & GitHub URL Installer**: HTTPS/GitHub URL pre-install security scanner + unified Hub store + symlink/copy sync & rollback across Claude Code, Cursor, Codex, Windsurf, OpenCode, and Gemini CLI.
- **Divergent Copy Diff**: SHA-256 content-hash copy divergence detection + inline unified diff viewer.
- **Hardened Security & Permissions**: Hidden HTML comment prompt-injection & zero-width/BiDi obfuscation detection (`SECURITY_HIGH`) + capability badges (`R`/`W`/`SH`/`NET`/`WEB`).
- **Team Lockfile, SkillPack & Standalone CLI**: `skill-bridge.lock.json` generation & CI verification, `.skillpack.json` preset export/import, live `fs.watch` auto-refresh, and `skill-bridge <install|doctor|lock|check|autopilot>` CLI (`dist/cli.mjs`).

## [1.0.0] - 2026-12-26

### Added
- 4-layer read-only cross-AI skill discovery (12+ AI tools, nested `plugins/` & `vendor_imports/`, WSL cross-side paths, heuristic `~/.*` probing, `realpathSync` multi-hop symlink deduplication, and skill install date tracking).
- Non-invasive Global (`skills.json` `inherits` zero-copy) and Workspace (`.agents/.skill-bridge-cache/` sandbox-compliant) on-demand mounting + named Presets.
- Zero-budget on-demand borrowing (`search_skills` with EN/ZH intent expansion + `load_skill_now` + lightweight auto-discovery `rules/AGENTS.md`).
- L1 static auditor: context token budget meter, inverted-index description conflict matrix, 5-level priority shadowing, missing CLI dependency probes, and `SECURITY_HIGH` scanning across `SKILL.md` and sibling `scripts/`.
- Plugin-independent 4-directory lossless Vault (`~/.gemini/skill-bridge-vault/`) with external-symlink protection, standalone zero-dependency `restore.mjs`, and real `agy` `input_tokens` before/after measurement.
- Phase 2 Eval Lab: zero-quota L2 routing simulation, L2 live routing, and isolated L3 `agy -p` A/B ablation with 3-skill quota guard.
- Responsive Apple Liquid Glass single-file MCP App UI (`aux_pane` + `global`, EN/ZH i18n, install date sorting, light/dark host theming).
- Cross-platform `scripts/install.mjs` (auto-pins `nvm`/`fnm`/`volta` Node paths), MIT license, and GitHub Actions CI + Release workflows.
