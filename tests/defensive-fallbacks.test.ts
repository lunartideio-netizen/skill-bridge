import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAgyJsonOutput, SkillEvaluator } from '../src/core/evaluator.js';
import { safeAtomicWrite, safeReadJsonWithBackup } from '../src/core/fs-safe.js';
import { SkillMounter } from '../src/core/mounter.js';
import { SkillHubSync } from '../src/core/hub-sync.js';
import { discoverSkills } from '../src/core/discovery.js';
import { SkillBridgeService, handleToolCall } from '../src/server/tools.js';

const tempDirs: string[] = [];
function mkTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeSkill(dir: string, name: string, desc: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  fs.writeFileSync(file, `---\nname: ${name}\ndescription: ${desc}\n---\n\n# ${name}\nRun.\n`, 'utf8');
  return file;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('Defensive Fallbacks & Data Integrity Guards', () => {
  it('1. Prompt Cache Normalization: adds cache_read_tokens to uncached input_tokens and normalizes multi-turn', () => {
    const warmCacheJson = JSON.stringify({
      status: 'SUCCESS',
      response: 'OK',
      duration_seconds: 6.5,
      num_turns: 1,
      usage: {
        input_tokens: 2089,
        cache_read_tokens: 21183,
        output_tokens: 39,
        total_tokens: 2128,
      },
    });
    const parsed = parseAgyJsonOutput(warmCacheJson, 6500, 0);
    expect(parsed.inputTokens).toBe(23272);
    expect(parsed.uncachedInputTokens).toBe(2089);
    expect(parsed.cacheReadTokens).toBe(21183);

    const multiTurnJson = JSON.stringify({
      status: 'SUCCESS',
      response: 'OK',
      num_turns: 2,
      usage: {
        input_tokens: 22000,
        cache_read_tokens: 18000,
        output_tokens: 100,
      },
    });
    const multi = parseAgyJsonOutput(multiTurnJson, 5000, 0);
    expect(multi.inputTokens).toBe(20000);
  });

  it('2. Token Probe Gate: rejects failed/0-token probes, purges legacy partial-cache outliers, and supports clear', async () => {
    const dataDir = mkTemp('sb-def-probe-');
    let shouldFail = true;
    const ev = new SkillEvaluator({
      dataDir,
      adaptedRoot: path.join(dataDir, 'adapted'),
      runner: async () =>
        shouldFail
          ? { outputText: '', durationMs: 100, inputTokens: 0, outputTokens: 0, totalTokens: 0, exitCode: 1, error: 'crash' }
          : {
              outputText: 'OK',
              durationMs: 3200,
              inputTokens: 20139,
              uncachedInputTokens: 2089,
              cacheReadTokens: 18050,
              numTurns: 1,
              outputTokens: 20,
              totalTokens: 20159,
              exitCode: 0,
            },
    });

    // Failed probe MUST throw and NOT pollute history
    await expect(
      ev.measureRealInputTokens({ label: 'bad', activeSkillCount: 1, estimatedSkillTokens: 50 }),
    ).rejects.toThrow(/failed/i);
    expect(ev.listTokenProbes().length).toBe(0);

    // Valid probe succeeds
    shouldFail = false;
    const ok = await ev.measureRealInputTokens({ label: 'good', activeSkillCount: 1, estimatedSkillTokens: 50 });
    expect(ok.inputTokens).toBe(20139);
    expect(ev.listTokenProbes().length).toBe(1);

    // Legacy partial-cache outlier (<5000 without cacheReadTokens) is auto-purged by non-custom evaluator
    const probesPath = path.join(dataDir, 'token-probes.json');
    fs.writeFileSync(
      probesPath,
      JSON.stringify([
        ok,
        {
          measuredAt: '2026-12-26T13:34:50.599Z',
          label: 'Active 1 skills',
          inputTokens: 2089,
          outputTokens: 39,
          totalTokens: 2128,
          durationMs: 6531,
          activeSkillCount: 1,
          estimatedSkillTokens: 124,
        },
      ]),
    );
    const prodEv = new SkillEvaluator({ dataDir, adaptedRoot: path.join(dataDir, 'adapted') });
    const cleaned = prodEv.listTokenProbes();
    expect(cleaned.length).toBe(1);
    expect(cleaned[0]!.inputTokens).toBe(20139);

    // Clear history works
    await prodEv.clearTokenProbes();
    expect(prodEv.listTokenProbes()).toEqual([]);
  });

  it('3. Corrupted JSON Auto-Recovery: quarantines broken file and restores latest valid .bak', () => {
    const dir = mkTemp('sb-def-bak-');
    const file = path.join(dir, 'state.json');
    const backupDir = path.join(dir, 'backups');

    safeAtomicWrite(file, JSON.stringify({ hello: 'v1' }), { backupDir });
    // Second write rotates v1 into backups/state.json.*.bak
    safeAtomicWrite(file, JSON.stringify({ hello: 'v2' }), { backupDir });
    // Simulate power-loss truncation
    fs.writeFileSync(file, '{"hello": "corrupt-eof', 'utf8');

    const recovered = safeReadJsonWithBackup<{ hello: string }>(file, {
      backupDir,
      fallback: () => ({ hello: 'empty' }),
    });
    expect(recovered.hello).toBe('v1');
    // Corrupt file was quarantined
    expect(fs.readdirSync(dir).some((f) => f.includes('.corrupt-'))).toBe(true);
    // Restored file is valid JSON again
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).hello).toBe('v1');
  });

  it('4. Mounter Self-Healing: preserves descriptionOverrides across mutations & prunes deleted ghost mounts', async () => {
    const home = mkTemp('sb-def-mnt-');
    const dataDir = path.join(home, '.gemini', 'skill-bridge-data');
    const extDir = path.join(home, '.claude', 'skills', 'ephemeral-skill');
    writeSkill(extDir, 'ephemeral-skill', 'Original verbose description');

    const mounter = new SkillMounter({ dataDir, homeDir: home, env: {} });
    const scan = discoverSkills({ homeDir: home, includeHeuristic: false, includeWsl: false });
    const sk = scan.skills[0]!;

    await mounter.setDescriptionOverride({
      skill: sk,
      description: 'Short crisp override',
      scope: 'global',
    });
    // Subsequent preset mutation MUST NOT wipe descriptionOverrides!
    await mounter.savePreset({
      id: 'p1',
      name: 'KeepOverride',
      description: '',
      scope: 'global',
      skillIds: [sk.canonicalId],
    });
    expect(mounter.loadState().descriptionOverrides?.[sk.canonicalId]).toBe('Short crisp override');

    // Simulate external deletion of adapted/mounted directory -> reconcileGhostMounts cleans it & detaches skills.json
    const mountedEntry = mounter.getMountedEntries('global')[sk.canonicalId]!;
    fs.rmSync(mountedEntry.mountPath, { recursive: true, force: true });

    const healed = mounter.reconcileGhostMounts();
    expect(healed).toBe(true);
    expect(mounter.getActiveIds('global').size).toBe(0);
  });

  it('5. Cold-Skill GC: archives cold native-global skills into Vault while protecting externally symlinked ones', async () => {
    const home = mkTemp('sb-def-cold-');
    const nativeDir = path.join(home, '.agents', 'skills');
    const coldArchivable = writeSkill(path.join(nativeDir, 'old-solo'), 'old-solo', 'Old solo native');
    const coldSharedDir = path.join(nativeDir, 'old-shared');
    const coldShared = writeSkill(coldSharedDir, 'old-shared', 'Old shared native');

    const oldDate = new Date(Date.now() - 50 * 24 * 60 * 60 * 1000);
    for (const p of [coldArchivable, path.dirname(coldArchivable), coldShared, coldSharedDir]) {
      fs.utimesSync(p, oldDate, oldDate);
    }

    // External Claude symlink pointing to old-shared
    const claudeDir = path.join(home, '.claude', 'skills');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.symlinkSync(coldSharedDir, path.join(claudeDir, 'old-shared'), process.platform === 'win32' ? 'junction' : 'dir');

    const svc = new SkillBridgeService({
      dataDir: path.join(home, '.gemini', 'skill-bridge-data'),
      homeDir: home,
      env: {},
    });
    const { scan } = svc.getScan(undefined, true);
    const res = await handleToolCall(svc, 'app_demote_cold_skills', {
      skillIds: scan.skills.map((s) => s.canonicalId),
      scope: 'global',
    });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent as { nativeArchived: number; protectedNames: string[] };
    expect(sc.nativeArchived).toBe(1);
    expect(sc.protectedNames).toContain('old-shared');
    expect(fs.existsSync(path.join(nativeDir, 'old-solo'))).toBe(false);
    expect(fs.existsSync(path.join(claudeDir, 'old-shared', 'SKILL.md'))).toBe(true);
    svc.watcher.close();
  });

  it('6. Hub Sync Hardening: blocks 302 Redirect-SSRF, rejects HTML login pages, and prunes dangling sync records', async () => {
    const home = mkTemp('sb-def-hub-');
    const hub = new SkillHubSync(home, {});

    // Mock 302 redirect to localhost SSRF
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () =>
      new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8080/admin' } }),
    );
    await expect(hub.previewRemoteSkill('https://github.com/org/repo/blob/main/SKILL.md')).rejects.toThrow(
      /HTTPS|blocked/i,
    );

    // Mock HTTP 200 HTML page masquerading as SKILL.md
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () =>
      new Response('<!DOCTYPE html><html><body>Sign in</body></html>', { status: 200 }),
    );
    await expect(hub.previewRemoteSkill('https://raw.githubusercontent.com/org/repo/main/SKILL.md')).rejects.toThrow(
      /HTML webpage/i,
    );

    // Dangling sync record auto-prune
    const installed = hub.installPreviewedSkill({
      sourceUrl: 'https://raw.githubusercontent.com/org/repo/main/SKILL.md',
      suggestedName: 'prune-me',
      description: 'Test',
      content: '---\nname: prune-me\ndescription: Test\n---\nBody\n',
      contentHash: 'abc',
      estimatedTokens: 10,
      permissions: ['read'],
      issues: [],
      blockedHighRisk: false,
    });
    const scan = discoverSkills({ homeDir: home, includeHeuristic: false, includeWsl: false });
    const sk = scan.skills.find((s) => s.canonicalPath === fs.realpathSync(installed.skillFile))!;
    const syncRes = hub.syncSkillToTools(sk, ['claude'], 'copy');
    expect(hub.loadState().syncRecords.length).toBe(1);

    // User manually deletes ~/.claude/skills/prune-me
    fs.rmSync(syncRes.synced[0]!.targetPath, { recursive: true, force: true });
    expect(hub.loadState().syncRecords.length).toBe(0);
  });
});
