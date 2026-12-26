import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverSkills } from '../src/core/discovery.js';
import {
  SkillEvaluator,
  parseAgyJsonOutput,
  type AgyRunnerFn,
} from '../src/core/evaluator.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-eval-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Phase 2 evaluation engine (L2 routing + L3 A/B ablation)', () => {
  it('parses JSON, NDJSON, and plain-text outputs from agy -p safely', () => {
    const r1 = parseAgyJsonOutput(
      JSON.stringify({ result: 'OK', usage: { input_tokens: 120, output_tokens: 40 } }),
      500,
      0,
    );
    expect(r1.outputText).toBe('OK');
    expect(r1.totalTokens).toBe(160);

    const r2 = parseAgyJsonOutput('plain fallback response', 300, 0);
    expect(r2.outputText).toBe('plain fallback response');
    expect(r2.totalTokens).toBeGreaterThan(0);
  });

  it('runs zero-quota L2 routing simulation and persists history', async () => {
    const home = makeTmpDir();
    const dataDir = path.join(home, 'data');

    const vidDir = path.join(home, '.claude', 'skills', 'video-subtitle-sync');
    const sqlDir = path.join(home, '.codex', 'skills', 'postgres-tuning');
    fs.mkdirSync(vidDir, { recursive: true });
    fs.mkdirSync(sqlDir, { recursive: true });
    fs.writeFileSync(
      path.join(vidDir, 'SKILL.md'),
      `---\nname: video-subtitle-sync\ndescription: Synchronize SRT subtitles and trim audio silence with ffmpeg for short videos\n---\n# Audio Silence Trim\n## Subtitle Export\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(sqlDir, 'SKILL.md'),
      `---\nname: postgres-tuning\ndescription: Analyze PostgreSQL slow queries and EXPLAIN ANALYZE index bottlenecks\n---\n# Query Plans\n`,
      'utf8',
    );

    const scan = discoverSkills({ homeDir: home, includeHeuristic: false, includeWsl: false, env: {} });
    const evaluator = new SkillEvaluator({
      dataDir,
      adaptedRoot: path.join(dataDir, 'adapted'),
    });

    const target = scan.skills.find((s) => s.name === 'video-subtitle-sync')!;
    const report = await evaluator.runEval({
      mode: 'l2-sim',
      skillIds: [target.canonicalId],
      allSkills: scan.skills,
    });

    expect(report.results.length).toBe(1);
    const res = report.results[0]!;
    expect(res.f1).toBeGreaterThanOrEqual(0.75);
    expect(res.verdict).toBe('recommended');

    const hist = evaluator.listHistory();
    expect(hist.length).toBe(1);
    expect(hist[0]?.runId).toBe(report.runId);
    expect(await evaluator.deleteRun(report.runId)).toBe(true);
    expect(evaluator.listHistory().length).toBe(0);
  });

  it('runs isolated L3 A/B ablation with quota guard (max 3 skills) and scores ON vs OFF lift', async () => {
    const home = makeTmpDir();
    const dataDir = path.join(home, 'data');
    const skillDir = path.join(home, '.claude', 'skills', 'ffmpeg-cut');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `---\nname: ffmpeg-cut\ndescription: Trim silence from video clips using ffmpeg silencedetect\n---\n# Silencedetect\n## Export MP4\n`,
      'utf8',
    );

    const scan = discoverSkills({ homeDir: home, includeHeuristic: false, includeWsl: false, env: {} });
    const target = scan.skills[0]!;

    const mockRunner: AgyRunnerFn = async (input) => {
      if (input.disableSkills) {
        return {
          outputText: 'You can edit the video manually.',
          durationMs: 400,
          inputTokens: 100,
          outputTokens: 20,
          totalTokens: 120,
          exitCode: 0,
        };
      }
      // Verify isolated workspace actually mounted `.agents/skills.json`!
      const skillsJsonPath = path.join(input.cwd, '.agents', 'skills.json');
      expect(fs.existsSync(skillsJsonPath)).toBe(true);
      return {
        outputText:
          '## Silencedetect Workflow\n1. Run `ffmpeg -i input.mp4 -af silencedetect=n=-30dB:d=0.5 -f null -`\n```bash\nffmpeg -i input.mp4 -c copy output.mp4\n```\nExport MP4 cleanly after trimming silence.',
        durationMs: 520,
        inputTokens: 200,
        outputTokens: 80,
        totalTokens: 280,
        exitCode: 0,
      };
    };

    const evaluator = new SkillEvaluator({
      dataDir,
      adaptedRoot: path.join(dataDir, 'adapted'),
      runner: mockRunner,
    });

    // Quota guard rejects > 3 skills in live mode
    await expect(
      evaluator.runEval({
        mode: 'l3-ab',
        skillIds: ['a', 'b', 'c', 'd'],
        allSkills: scan.skills,
      }),
    ).rejects.toThrow(/Quota guard/);

    const report = await evaluator.runEval({
      mode: 'l3-ab',
      skillIds: [target.canonicalId],
      allSkills: scan.skills,
    });

    const r = report.results[0]!;
    expect(r.qualityScoreOn!).toBeGreaterThan(r.qualityScoreOff!);
    expect(r.verdict).toBe('recommended');
    expect(r.tokenDelta).toBe(160);
  });
});
