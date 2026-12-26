# Skill Bridge Auto-Discovery Rule

When the user asks for a specialized workflow, tool, framework, or domain task (e.g., video editing, UI/mobile frameworks, financial analysis, testing/QA, security, deployment, documents/slides, bio/science) and no currently active skill covers it:

1. Call `search_skills` on `skill-bridge` with 2–4 concise keywords (English keywords preferred; Chinese intent queries also work).
2. If a strong match is returned (and not blocked by `SECURITY_HIGH`), call `load_skill_now` with its `skillId` to borrow and follow it in this turn with zero permanent context cost.
3. Skip calling `skill-bridge` for casual chat, trivial questions, or tasks already covered by an active skill.
