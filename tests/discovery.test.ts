import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverSkills, searchSkills, recommendForWorkspace } from '../src/core/discovery.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-disc-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    try {
      // Restore permissions before deleting if chmod 000 was tested
      fs.chmodSync(path.join(d, '.claude', 'skills', 'locked-dir'), 0o755);
    } catch {
      // ignore
    }
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('cross-AI discovery engine (persona matrix)', () => {
  it('Persona 1 (Blank machine): 0 external tools, zero errors', () => {
    const home = makeTmpDir();
    const res = discoverSkills({
      homeDir: home,
      includeHeuristic: true,
      includeWsl: false,
      env: {},
    });
    expect(res.skills).toEqual([]);
    expect(res.diagnostics.brokenSymlinks).toEqual([]);
    expect(res.diagnostics.parseErrors).toEqual([]);
  });

  it('Persona 2 (Heavy symlink graph): merges multi-hop symlinks and survives ELOOP + dangling links', () => {
    const home = makeTmpDir();
    const realSkillDir = path.join(home, '.gemini', 'antigravity', 'skills', 'chinese-novelist');
    fs.mkdirSync(realSkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(realSkillDir, 'SKILL.md'),
      `---\nname: chinese-novelist\ndescription: Write Chinese web fiction chapters\n---\n# Novelist\n`,
      'utf8',
    );

    // .agents -> antigravity
    const agentsDir = path.join(home, '.agents', 'skills');
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.symlinkSync(realSkillDir, path.join(agentsDir, 'chinese-novelist'));

    // .claude -> relative ../../.agents/skills/chinese-novelist
    const claudeDir = path.join(home, '.claude', 'skills');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.symlinkSync('../../.agents/skills/chinese-novelist', path.join(claudeDir, 'chinese-novelist'));

    // Broken symlink + symlink loop
    fs.symlinkSync('/nonexistent/path/ghost', path.join(claudeDir, 'ghost-skill'));
    const loopA = path.join(claudeDir, 'loop-a');
    const loopB = path.join(claudeDir, 'loop-b');
    fs.symlinkSync(loopB, loopA);
    fs.symlinkSync(loopA, loopB);

    const res = discoverSkills({
      homeDir: home,
      includeHeuristic: false,
      includeWsl: false,
      env: {},
    });

    expect(res.skills.length).toBe(1);
    const s = res.skills[0]!;
    expect(s.name).toBe('chinese-novelist');
    expect(s.sourceRefs.length).toBe(3);
    expect(res.diagnostics.brokenSymlinks.length).toBeGreaterThanOrEqual(1);
    expect(res.diagnostics.skippedPaths.some((p) => p.reason === 'eloop')).toBe(true);
  });

  it('Persona 3 (Nested plugins, cursor-skills, heuristic unknown tool & noise blacklist)', () => {
    const home = makeTmpDir();

    // Hidden inside ~/.claude/plugins/pkg/skills/foo/SKILL.md
    const pluginSkill = path.join(home, '.claude', 'plugins', 'my-pkg', 'skills', 'foo-helper');
    fs.mkdirSync(pluginSkill, { recursive: true });
    fs.writeFileSync(
      path.join(pluginSkill, 'SKILL.md'),
      `---\nname: foo-helper\ndescription: Nested plugin skill\n---\n# Foo\n`,
      'utf8',
    );

    // Hidden inside ~/.cursor/skills-cursor/bar/skill.md (lowercase!)
    const cursorSkill = path.join(home, '.cursor', 'skills-cursor', 'bar-tool');
    fs.mkdirSync(cursorSkill, { recursive: true });
    fs.writeFileSync(
      path.join(cursorSkill, 'skill.md'),
      `---\nname: bar-tool\ndescription: Cursor built-in skill\n---\n# Bar\n`,
      'utf8',
    );

    // Unknown future AI tool ~/.future-ai/skills/magic/SKILL.md
    const futureSkill = path.join(home, '.future-ai', 'skills', 'magic-gen');
    fs.mkdirSync(futureSkill, { recursive: true });
    fs.writeFileSync(
      path.join(futureSkill, 'SKILL.md'),
      `---\nname: magic-gen\ndescription: Future AI skill\n---\n# Magic\n`,
      'utf8',
    );

    // Noise inside blacklisted ~/.codex/plugins/backups/old/SKILL.md (should be skipped!)
    const noiseSkill = path.join(home, '.codex', 'plugins', 'backups', 'old');
    fs.mkdirSync(noiseSkill, { recursive: true });
    fs.writeFileSync(path.join(noiseSkill, 'SKILL.md'), `---\nname: old\ndescription: noise\n---\n`, 'utf8');

    const res = discoverSkills({
      homeDir: home,
      includeHeuristic: true,
      includeWsl: false,
      env: {},
    });

    const names = res.skills.map((s) => s.name).sort();
    expect(names).toEqual(['bar-tool', 'foo-helper', 'magic-gen']);
    expect(res.skills.find((s) => s.name === 'magic-gen')?.sourceRefs[0]?.tool).toBe('discovered:future-ai');
  });

  it('Persona 4 (5-level priority shadowing + workspace ancestor walk + fuzzy search & recommendation)', () => {
    const home = makeTmpDir();
    const repo = path.join(home, 'workspace', 'my-app');
    const subDir = path.join(repo, 'packages', 'web');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(
      path.join(subDir, 'package.json'),
      JSON.stringify({ dependencies: { react: '^19.0.0', tailwindcss: '^4.0.0' } }),
      'utf8',
    );

    // Global native skill named "deploy"
    const globalDeploy = path.join(home, '.gemini', 'config', 'skills', 'deploy');
    fs.mkdirSync(globalDeploy, { recursive: true });
    fs.writeFileSync(
      path.join(globalDeploy, 'SKILL.md'),
      `---\nname: deploy\ndescription: Global deploy\n---\n`,
      'utf8',
    );

    // Claude skill also named "deploy" -> should be shadowed by global native!
    const claudeDeploy = path.join(home, '.claude', 'skills', 'deploy');
    fs.mkdirSync(claudeDeploy, { recursive: true });
    fs.writeFileSync(
      path.join(claudeDeploy, 'SKILL.md'),
      `---\nname: deploy\ndescription: Claude deploy\n---\n`,
      'utf8',
    );

    // Workspace repo root .cursor/skills/react-expert
    const wsReact = path.join(repo, '.cursor', 'skills', 'react-expert');
    fs.mkdirSync(wsReact, { recursive: true });
    fs.writeFileSync(
      path.join(wsReact, 'SKILL.md'),
      `---\nname: react-expert\ndescription: Build fast React and Tailwind components\n---\n# React Performance\n`,
      'utf8',
    );

    const res = discoverSkills({
      homeDir: home,
      workspacePath: subDir,
      includeHeuristic: false,
      includeWsl: false,
      env: {},
    });

    const claudeRec = res.skills.find((s) => s.canonicalPath.includes('.claude'));
    expect(claudeRec?.shadowedBy?.level).toBe(3);

    const hits = searchSkills(res.skills, 'React performance');
    expect(hits[0]?.name).toBe('react-expert');

    const rec = recommendForWorkspace(res.skills, subDir);
    expect(rec.workspaceSignals).toContain('react');
    expect(rec.recommendedSkillIds).toContain(hits[0]!.canonicalId);
  });

  it('matches English skills using plain Chinese intent queries (e.g. 字幕 / 液态玻璃)', () => {
    const home = makeTmpDir();
    const capDir = path.join(home, '.claude', 'skills', 'embedded-captions');
    const glassDir = path.join(home, '.codex', 'skills', 'swiftui-liquid-glass');
    fs.mkdirSync(capDir, { recursive: true });
    fs.mkdirSync(glassDir, { recursive: true });
    fs.writeFileSync(
      path.join(capDir, 'SKILL.md'),
      `---\nname: embedded-captions\ndescription: Burn styled SRT subtitles and captions into short videos\n---\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(glassDir, 'SKILL.md'),
      `---\nname: swiftui-liquid-glass\ndescription: Implement macOS and iOS SwiftUI Liquid Glass UI\n---\n`,
      'utf8',
    );

    const res = discoverSkills({ homeDir: home, includeHeuristic: false, includeWsl: false, env: {} });
    expect(searchSkills(res.skills, '剪视频加字幕')[0]?.name).toBe('embedded-captions');
    expect(searchSkills(res.skills, '液态玻璃')[0]?.name).toBe('swiftui-liquid-glass');
  });
});
