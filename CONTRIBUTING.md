# Contributing & Release Checklist

## Local Development

```bash
npm install
npm run build
npm test
node scripts/install.mjs
agy plugin validate ~/.gemini/config/plugins/skill-bridge
```

## Pre-Release Checklist (Publishing to GitHub)

1. **Initialize Git & verify clean tree**:
   ```bash
   git init -b main
   git status   # verify node_modules/ and dist/ are ignored by .gitignore
   ```
2. **Replace `<your-username>`** in `README.md` and `README.zh-CN.md` with your GitHub username/org, and optionally add `author`, `homepage`, and `repository` URLs to `plugin.json`.
3. **Add 2 screenshots** (e.g. `docs/preview-studio.png` and `docs/preview-vault.png`) showing the responsive Liquid Glass UI and the real `input_tokens` drop before/after Vault archiving.
4. **Push to GitHub and verify green 9-job CI matrix** (`ubuntu-latest` / `macos-latest` / `windows-latest` × Node `18` / `20` / `22`).
5. **Tag and publish `v1.0.0`**:
   ```bash
   git tag v1.0.0
   git push origin main --tags
   ```
   GitHub Actions `.github/workflows/release.yml` automatically builds and attaches `skill-bridge-v1.0.0.tar.gz` and `skill-bridge-v1.0.0.zip`.
6. **Add GitHub Topics** on the repository page: `antigravity-plugins`, `antigravity-plugin`, `agy-plugin`, `mcp`, `ai-agents`, `claude-code`, `cursor`, `codex`.
