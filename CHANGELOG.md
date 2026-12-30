# Changelog

## [2.2.0] - 2026-12-30

### Added
- **Active Antigravity Plugin Skill Detection & Quick-Switch**: Discovers skills bundled inside enabled Antigravity plugins (`~/.gemini/config/plugins/*/skills/`) as active global skills (`mountMode: 'plugin'`), adds a 1-click plugin toggle rail and row switches backed by official `agy plugin enable/disable` (with `skill-bridge` self-lock protection).
- **Single Native-Global Skill Toggle**: Toggle any loose native-global skill OFF directly from the Skills list (`app_toggle_native_skill`) to archive it cleanly into Vault with external-symlink protection.
- **Token Probe Delete/Clear Controls**: Added `app_clear_token_probes` and UI controls to delete individual or all token probe records, plus automatic `cache_read_tokens` badge display.

### Fixed & Hardened
- **Prompt Cache Normalization in Token Probes**: `parseAgyJsonOutput` now computes true single-turn context size (`input_tokens + cache_read_tokens`), normalizes multi-turn sums via `transcript.jsonl`, removes `--mode plan` overhead during probes, rejects failed/anomalous (`< 2500`) CLI readings, and auto-purges legacy partial-cache outliers.
- **Rotating JSON Backup Auto-Recovery**: Added `safeReadJsonWithBackup` across `state.json`, `token-probes.json`, `telemetry.json`, `autopilot.json`, and `hub-state.json` to quarantine corrupted JSON files and automatically restore from the latest `.bak`.
- **Mounter Self-Healing**: Fixed `loadState()` dropping `descriptionOverrides` across subsequent mutations and added `reconcileGhostMounts()` to auto-prune externally deleted mount directories.
- **Resilient GUI Plugin Detection**: Uses full binary path discovery + stale-while-error cache + `plugin.json` `"disabled"` fallback when GUI `PATH` lacks `agy`; enabled recursive `fs.watch` on macOS/Windows.
- **Cold-Skill GC Native Archival & Hub Redirect-SSRF Guard**: `app_demote_cold_skills` now archives cold `native-global` skills into Vault; `previewRemoteSkill` validates every redirect hop against SSRF rules, rejects HTML login pages masquerading as `SKILL.md`, and auto-prunes dangling sync records.
- **UI Crash & Race Guards**: Added root React `UiErrorBoundary` and monotonic `mutationSeqRef` ordering so background watcher refreshes never overwrite newer user toggles.

## [2.1.0] - 2026-12-26

### Changed
- **Complete UI Redesign (Hallmark + Liquid Glass)**: Rebuilt `src/ui/styles.css` and all 6 UI components from scratch with locked semantic tokens, strict native form control reset, 4px/8px spacing grid, single-row budget header, horizontally scrollable source filter rail, macOS toggle switches, and crisp narrow-pane responsiveness.
- **Docs**: Updated bilingual `README.md` & `README.zh-CN.md` for all v2 capabilities and CLI commands.
- **Tests**: Added automated CSS class coverage guard preventing unstyled class regressions.

## [2.0.1] - 2026-12-26

### Fixed
- **Cross-Environment Path Resolution**: `TelemetryStore`, `AutoPilotStore`, `SkillHubSync`, `optimizer`, `server/index.ts`, and `cli/index.ts` now honor `GEMINI_HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `XDG_CONFIG_HOME`, and custom `vaultRoot` with zero leakage to default `$HOME`.
- **Windows Cross-Drive Sync Fallback**: `SkillHubSync` falls back to safe recursive copy if Windows junction/symlink creation fails.
- **Live Optimizer Mounting**: `app_apply_optimization` now persists non-invasive overrides in `SkillMounter` and updates `skills.json` immediately so Antigravity loads the compressed description and updates token budget without mutating source files.
- **Security Regex Hardening**: Fixed `\b` boundary bug in `rm -rf ~` / `rm -rf /` `SECURITY_HIGH` pattern when followed by backticks/quotes/punctuation.
- **DetailDrawer Key Reset**: Keyed `DetailDrawer` by `canonicalId` to prevent stale diff/optimize state when switching skills.
- **Tests**: Added 10-environment cross-machine E2E test matrix (`tests/cross-env-matrix.test.ts`, 50 total tests).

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
