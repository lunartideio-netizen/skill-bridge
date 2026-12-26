import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseSkillFile } from '../src/core/parser.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-parser-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('multi-format skill parser', () => {
  it('parses standard SKILL.md with folded >- description and extracts headings', () => {
    const dir = makeTmpDir();
    const skillDir = path.join(dir, 'video-cut');
    fs.mkdirSync(skillDir);
    const file = path.join(skillDir, 'SKILL.md');
    fs.writeFileSync(
      file,
      `---
name: video-cut
description: >-
  Automatically trim silence and
  generate captions for short videos.
---

# Video Cut Workflow
## Step 1: Analyze audio
\`\`\`bash
# not a heading
ffmpeg -i input.mp4
\`\`\`
## Step 2: Export
`,
      'utf8',
    );

    const parsed = parseSkillFile(file, 'skill-md');
    expect(parsed.parseError).toBeNull();
    expect(parsed.name).toBe('video-cut');
    expect(parsed.description).toBe('Automatically trim silence and generate captions for short videos.');
    expect(parsed.missingFrontmatter).toBe(false);
    expect(parsed.headings).toEqual(['Video Cut Workflow', 'Step 1: Analyze audio', 'Step 2: Export']);
    expect(parsed.estimatedTokens).toBeGreaterThan(5);
  });

  it('handles Claude SKILL.md without frontmatter gracefully', () => {
    const dir = makeTmpDir();
    const skillDir = path.join(dir, 'quick-lint');
    fs.mkdirSync(skillDir);
    const file = path.join(skillDir, 'SKILL.md');
    fs.writeFileSync(
      file,
      `# Quick Lint\n\nRun eslint and fix import ordering automatically.\n`,
      'utf8',
    );

    const parsed = parseSkillFile(file, 'skill-md');
    expect(parsed.parseError).toBeNull();
    expect(parsed.name).toBe('quick-lint');
    expect(parsed.description).toContain('Run eslint');
    expect(parsed.missingFrontmatter).toBe(true);
  });

  it('parses Cursor .mdc and Gemini .toml command files', () => {
    const dir = makeTmpDir();
    const mdc = path.join(dir, 'react-rules.mdc');
    fs.writeFileSync(
      mdc,
      `---
description: React component standards
globs: **/*.tsx
alwaysApply: false
---
Always use functional components.
`,
      'utf8',
    );
    const r1 = parseSkillFile(mdc, 'cursor-mdc');
    expect(r1.parseError).toBeNull();
    expect(r1.name).toBe('react-rules');
    expect(r1.description).toBe('React component standards');

    const toml = path.join(dir, 'commit.toml');
    fs.writeFileSync(
      toml,
      `description = "Generate a conventional commit message"\nprompt = """\nReview git diff and commit {{args}}.\n"""\n`,
      'utf8',
    );
    const r2 = parseSkillFile(toml, 'gemini-toml');
    expect(r2.parseError).toBeNull();
    expect(r2.name).toBe('commit');
    expect(r2.description).toBe('Generate a conventional commit message');
    expect(r2.body).toContain('{{args}}');
  });

  it('isolates broken frontmatter and binary files without crashing', () => {
    const dir = makeTmpDir();
    const bad = path.join(dir, 'broken.md');
    fs.writeFileSync(bad, '---\nname: broken\ndescription: oops no close', 'utf8');
    const r1 = parseSkillFile(bad, 'claude-command');
    expect(r1.parseError).toContain('Unclosed');

    const bin = path.join(dir, 'fake.md');
    fs.writeFileSync(bin, Buffer.from([0x00, 0x01, 0x02, 0xff]));
    const r2 = parseSkillFile(bin, 'claude-command');
    expect(r2.parseError).toContain('Binary');
  });
});
