---
name: skill-bridge
description: >-
  Cross-AI skill discovery, on-demand borrowing, conflict/security audit,
  presets, bidirectional sync, and vault governance across Claude Code, Codex,
  Cursor, Windsurf, OpenCode, Gemini CLI, and Antigravity.
---

# Skill Bridge

- UI dashboard: `open_skill_hub({})`
- On-demand borrow (0 budget): `search_skills({ query })` -> `load_skill_now({ skillId })`
- Persistent mount / preset: `toggle_skills({ scope, enableIds })` / `apply_preset({ presetId })`
- Static audit: `audit_skills({})`
- Never auto-enable `SECURITY_HIGH` skills; Vault & Sync mutations stay UI-only.
