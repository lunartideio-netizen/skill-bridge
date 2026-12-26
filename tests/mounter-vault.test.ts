import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { discoverSkills } from '../src/core/discovery.js';
import { SkillMounter } from '../src/core/mounter.js';
import { planVaultMigration, applyVaultMigration, rollbackVaultBatch } from '../src/core/vault.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-mnt-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('non-invasive mounter & independent vault', () => {
  it('preserves existing complex user skills.json via inherits and cleanly detaches', async () => {
    const home = makeTmpDir();
    const dataDir = path.join(home, 'plugin-data');
    const configDir = path.join(home, '.gemini', 'config');
    fs.mkdirSync(configDir, { recursive: true });

    // Team/user hand-crafted skills.json
    const userSkillsJsonPath = path.join(configDir, 'skills.json');
    const originalUserConfig = {
      inherits: [{ path: '/team/shared/skills.json', exclude: ['legacy-bot'] }],
      entries: [{ path: '~/my-team-skills', exclude: ['wip'] }],
    };
    fs.writeFileSync(userSkillsJsonPath, JSON.stringify(originalUserConfig, null, 2), 'utf8');

    // External Claude skill
    const claudeSkillDir = path.join(home, '.claude', 'skills', 'video-pro');
    fs.mkdirSync(claudeSkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeSkillDir, 'SKILL.md'),
      `---\nname: video-pro\ndescription: Pro video workflow\n---\n# Video Pro\n`,
      'utf8',
    );

    const scan = discoverSkills({ homeDir: home, includeHeuristic: false, includeWsl: false, env: {} });
    const mounter = new SkillMounter({ dataDir, homeDir: home, env: {} });

    const res = await mounter.setSkillsMounted({
      skills: scan.skills,
      enableIds: [scan.skills[0]!.canonicalId],
      scope: 'global',
    });

    expect(res.mountedCount).toBe(1);
    const updatedUserJson = JSON.parse(fs.readFileSync(userSkillsJsonPath, 'utf8'));
    // Original entries & inherits remain intact
    expect(updatedUserJson.entries).toEqual(originalUserConfig.entries);
    expect(updatedUserJson.inherits[0]).toEqual(originalUserConfig.inherits[0]);
    expect(updatedUserJson.inherits.length).toBe(2);

    // Child managed file has exact include_only
    const childJson = JSON.parse(fs.readFileSync(updatedUserJson.inherits[1].path, 'utf8'));
    expect(childJson.entries[0].include_only).toEqual(['video-pro']);

    // Preset save & apply
    await mounter.savePreset({
      id: 'video-mode',
      name: 'Video Mode',
      description: 'Video editing preset',
      scope: 'global',
      skillIds: [scan.skills[0]!.canonicalId],
    });
    const applied = await mounter.applyPreset({ presetId: 'video-mode', skills: scan.skills });
    expect(applied.mountedCount).toBe(1);

    // Detach cleanly restores user's original skills.json structure
    const detached = await mounter.detachScope('global');
    expect(detached.detached).toBe(true);
    const afterDetach = JSON.parse(fs.readFileSync(userSkillsJsonPath, 'utf8'));
    expect(afterDetach).toEqual(originalUserConfig);
  });

  it('archives ~/.gemini/config/skills into plugin-independent vault and restores even via standalone restore.mjs', async () => {
    const home = makeTmpDir();
    const entityDir = path.join(home, '.gemini', 'antigravity', 'skills', 'real-skill');
    const configSkillsDir = path.join(home, '.gemini', 'config', 'skills');
    fs.mkdirSync(entityDir, { recursive: true });
    fs.writeFileSync(path.join(entityDir, 'SKILL.md'), `---\nname: real-skill\ndescription: Real\n---\n`, 'utf8');

    fs.mkdirSync(configSkillsDir, { recursive: true });
    // 1 symlink + 1 real dir inside ~/.gemini/config/skills
    fs.symlinkSync(entityDir, path.join(configSkillsDir, 'real-skill'));
    const localDir = path.join(configSkillsDir, 'local-only');
    fs.mkdirSync(localDir);
    fs.writeFileSync(path.join(localDir, 'SKILL.md'), `---\nname: local-only\ndescription: Local\n---\n`, 'utf8');

    const plan = planVaultMigration({ homeDir: home, env: {} });
    expect(plan.totalCount).toBe(2);
    expect(plan.symlinkCount).toBe(1);
    expect(plan.directoryCount).toBe(1);

    const { manifest, restoreScriptPath } = await applyVaultMigration({ homeDir: home, env: {} });
    expect(manifest.items.length).toBe(2);
    // Entry layer is now clean, while the real entity directory is untouched!
    expect(fs.readdirSync(configSkillsDir)).toEqual([]);
    expect(fs.existsSync(path.join(entityDir, 'SKILL.md'))).toBe(true);

    // Simulate plugin uninstalled: run standalone restore.mjs directly with node!
    const out = execFileSync(process.execPath, [restoreScriptPath], { encoding: 'utf8' });
    const parsedOut = JSON.parse(out);
    expect(parsedOut.restored).toBe(2);
    expect(fs.lstatSync(path.join(configSkillsDir, 'real-skill')).isSymbolicLink()).toBe(true);
    expect(path.resolve(fs.readlinkSync(path.join(configSkillsDir, 'real-skill')))).toBe(
      path.resolve(entityDir),
    );
    expect(fs.existsSync(path.join(configSkillsDir, 'local-only', 'SKILL.md'))).toBe(true);

    // Also test programmatic rollback on a fresh migration
    const m2 = await applyVaultMigration({ homeDir: home, env: {} });
    const rb = await rollbackVaultBatch(m2.manifest.batchId, { homeDir: home, env: {} });
    expect(rb.restored).toBe(2);
  });

  it('tracks ~/.agents/skills as native global load and protects entries referenced by external AI symlinks', async () => {
    const home = makeTmpDir();
    const entityA = path.join(home, '.gemini', 'antigravity', 'skills', 'shared-novelist');
    const entityB = path.join(home, '.gemini', 'antigravity', 'skills', 'unused-skill');
    fs.mkdirSync(entityA, { recursive: true });
    fs.mkdirSync(entityB, { recursive: true });
    fs.writeFileSync(path.join(entityA, 'SKILL.md'), `---\nname: shared-novelist\ndescription: Shared skill\n---\n`, 'utf8');
    fs.writeFileSync(path.join(entityB, 'SKILL.md'), `---\nname: unused-skill\ndescription: Unused skill\n---\n`, 'utf8');

    const agentsSkills = path.join(home, '.agents', 'skills');
    fs.mkdirSync(agentsSkills, { recursive: true });
    fs.symlinkSync(entityA, path.join(agentsSkills, 'shared-novelist'));
    fs.symlinkSync(entityB, path.join(agentsSkills, 'unused-skill'));

    // External Claude symlink points into ~/.agents/skills/shared-novelist -> MUST be protected!
    const claudeSkills = path.join(home, '.claude', 'skills');
    fs.mkdirSync(claudeSkills, { recursive: true });
    fs.symlinkSync('../../.agents/skills/shared-novelist', path.join(claudeSkills, 'shared-novelist'));

    const scanBefore = discoverSkills({ homeDir: home, includeHeuristic: false, includeWsl: false, env: {} });
    expect(scanBefore.skills.every((s) => s.enabledGlobal)).toBe(true);

    const plan = planVaultMigration({ homeDir: home, env: {} });
    expect(plan.totalCount).toBe(2);
    expect(plan.protectedCount).toBe(1);
    expect(plan.archivableCount).toBe(1);

    const res = await applyVaultMigration({ homeDir: home, env: {} });
    expect(res.archivedCount).toBe(1);
    expect(res.protectedSkipped.length).toBe(1);
    expect(res.protectedSkipped[0]?.name).toBe('shared-novelist');

    // External Claude symlink must still resolve cleanly without breaking!
    expect(fs.existsSync(path.join(claudeSkills, 'shared-novelist', 'SKILL.md'))).toBe(true);
    // Unused skill was archived out of ~/.agents/skills
    expect(fs.existsSync(path.join(agentsSkills, 'unused-skill'))).toBe(false);

    // Rollback restores unused-skill cleanly back to ~/.agents/skills
    const rb = await rollbackVaultBatch(res.manifest.batchId, { homeDir: home, env: {} });
    expect(rb.restored).toBe(1);
    expect(fs.existsSync(path.join(agentsSkills, 'unused-skill', 'SKILL.md'))).toBe(true);
  });
});
