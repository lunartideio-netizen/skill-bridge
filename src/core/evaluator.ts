import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import type {
  EvalArmMetrics,
  EvalEnvironmentStatus,
  EvalMode,
  EvalRoutingCase,
  EvalRunReport,
  EvalSkillResult,
  EvalVerdict,
  SkillRecord,
  TokenProbeRecord,
} from './types.js';
import { safeAtomicWrite, safeReadJsonWithBackup, withFileLock } from './fs-safe.js';
import { estimateTokens } from './parser.js';
import { prepareWorkspaceLocalCopy } from './adapter.js';

export interface AgyRunnerInput {
  prompt: string;
  cwd: string;
  disableSkills?: boolean;
  probeOnly?: boolean;
  effort?: 'low' | 'medium' | 'high';
  model?: string;
  timeoutMs?: number;
}

export type AgyRunnerFn = (input: AgyRunnerInput) => Promise<EvalArmMetrics>;

export interface EvaluatorOptions {
  dataDir: string;
  adaptedRoot: string;
  runner?: AgyRunnerFn;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'when', 'use', 'this', 'skill', 'that', 'from',
  'your', 'into', 'user', 'asks', 'about', 'want', 'wants', 'help', 'tools',
  'tool', 'agent', 'based', 'using', 'used', 'work', 'file', 'files', 'code',
]);

const VALID_EVAL_MODES = new Set<EvalMode>(['l2-sim', 'l2-llm', 'l3-ab']);
const MAX_SAVED_EVAL_RUNS = 50;

let cachedEnvStatus: { value: EvalEnvironmentStatus; checkedAt: number } | null = null;

function extractKeyTerms(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const ascii = text.toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) ?? [];
  for (const w of ascii) {
    if (!STOPWORDS.has(w) && !seen.has(w)) {
      seen.add(w);
      out.push(w);
    }
  }
  const cjk = text.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjk) {
    for (let i = 0; i < run.length - 1; i++) {
      const bg = run.slice(i, i + 2);
      if (!seen.has(bg)) {
        seen.add(bg);
        out.push(bg);
      }
    }
  }
  return out;
}

function isWindowsBatchScript(binPath: string): boolean {
  if (process.platform !== 'win32') return false;
  const lower = binPath.toLowerCase();
  return lower.endsWith('.cmd') || lower.endsWith('.bat');
}

function escapeWinCmdArg(arg: string): string {
  // Safely quote argument for Windows cmd.exe (escapes % and " and strips newlines)
  const clean = arg.replace(/[\r\n]+/g, ' ').replace(/%/g, '%%').replace(/"/g, '\\"');
  return `"${clean}"`;
}

export function probeEvalEnvironment(force = false): EvalEnvironmentStatus {
  const now = Date.now();
  if (!force && cachedEnvStatus && now - cachedEnvStatus.checkedAt < 60_000) {
    return cachedEnvStatus.value;
  }

  const pathEnv = process.env['PATH'] ?? '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const binNames =
    process.platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy.bat'] : ['agy'];

  const candidates: string[] = [];
  for (const d of dirs) {
    for (const b of binNames) candidates.push(path.join(d, b));
  }
  for (const b of binNames) {
    candidates.push(path.join(os.homedir(), '.local', 'bin', b));
  }

  let result: EvalEnvironmentStatus = { agyAvailable: false, agyPath: null, agyVersion: null };
  for (const bin of candidates) {
    try {
      const st = fs.statSync(bin);
      if (!st.isFile()) continue;
      fs.accessSync(bin, fs.constants.X_OK);
      let version: string | null = null;
      try {
        const useShell = isWindowsBatchScript(bin);
        version = execFileSync(useShell ? escapeWinCmdArg(bin) : bin, ['--version'], {
          encoding: 'utf8',
          timeout: 3000,
          shell: useShell,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
      } catch {
        version = 'unknown';
      }
      result = { agyAvailable: true, agyPath: bin, agyVersion: version };
      break;
    } catch {
      // keep searching
    }
  }

  cachedEnvStatus = { value: result, checkedAt: now };
  return result;
}

function readFirstTurnContextFromTranscript(conversationId: string): {
  uncachedInput: number;
  cacheRead: number;
} | null {
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(conversationId)) return null;
  const transcriptPath = path.join(
    os.homedir(),
    '.gemini',
    'antigravity-cli',
    'brain',
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl',
  );
  if (!fs.existsSync(transcriptPath)) return null;
  try {
    const lines = fs.readFileSync(transcriptPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      const step = JSON.parse(line) as Record<string, unknown>;
      if (step['source'] === 'MODEL' && typeof step['input_tokens'] === 'number') {
        return {
          uncachedInput: Number(step['input_tokens']) || 0,
          cacheRead: Number(step['cache_read_tokens'] ?? 0) || 0,
        };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function extractMetricsFromObj(obj: Record<string, unknown>, fallbackDurationMs: number) {
  const textCandidate =
    obj['response'] ?? obj['result'] ?? obj['text'] ?? obj['content'] ?? obj['output'];
  const outputText = typeof textCandidate === 'string' ? textCandidate : null;
  const durationMs =
    typeof obj['duration_seconds'] === 'number' && obj['duration_seconds'] > 0
      ? Math.round(obj['duration_seconds'] * 1000)
      : fallbackDurationMs;
  const numTurns = Math.max(1, Number(obj['num_turns'] ?? 1) || 1);
  const conversationId = typeof obj['conversation_id'] === 'string' ? obj['conversation_id'] : null;
  const usage = (obj['usage'] ?? obj['stats'] ?? obj['tokens']) as Record<string, unknown> | undefined;

  let uncachedInputTokens = 0;
  let cacheReadTokens = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;

  if (usage && typeof usage === 'object') {
    uncachedInputTokens =
      Number(usage['input_tokens'] ?? usage['inputTokens'] ?? usage['promptTokens'] ?? 0) || 0;
    cacheReadTokens =
      Number(usage['cache_read_tokens'] ?? usage['cacheReadTokens'] ?? usage['cachedTokens'] ?? 0) || 0;
    outputTokens =
      Number(usage['output_tokens'] ?? usage['outputTokens'] ?? usage['completionTokens'] ?? 0) || 0;

    // True single-turn prompt context size = uncached input + cache_read!
    // If multi-turn occurred, recover exact Turn 1 context from transcript or normalize by numTurns.
    if (numTurns > 1) {
      const turn1 = conversationId ? readFirstTurnContextFromTranscript(conversationId) : null;
      if (turn1) {
        uncachedInputTokens = turn1.uncachedInput;
        cacheReadTokens = turn1.cacheRead;
        inputTokens = turn1.uncachedInput + turn1.cacheRead;
      } else {
        inputTokens = Math.round((uncachedInputTokens + cacheReadTokens) / numTurns);
      }
    } else {
      inputTokens = uncachedInputTokens + cacheReadTokens;
    }

    const rawTotal = Number(usage['total_tokens'] ?? usage['totalTokens'] ?? 0) || 0;
    totalTokens = Math.max(rawTotal, inputTokens + outputTokens);
  }
  const status = typeof obj['status'] === 'string' ? obj['status'] : null;
  return {
    outputText,
    durationMs,
    inputTokens,
    uncachedInputTokens,
    cacheReadTokens,
    numTurns,
    outputTokens,
    totalTokens,
    status,
  };
}

/**
 * Parses output from `agy --output-format json` (tolerant of JSON, NDJSON stream,
 * non-JSON prefix lines, or raw text).
 */
export function parseAgyJsonOutput(stdout: string, durationMs: number, exitCode: number): EvalArmMetrics {
  const trimmed = stdout.trim();
  let outputText = trimmed;
  let finalDurationMs = durationMs;
  let inputTokens = 0;
  let uncachedInputTokens = 0;
  let cacheReadTokens = 0;
  let numTurns = 1;
  let outputTokens = 0;
  let totalTokens = 0;
  let parsedOk = false;
  let error: string | undefined;

  // Try direct JSON first
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const ex = extractMetricsFromObj(obj, durationMs);
      if (ex.outputText !== null) outputText = ex.outputText;
      finalDurationMs = ex.durationMs;
      inputTokens = ex.inputTokens;
      uncachedInputTokens = ex.uncachedInputTokens;
      cacheReadTokens = ex.cacheReadTokens;
      numTurns = ex.numTurns;
      outputTokens = ex.outputTokens;
      totalTokens = ex.totalTokens;
      if (ex.status && ex.status !== 'SUCCESS') {
        error = `agy status: ${ex.status}`;
      }
      parsedOk = true;
    } catch {
      // fall through to line-by-line scan
    }
  }

  // Fallback: scan lines from bottom up for NDJSON or prefixed JSON object
  if (!parsedOk) {
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      const lt = line.trim();
      if (!lt.startsWith('{') || !lt.endsWith('}')) continue;
      try {
        const obj = JSON.parse(lt) as Record<string, unknown>;
        const ex = extractMetricsFromObj(obj, durationMs);
        if (ex.outputText !== null) outputText = ex.outputText;
        finalDurationMs = ex.durationMs;
        inputTokens = ex.inputTokens;
        uncachedInputTokens = ex.uncachedInputTokens;
        cacheReadTokens = ex.cacheReadTokens;
        numTurns = ex.numTurns;
        outputTokens = ex.outputTokens;
        totalTokens = ex.totalTokens;
        if (ex.status && ex.status !== 'SUCCESS') {
          error = `agy status: ${ex.status}`;
        }
        break;
      } catch {
        // continue
      }
    }
  }

  if (totalTokens === 0 && outputText) {
    outputTokens = estimateTokens(outputText);
    totalTokens = inputTokens + outputTokens;
  }

  return {
    outputText,
    durationMs: finalDurationMs,
    inputTokens,
    uncachedInputTokens,
    cacheReadTokens,
    numTurns,
    outputTokens,
    totalTokens,
    exitCode,
    ...(error ? { error } : {}),
  };
}

/**
 * Safely extracts the first valid JSON array from LLM output without greedy cross-bracket overmatch.
 */
function extractJsonArraySafe(text: string): Array<string | null> {
  for (let start = text.indexOf('['); start !== -1; start = text.indexOf('[', start + 1)) {
    let depth = 0;
    let inStr = false;
    let escape = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (escape) escape = false;
        else if (ch === '\\') escape = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === '[') depth++;
        else if (ch === ']') {
          depth--;
          if (depth === 0) {
            const candidate = text.slice(start, i + 1);
            try {
              const parsed = JSON.parse(candidate);
              if (Array.isArray(parsed)) {
                return parsed.map((v) => (typeof v === 'string' ? v : null));
              }
            } catch {
              // keep trying next '['
            }
            break;
          }
        }
      }
    }
  }
  return [];
}

export function createDefaultAgyRunner(agyPath: string): AgyRunnerFn {
  return (input: AgyRunnerInput) =>
    new Promise<EvalArmMetrics>((resolve) => {
      const started = Date.now();
      const timeoutMs = input.timeoutMs ?? 45000;
      const args = [
        '--output-format',
        'json',
        '--print-timeout',
        `${Math.max(15, Math.floor(timeoutMs / 1000))}s`,
      ];
      if (!input.probeOnly) {
        args.push('--mode', 'plan');
      }
      if (input.disableSkills) {
        args.push('--disable-slash-commands');
      } else {
        args.push('--add-dir', input.cwd);
      }
      if (input.effort) {
        args.push('--effort', input.effort);
      }
      if (input.model) {
        args.push('--model', input.model);
      }
      args.push(`-p=${input.prompt}`);

      const useWinShell = isWindowsBatchScript(agyPath);
      const execBin = useWinShell ? escapeWinCmdArg(agyPath) : agyPath;
      const execArgs = useWinShell ? args.map(escapeWinCmdArg) : args;

      const child = execFile(
        execBin,
        execArgs,
        {
          cwd: input.cwd,
          timeout: timeoutMs + 3000,
          maxBuffer: 4 * 1024 * 1024,
          shell: useWinShell,
        },
        (err, stdout, stderr) => {
          const durationMs = Date.now() - started;
          const exitCode =
            err && typeof (err as { code?: unknown }).code === 'number'
              ? Number((err as { code: number }).code)
              : err
                ? 1
                : 0;
          const parsed = parseAgyJsonOutput(stdout || '', durationMs, exitCode);
          if (err) {
            parsed.error = (stderr || err.message || 'agy execution failed').trim().slice(0, 400);
          }
          resolve(parsed);
        },
      );
      child.stdin?.end();
    });
}

function scorePromptAgainstSkill(promptTerms: Set<string>, skill: SkillRecord): number {
  if (promptTerms.size === 0) return 0;
  const nameTerms = new Set(extractKeyTerms(skill.name));
  const descTerms = new Set(extractKeyTerms(`${skill.description} ${skill.headings.join(' ')}`));

  let hits = 0;
  for (const t of promptTerms) {
    if (nameTerms.has(t)) hits += 2.2;
    else if (descTerms.has(t)) hits += 1.0;
  }
  return hits / Math.max(1, Math.sqrt(promptTerms.size * Math.max(2, nameTerms.size + descTerms.size * 0.5)));
}

export function runL2RoutingSimulation(
  target: SkillRecord,
  corpus: SkillRecord[],
): EvalSkillResult {
  const targetTerms = extractKeyTerms(`${target.name} ${target.description}`);
  const headTerms = extractKeyTerms(target.headings.join(' '));

  const competitors: Array<{ skill: SkillRecord; overlapScore: number }> = [];
  const targetSet = new Set(targetTerms);
  for (const other of corpus) {
    if (other.canonicalId === target.canonicalId) continue;
    const otherTerms = extractKeyTerms(`${other.name} ${other.description}`);
    if (otherTerms.length === 0) continue;
    let shared = 0;
    for (const t of otherTerms) {
      if (targetSet.has(t)) shared++;
    }
    const jaccard = shared / Math.max(1, targetSet.size + otherTerms.length - shared);
    if (jaccard > 0.08) {
      competitors.push({ skill: other, overlapScore: Math.round(jaccard * 100) / 100 });
    }
  }
  competitors.sort((a, b) => b.overlapScore - a.overlapScore);
  const topCompetitors = competitors.slice(0, 3);

  const casesToRun: Array<{ kind: 'positive' | 'negative' | 'confuser'; prompt: string; expected: boolean }> = [
    {
      kind: 'positive',
      prompt: `Please help me with ${target.name.replace(/[-_]/g, ' ')}: ${targetTerms.slice(0, 4).join(' ')}`,
      expected: true,
    },
    {
      kind: 'positive',
      prompt: `I need a workflow to ${target.description.slice(0, 90)}`,
      expected: true,
    },
    {
      kind: 'positive',
      prompt: headTerms.length > 0
        ? `Guide me through ${headTerms.slice(0, 4).join(' ')} for ${target.category}`
        : `Run best practices for ${targetTerms.slice(0, 5).join(' ')}`,
      expected: true,
    },
    {
      kind: 'negative',
      prompt: 'Translate this short greeting sentence from French into Spanish',
      expected: false,
    },
    {
      kind: 'negative',
      prompt: 'Calculate the monthly mortgage payment for a 30-year fixed loan',
      expected: false,
    },
    {
      kind: 'negative',
      prompt: 'Write a haiku about autumn leaves falling on a quiet lake',
      expected: false,
    },
  ];

  for (const comp of topCompetitors.slice(0, 2)) {
    casesToRun.push({
      kind: 'confuser',
      prompt: `Help me specifically with ${comp.skill.name.replace(/[-_]/g, ' ')}: ${comp.skill.description.slice(0, 80)}`,
      expected: false,
    });
  }

  const poolMap = new Map<string, SkillRecord>();
  poolMap.set(target.canonicalId, target);
  for (const c of topCompetitors) poolMap.set(c.skill.canonicalId, c.skill);
  for (const s of corpus) {
    if (poolMap.size >= 60) break;
    if (s.enabledGlobal || s.enabledWorkspace) poolMap.set(s.canonicalId, s);
  }
  const pool = Array.from(poolMap.values());

  const TRIGGER_THRESHOLD = 0.28;
  let tp = 0;
  let fp = 0;
  let fn = 0;
  const routingCases: EvalRoutingCase[] = [];

  for (const tc of casesToRun) {
    const pTerms = new Set(extractKeyTerms(tc.prompt));
    let bestSkill: SkillRecord | null = null;
    let bestScore = 0;
    let targetScore = 0;

    for (const cand of pool) {
      const sc = scorePromptAgainstSkill(pTerms, cand);
      if (cand.canonicalId === target.canonicalId) targetScore = sc;
      if (sc > bestScore) {
        bestScore = sc;
        bestSkill = cand;
      }
    }

    const actualTrigger =
      bestSkill?.canonicalId === target.canonicalId && targetScore >= TRIGGER_THRESHOLD;

    if (tc.expected && actualTrigger) tp++;
    else if (!tc.expected && actualTrigger) fp++;
    else if (tc.expected && !actualTrigger) fn++;

    routingCases.push({
      kind: tc.kind,
      prompt: tc.prompt,
      expectedTrigger: tc.expected,
      actualTrigger,
      topMatchedName: bestScore >= TRIGGER_THRESHOLD ? (bestSkill?.name ?? null) : null,
      score: Math.round(targetScore * 100) / 100,
    });
  }

  const precision = tp + fp === 0 ? 1 : Math.round((tp / (tp + fp)) * 100) / 100;
  const recall = tp + fn === 0 ? 0 : Math.round((tp / (tp + fn)) * 100) / 100;
  const f1 =
    precision + recall === 0
      ? 0
      : Math.round(((2 * precision * recall) / (precision + recall)) * 100) / 100;

  let verdict: EvalVerdict = 'recommended';
  if (f1 < 0.5 || target.parseError) {
    verdict = 'negative-impact';
  } else if (f1 < 0.8 || topCompetitors.some((c) => c.overlapScore >= 0.45)) {
    verdict = 'needs-tuning';
  }

  const summary =
    `L2 Routing Sim: F1=${Math.round(f1 * 100)}% (P=${Math.round(precision * 100)}%, R=${Math.round(recall * 100)}%). ` +
    (topCompetitors.length > 0
      ? `Closest competitor: ${topCompetitors[0]!.skill.name} (${Math.round(topCompetitors[0]!.overlapScore * 100)}% overlap).`
      : 'Clean trigger separation with no close competitors.');

  return {
    skillId: target.canonicalId,
    skillName: target.name,
    sources: Array.from(new Set(target.sourceRefs.map((r) => r.tool))),
    mode: 'l2-sim',
    verdict,
    summary,
    precision,
    recall,
    f1,
    routingCases,
    topCompetitors: topCompetitors.map((c) => ({
      skillId: c.skill.canonicalId,
      name: c.skill.name,
      overlapScore: c.overlapScore,
    })),
  };
}

function heuristicQualityScore(output: string, target: SkillRecord): number {
  if (!output.trim()) return 0;
  let score = 4.0;
  if (output.length >= 180) score += 1.5;
  if (/^#{1,3}\s+|^\d+\.\s+|^-\s+/m.test(output)) score += 1.0;
  if (/```/.test(output)) score += 1.0;
  const skillTerms = extractKeyTerms(`${target.name} ${target.description} ${target.headings.join(' ')}`);
  const outL = output.toLowerCase();
  let matched = 0;
  for (const t of skillTerms.slice(0, 12)) {
    if (outL.includes(t)) matched++;
  }
  score += Math.min(2.5, matched * 0.4);
  return Math.min(10, Math.round(score * 10) / 10);
}

/**
 * L3 End-to-End A/B Ablation:
 * Uses a completely isolated temporary adaptedRoot so it NEVER races with SkillMounter.
 */
export async function runL3AbAblation(params: {
  target: SkillRecord;
  runner: AgyRunnerFn;
  customPrompt?: string;
  model?: string;
  timeoutMs?: number;
}): Promise<EvalSkillResult> {
  const { target, runner } = params;
  const taskPrompt =
    params.customPrompt?.trim() ||
    `Provide a concrete, step-by-step execution plan for this task: ${target.description}`;

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-eval-ab-'));
  const wsOff = path.join(tmpBase, 'arm-off');
  const wsOn = path.join(tmpBase, 'arm-on');
  const wsCacheRoot = path.join(wsOn, '.agents', '.skill-bridge-cache');

  try {
    fs.mkdirSync(path.join(wsOff, '.git'), { recursive: true });
    fs.mkdirSync(path.join(wsOn, '.git'), { recursive: true });

    const mounted = prepareWorkspaceLocalCopy(target, wsCacheRoot);
    const agentsDir = path.join(wsOn, '.agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.writeFileSync(
      path.join(agentsDir, 'skills.json'),
      JSON.stringify(
        {
          entries: [
            {
              path: '.agents/.skill-bridge-cache',
              include_only: [path.basename(mounted.mountPath)],
            },
          ],
        },
        null,
        2,
      ),
      'utf8',
    );

    const armOff = await runner({
      prompt: taskPrompt,
      cwd: wsOff,
      disableSkills: true,
      model: params.model,
      timeoutMs: params.timeoutMs,
    });

    const armOn = await runner({
      prompt: taskPrompt,
      cwd: wsOn,
      disableSkills: false,
      model: params.model,
      timeoutMs: params.timeoutMs,
    });

    const qualityScoreOff = armOff.exitCode === 0 ? heuristicQualityScore(armOff.outputText, target) : 0;
    const qualityScoreOn = armOn.exitCode === 0 ? heuristicQualityScore(armOn.outputText, target) : 0;
    const qualityDelta = Math.round((qualityScoreOn - qualityScoreOff) * 10) / 10;
    const tokenDelta = armOn.totalTokens - armOff.totalTokens;
    const durationDeltaMs = armOn.durationMs - armOff.durationMs;

    let verdict: EvalVerdict = 'needs-tuning';
    let judgeNotes = '';

    if (armOn.exitCode !== 0) {
      verdict = 'negative-impact';
      judgeNotes = `ON arm failed (exit ${armOn.exitCode}): ${armOn.error ?? 'unknown error'}`;
    } else if (armOff.exitCode !== 0) {
      // Never falsely declare "recommended" when baseline OFF failed!
      verdict = 'needs-tuning';
      judgeNotes = `Baseline OFF arm failed (exit ${armOff.exitCode}: ${armOff.error ?? 'unknown'}); rerun to get a valid A/B comparison.`;
    } else if (qualityDelta >= 0.8) {
      verdict = 'recommended';
      judgeNotes = `ON arm improved specificity/structure by +${qualityDelta} pts (Δtokens: ${tokenDelta >= 0 ? '+' : ''}${tokenDelta}).`;
    } else if (qualityDelta < 0 || (qualityDelta < 0.3 && tokenDelta > 1200)) {
      verdict = 'negative-impact';
      judgeNotes = `No meaningful gain (Δquality: ${qualityDelta}) with Δtokens ${tokenDelta >= 0 ? '+' : ''}${tokenDelta}. Consider disabling.`;
    } else {
      verdict = 'needs-tuning';
      judgeNotes = `Marginal change (Δquality: ${qualityDelta >= 0 ? '+' : ''}${qualityDelta}, Δtokens: ${tokenDelta >= 0 ? '+' : ''}${tokenDelta}). Tighten SKILL.md instructions for clearer lift.`;
    }

    return {
      skillId: target.canonicalId,
      skillName: target.name,
      sources: Array.from(new Set(target.sourceRefs.map((r) => r.tool))),
      mode: 'l3-ab',
      verdict,
      summary: `L3 A/B: OFF ${qualityScoreOff}/10 → ON ${qualityScoreOn}/10 (Δ${qualityDelta >= 0 ? '+' : ''}${qualityDelta}), Δtokens ${tokenDelta >= 0 ? '+' : ''}${tokenDelta}`,
      taskPrompt,
      armOff: { ...armOff, outputText: armOff.outputText.slice(0, 1200) },
      armOn: { ...armOn, outputText: armOn.outputText.slice(0, 1200) },
      qualityScoreOff,
      qualityScoreOn,
      qualityDelta,
      tokenDelta,
      durationDeltaMs,
      judgeNotes,
    };
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

export class SkillEvaluator {
  private readonly evalDir: string;
  private readonly lockPath: string;
  private readonly customRunner?: AgyRunnerFn;

  constructor(options: EvaluatorOptions) {
    this.evalDir = path.join(path.resolve(options.dataDir), 'eval-runs');
    this.lockPath = path.join(path.resolve(options.dataDir), 'eval.lock');
    this.customRunner = options.runner;
  }

  probeEnv(force = false): EvalEnvironmentStatus {
    return probeEvalEnvironment(force);
  }

  async runEval(params: {
    mode: EvalMode;
    skillIds: string[];
    allSkills: SkillRecord[];
    customPrompt?: string;
    model?: string;
    timeoutMs?: number;
  }): Promise<EvalRunReport> {
    if (!VALID_EVAL_MODES.has(params.mode)) {
      throw new Error(`Invalid evaluation mode: "${String(params.mode)}". Expected l2-sim, l2-llm, or l3-ab.`);
    }
    if (params.skillIds.length === 0) {
      throw new Error('Select at least 1 skill to evaluate.');
    }
    if (params.mode === 'l2-sim' && params.skillIds.length > 20) {
      throw new Error('CPU guard: l2-sim is capped at 20 skills per run.');
    }
    if (params.mode !== 'l2-sim' && params.skillIds.length > 3) {
      throw new Error('Quota guard: live L2/L3 evaluation is capped at 3 skills per run.');
    }

    const byId = new Map(params.allSkills.map((s) => [s.canonicalId, s]));
    const targets = params.skillIds
      .map((id) => byId.get(id))
      .filter((s): s is SkillRecord => Boolean(s));

    if (targets.length === 0) {
      throw new Error('None of the requested skillIds were found.');
    }

    let runner: AgyRunnerFn | null = this.customRunner ?? null;
    if (params.mode !== 'l2-sim' && !runner) {
      const env = this.probeEnv();
      if (!env.agyAvailable || !env.agyPath) {
        throw new Error(
          'agy CLI was not found in PATH. Use L2 Routing Simulation (zero-quota) or install agy CLI for live L3 A/B evaluation.',
        );
      }
      runner = createDefaultAgyRunner(env.agyPath);
    }

    const results: EvalSkillResult[] = [];
    for (const target of targets) {
      if (params.mode === 'l2-sim') {
        results.push(runL2RoutingSimulation(target, params.allSkills));
      } else if (params.mode === 'l3-ab') {
        results.push(
          await runL3AbAblation({
            target,
            runner: runner!,
            customPrompt: params.customPrompt,
            model: params.model,
            timeoutMs: params.timeoutMs,
          }),
        );
      } else {
        // l2-llm: balanced sample preserving positive + negative + confuser cases!
        const sim = runL2RoutingSimulation(target, params.allSkills);
        const allCases = sim.routingCases ?? [];
        const positives = allCases.filter((c) => c.kind === 'positive').slice(0, 2);
        const negatives = allCases.filter((c) => c.kind === 'negative').slice(0, 1);
        const confusers = allCases.filter((c) => c.kind === 'confuser').slice(0, 1);
        const promptList = [...positives, ...negatives, ...confusers];

        const candidates = [
          { name: target.name, desc: target.description.slice(0, 120) },
          ...(sim.topCompetitors ?? []).map((c) => {
            const s = byId.get(c.skillId);
            return { name: c.name, desc: (s?.description ?? '').slice(0, 120) };
          }),
        ];
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-eval-l2-'));
        try {
          fs.mkdirSync(path.join(tmpDir, '.git'), { recursive: true });
          const judgePrompt =
            `You are a strict skill router. Given these skills:\n` +
            candidates.map((c) => `- ${c.name}: ${c.desc}`).join('\n') +
            `\n\nFor each numbered user prompt below, reply ONLY with a JSON array of chosen skill names (or null if none apply):\n` +
            promptList.map((p, idx) => `${idx + 1}. ${p.prompt}`).join('\n');

          const arm = await runner!({
            prompt: judgePrompt,
            cwd: tmpDir,
            disableSkills: true,
            model: params.model,
            timeoutMs: params.timeoutMs,
          });

          const picks = extractJsonArraySafe(arm.outputText);
          let tp = 0;
          let fp = 0;
          let fn = 0;
          const updatedCases: EvalRoutingCase[] = promptList.map((c, idx) => {
            const picked = picks[idx] ?? null;
            const actual = typeof picked === 'string' && picked.toLowerCase() === target.name.toLowerCase();
            if (c.expectedTrigger && actual) tp++;
            else if (!c.expectedTrigger && actual) fp++;
            else if (c.expectedTrigger && !actual) fn++;
            return { ...c, actualTrigger: actual, topMatchedName: picked };
          });

          const precision = tp + fp === 0 ? 1 : Math.round((tp / (tp + fp)) * 100) / 100;
          const recall = tp + fn === 0 ? 0 : Math.round((tp / (tp + fn)) * 100) / 100;
          const f1 = precision + recall === 0 ? 0 : Math.round(((2 * precision * recall) / (precision + recall)) * 100) / 100;
          const verdict: EvalVerdict =
            arm.exitCode !== 0 || f1 < 0.5 ? 'negative-impact' : f1 < 0.8 ? 'needs-tuning' : 'recommended';

          results.push({
            ...sim,
            mode: 'l2-llm',
            verdict,
            precision,
            recall,
            f1,
            routingCases: updatedCases,
            summary: `L2 Live LLM Routing: F1=${Math.round(f1 * 100)}% (${arm.durationMs}ms, ~${arm.totalTokens} tokens)`,
            judgeNotes: arm.error,
          });
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }
    }

    const report: EvalRunReport = {
      runId: `eval-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      createdAt: new Date().toISOString(),
      mode: params.mode,
      model: params.model,
      results,
    };

    await withFileLock(this.lockPath, () => {
      fs.mkdirSync(this.evalDir, { recursive: true });
      safeAtomicWrite(
        path.join(this.evalDir, `${report.runId}.json`),
        JSON.stringify(report, null, 2) + '\n',
      );
      // Enforce retention cap so eval-runs/ never grows unbounded
      const files = fs
        .readdirSync(this.evalDir)
        .filter((f) => f.endsWith('.json'))
        .sort();
      while (files.length > MAX_SAVED_EVAL_RUNS) {
        const oldest = files.shift();
        if (oldest) {
          try { fs.unlinkSync(path.join(this.evalDir, oldest)); } catch { /* ignore */ }
        }
      }
    });

    return report;
  }

  listHistory(limit = 20): EvalRunReport[] {
    if (!fs.existsSync(this.evalDir)) return [];
    const files = fs
      .readdirSync(this.evalDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse()
      .slice(0, limit * 2);

    const reports: EvalRunReport[] = [];
    for (const f of files) {
      if (reports.length >= limit) break;
      try {
        const parsed = JSON.parse(
          fs.readFileSync(path.join(this.evalDir, f), 'utf8'),
        ) as EvalRunReport;
        if (parsed?.runId && Array.isArray(parsed.results)) {
          reports.push(parsed);
        }
      } catch {
        // skip corrupted file
      }
    }
    reports.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return reports.slice(0, limit);
  }

  async deleteRun(runId: string): Promise<boolean> {
    const safeId = path.basename(runId);
    const filePath = path.join(this.evalDir, `${safeId}.json`);
    return withFileLock(this.lockPath, () => {
      if (!fs.existsSync(filePath)) return false;
      fs.unlinkSync(filePath);
      return true;
    });
  }

  private getProbesFilePath(): string {
    return path.join(path.dirname(this.evalDir), 'token-probes.json');
  }

  private getProbesBackupDir(): string {
    return path.join(path.dirname(this.evalDir), 'backups');
  }

  private isValidProbeRecord(r: TokenProbeRecord): boolean {
    if (!r || typeof r !== 'object') return false;
    if (r.error) return false;
    if (!Number.isFinite(r.inputTokens) || r.inputTokens <= 0) return false;
    // Purge legacy pre-v2.2 partial-cache outliers (where cache_read_tokens wasn't added to input_tokens)
    if (r.cacheReadTokens === undefined && r.inputTokens < 5000 && !this.customRunner) {
      return false;
    }
    return true;
  }

  listTokenProbes(limit = 10): TokenProbeRecord[] {
    const p = this.getProbesFilePath();
    const arr = safeReadJsonWithBackup<TokenProbeRecord[]>(p, {
      backupDir: this.getProbesBackupDir(),
      fallback: () => [],
      validate: (v): v is TokenProbeRecord[] => Array.isArray(v),
    });
    const cleaned = arr.filter((r) => this.isValidProbeRecord(r));
    if (cleaned.length !== arr.length && fs.existsSync(p)) {
      try {
        safeAtomicWrite(p, JSON.stringify(cleaned, null, 2) + '\n', {
          backupDir: this.getProbesBackupDir(),
          maxBackups: 5,
        });
      } catch {
        // ignore heal write error
      }
    }
    return cleaned.slice(0, limit);
  }

  async clearTokenProbes(measuredAt?: string): Promise<TokenProbeRecord[]> {
    return withFileLock(this.lockPath, () => {
      const p = this.getProbesFilePath();
      const prev = this.listTokenProbes(50);
      const next = measuredAt ? prev.filter((r) => r.measuredAt !== measuredAt) : [];
      safeAtomicWrite(p, JSON.stringify(next, null, 2) + '\n', {
        backupDir: this.getProbesBackupDir(),
        maxBackups: 5,
      });
      return next.slice(0, 10);
    });
  }

  /**
   * Measures ground-truth Antigravity session context tokens (`input_tokens + cache_read_tokens`)
   * using a clean 1-turn `agy -p` probe, rejecting failed or anomalous CLI outputs before saving.
   */
  async measureRealInputTokens(params: {
    label: string;
    activeSkillCount: number;
    estimatedSkillTokens: number;
  }): Promise<TokenProbeRecord> {
    let runner: AgyRunnerFn | null = this.customRunner ?? null;
    const isRealCli = !runner;
    if (!runner) {
      const env = this.probeEnv();
      if (!env.agyAvailable || !env.agyPath) {
        throw new Error('agy CLI not found in PATH; install agy CLI to run live token measurements.');
      }
      runner = createDefaultAgyRunner(env.agyPath);
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-tok-probe-'));
    try {
      fs.mkdirSync(path.join(tmpDir, '.git'), { recursive: true });
      const res = await runner({
        prompt: 'Reply with the single word OK.',
        cwd: tmpDir,
        disableSkills: false,
        probeOnly: true,
        effort: 'low',
        timeoutMs: 30000,
      });

      // Hard anomaly gate: never persist failed, zero, or partial CLI responses!
      if (res.exitCode !== 0 || res.error) {
        throw new Error(`Token probe failed: ${res.error || `exit code ${res.exitCode}`}`);
      }
      if (!Number.isFinite(res.inputTokens) || res.inputTokens <= 0) {
        throw new Error('Token probe returned 0 input_tokens (invalid CLI output); rejected.');
      }
      if (isRealCli && res.inputTokens < 2500) {
        throw new Error(
          `Anomalous token reading (${res.inputTokens} < 2500 baseline floor); rejected to protect history.`,
        );
      }

      const record: TokenProbeRecord = {
        measuredAt: new Date().toISOString(),
        label: params.label,
        inputTokens: res.inputTokens,
        uncachedInputTokens: res.uncachedInputTokens ?? res.inputTokens,
        cacheReadTokens: res.cacheReadTokens ?? 0,
        numTurns: res.numTurns ?? 1,
        outputTokens: res.outputTokens,
        totalTokens: res.totalTokens,
        durationMs: res.durationMs,
        activeSkillCount: params.activeSkillCount,
        estimatedSkillTokens: params.estimatedSkillTokens,
      };

      await withFileLock(this.lockPath, () => {
        const prev = this.listTokenProbes(15);
        const next = [record, ...prev].slice(0, 15);
        safeAtomicWrite(this.getProbesFilePath(), JSON.stringify(next, null, 2) + '\n', {
          backupDir: this.getProbesBackupDir(),
          maxBackups: 5,
        });
      });

      return record;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}
