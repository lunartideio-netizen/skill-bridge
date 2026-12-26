---
name: skill-bridge
description: >-
  Discover, search, audit, and mount skills across Claude Code, Codex, Cursor,
  Windsurf, OpenCode, Gemini CLI, and Antigravity without bloating context
  budget. Use when the user asks to find a skill from another AI tool, borrow
  an external skill on demand, check skill conflicts or security risks, switch
  skill presets, or open the Skill Bridge management panel.
---

# Skill Bridge

Use the `skill-bridge` MCP server to work with skills across all local AI coding tools without duplicating files or overloading the Antigravity context window.

## Recommended Flows

1. **Open interactive panel**: Call `open_skill_hub({})` when the user wants to browse, toggle, audit, or govern skills visually.
2. **Zero-budget on-demand borrowing**: When the user asks for a capability that is not currently active in this session, call `search_skills({ query })` to locate matching skills across Claude Code, Codex, Cursor, Windsurf, OpenCode, Gemini CLI, and `.agents`, then call `load_skill_now({ skillId })` to read and follow it immediately without modifying global config.
3. **Persistent mounting & presets**: When the user explicitly asks to keep a skill active across turns/sessions, call `toggle_skills({ scope, enableIds })` or `apply_preset({ presetId })`. External skills stay read-only and are mounted cleanly via `skills.json` `inherits`.
4. **Static health & security audit**: Call `audit_skills({})` to report token budget usage, duplicate/conflicting descriptions, priority shadowing, missing CLI dependencies, and security risks (`SECURITY_HIGH` skills must never be auto-enabled).

## Safety Rules

- Never enable skills flagged with `SECURITY_HIGH` without explicit user confirmation.
- Vault archival and rollback are strictly UI-only actions; guide the user to the Vault tab in `open_skill_hub({})` instead of manually moving `~/.gemini/config/skills/`.
