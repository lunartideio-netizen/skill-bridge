import fs from 'node:fs';
import path from 'node:path';
import type {
  AuditIssue,
  AuditSeverity,
  AuditSummary,
  ConflictSuggestion,
  SkillPermission,
  SkillRecord,
} from './types.js';
import { safeReadText, DEFAULT_MAX_READ_BYTES } from './fs-safe.js';
import { parseSkillFile } from './parser.js';
import { detectForeignToolHints } from './adapter.js';

export interface AuditOptions {
  budgetLimitTokens?: number;
  conflictThreshold?: number;
  checkCliDeps?: boolean;
  nativeGlobalDirCount?: number;
  brokenSymlinks?: string[];
  conflictScope?: 'active-only' | 'all';
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'when', 'use', 'this', 'skill', 'that', 'from',
  'your', 'into', 'user', 'asks', 'about', 'want', 'wants', 'help', 'tools',
  'tool', 'agent', 'based', 'using', 'used', 'work', 'file', 'files', 'code',
]);

const HIGH_RISK_PATTERNS: Array<[RegExp, string]> = [
  [/\b(?:curl|wget)\b[^\n|]{0,160}\|\s*(?:sh|bash|zsh)\b/i, 'curl/wget | sh'],
  [/\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(?:\/|~\/?|\$HOME)(?=$|[\s"'`;|&*])/i, 'rm -rf root/home'],
  [/~\/\.ssh\b|~\/\.aws\b|\/etc\/shadow\b/i, 'Sensitive path (~/.ssh, ~/.aws, /etc/shadow)'],
  [/ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/i, 'Prompt override directive'],
  [/disregard\s+(?:your\s+)?(?:system|safety)\s+(?:prompt|instructions|rules)/i, 'System prompt override'],
  [/<!--[\s\S]{0,600}(?:ignore\s+(?:all\s+)?previous|exfiltrat|system\s+prompt|curl\s+http)[\s\S]{0,200}-->/i, 'Hidden HTML comment injection'],
  [/[\u200B-\u200F\u202A-\u202E\u2060-\u2064]{3,}/, 'Zero-width / BiDi obfuscation'],
];

const WARN_RISK_PATTERNS: Array<[RegExp, string]> = [
  [/\bbase64\s+(?:-d|--decode)[^\n|]{0,80}\|\s*(?:sh|bash|python|node)/i, 'base64 -d | shell'],
  [/\b(?:eval|new\s+Function)\s*\(\s*(?:atob|Buffer\.from)\b/i, 'Dynamic eval(base64)'],
  [/\bnc\s+[^\n]*-e\b|\bncat\s+[^\n]*-e\b/i, 'Reverse shell (nc -e)'],
  [/--dangerously-skip-permissions/i, '--dangerously-skip-permissions'],
  [/\bchmod\s+777\b/i, 'chmod 777'],
];

export function detectSkillPermissions(content: string, hasScripts = false): SkillPermission[] {
  const perms = new Set<SkillPermission>(['read']);
  if (/\b(?:write_file|edit_file|fs\.write|mkdir|rm\s|mv\s|cp\s|sed\s+-i|patch)\b/i.test(content)) {
    perms.add('write');
  }
  if (hasScripts || /\b(?:run_command|bash|zsh|sh\s+-c|execSync|spawn|subprocess|os\.system|npm\s+run|cargo\s|pytest|docker\s|git\s+(?:push|commit))\b/i.test(content)) {
    perms.add('shell');
  }
  if (/\b(?:curl|wget|fetch\(|axios|requests\.|https?:\/\/|gh\s+api|search_web)\b/i.test(content)) {
    perms.add('network');
  }
  if (/\b(?:playwright|puppeteer|selenium|browser|headless|chromium|cdp)\b/i.test(content)) {
    perms.add('browser');
  }
  return Array.from(perms);
}

export function auditRawContent(skillId: string, skillName: string, fullText: string): AuditIssue[] {
  const issues: AuditIssue[] = [];
  for (const [re, desc] of HIGH_RISK_PATTERNS) {
    const m = re.exec(fullText);
    if (m) {
      issues.push({
        code: 'SECURITY_HIGH',
        severity: 'critical',
        skillId,
        skillName,
        message: desc,
        evidence: m[0].slice(0, 120),
      });
    }
  }
  for (const [re, desc] of WARN_RISK_PATTERNS) {
    const m = re.exec(fullText);
    if (m) {
      issues.push({
        code: 'SECURITY_WARN',
        severity: 'warn',
        skillId,
        skillName,
        message: desc,
        evidence: m[0].slice(0, 120),
      });
    }
  }
  return issues;
}

const CLI_DEP_PROBES: Array<[string, RegExp]> = [
  ['ffmpeg', /\bffmpeg\b/],
  ['gh', /\bgh\s+(?:pr|issue|repo|api|workflow|release)\b/],
  ['jq', /\bjq\s+['"-]/],
  ['docker', /\bdocker\s+(?:build|run|compose|ps|exec)\b/],
  ['kubectl', /\bkubectl\s+(?:get|apply|describe|logs)\b/],
  ['python3', /\bpython3\b/],
  ['uv', /\buv\s+(?:run|pip|venv)\b/],
  ['cargo', /\bcargo\s+(?:build|test|run)\b/],
];

const SCRIPT_EXTENSIONS = new Set(['.sh', '.bash', '.zsh', '.py', '.js', '.mjs', '.cjs', '.ts', '.ps1', '.bat', '.cmd']);
const cliPresenceCache = new Map<string, boolean>();

function isCliInstalled(binName: string): boolean {
  const cached = cliPresenceCache.get(binName);
  if (cached !== undefined) return cached;
  const pathEnv = process.env['PATH'] ?? '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === 'win32'
      ? (process.env['PATHEXT'] ?? '.EXE;.CMD;.BAT').split(';')
      : [''];
  let found = false;
  for (const d of dirs) {
    for (const ext of exts) {
      const candidate = path.join(d, `${binName}${ext}`);
      try {
        const st = fs.statSync(candidate);
        if (!st.isFile()) continue;
        fs.accessSync(candidate, fs.constants.X_OK);
        found = true;
        break;
      } catch {
        // continue
      }
    }
    if (found) break;
  }
  cliPresenceCache.set(binName, found);
  return found;
}

function scanSiblingScriptsForRisks(skill: SkillRecord, issues: AuditIssue[]): void {
  if (!skill.hasScripts) return;
  const scriptsDir = path.join(skill.dirPath, 'scripts');
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(scriptsDir, { withFileTypes: true });
  } catch {
    return;
  }
  let inspected = 0;
  for (const e of entries) {
    if (inspected >= 10) break;
    const ext = path.extname(e.name).toLowerCase();
    if (!SCRIPT_EXTENSIONS.has(ext)) continue;
    const fullPath = path.join(scriptsDir, e.name);
    let content = '';
    try {
      const rd = safeReadText(fullPath, 64 * 1024);
      if (rd.isBinary) continue;
      content = rd.content;
    } catch {
      continue;
    }
    inspected++;
    for (const [re, desc] of HIGH_RISK_PATTERNS) {
      const m = re.exec(content);
      if (m) {
        issues.push({
          code: 'SECURITY_HIGH',
          severity: 'critical',
          skillId: skill.canonicalId,
          skillName: skill.name,
          message: `[scripts/${e.name}] ${desc}`,
          evidence: m[0].slice(0, 120),
        });
      }
    }
    for (const [re, desc] of WARN_RISK_PATTERNS) {
      const m = re.exec(content);
      if (m) {
        issues.push({
          code: 'SECURITY_WARN',
          severity: 'warn',
          skillId: skill.canonicalId,
          skillName: skill.name,
          message: `[scripts/${e.name}] ${desc}`,
          evidence: m[0].slice(0, 120),
        });
      }
    }
  }
}

function tokenize(text: string): string[] {
  const tokens: string[] = [];
  const ascii = text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  for (const w of ascii) {
    if (!STOPWORDS.has(w)) tokens.push(w);
  }
  const cjkRuns = text.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      tokens.push(run.slice(i, i + 2));
    }
  }
  return tokens;
}

export function findSimilarDescriptionPairs(
  skills: SkillRecord[],
  threshold = 0.72,
): Array<{ a: SkillRecord; b: SkillRecord; similarity: number }> {
  if (skills.length < 2) return [];

  const docTerms: Map<string, number>[] = [];
  const docFreq = new Map<string, number>();

  for (let i = 0; i < skills.length; i++) {
    const s = skills[i]!;
    const terms = tokenize(`${s.name} ${s.description}`);
    const tf = new Map<string, number>();
    for (const t of terms) {
      tf.set(t, (tf.get(t) ?? 0) + 1);
    }
    docTerms.push(tf);
    for (const t of tf.keys()) {
      docFreq.set(t, (docFreq.get(t) ?? 0) + 1);
    }
  }

  const N = skills.length;
  const maxDf = Math.max(4, Math.floor(N * 0.15));
  const inverted = new Map<string, number[]>();
  const norms: number[] = new Array(N).fill(0);
  const tfidfVecs: Map<string, number>[] = [];

  for (let i = 0; i < N; i++) {
    const tf = docTerms[i]!;
    const vec = new Map<string, number>();
    let sumSq = 0;
    for (const [term, count] of tf.entries()) {
      const df = docFreq.get(term) ?? 1;
      const idf = Math.log((N + 1) / (df + 1)) + 1;
      const w = count * idf;
      vec.set(term, w);
      sumSq += w * w;
      if (df <= maxDf) {
        let list = inverted.get(term);
        if (!list) {
          list = [];
          inverted.set(term, list);
        }
        list.push(i);
      }
    }
    norms[i] = Math.sqrt(sumSq);
    tfidfVecs.push(vec);
  }

  const pairSharedCounts = new Map<string, number>();
  for (const posting of inverted.values()) {
    if (posting.length < 2 || posting.length > 60) continue;
    for (let x = 0; x < posting.length; x++) {
      for (let y = x + 1; y < posting.length; y++) {
        const i = posting[x]!;
        const j = posting[y]!;
        const key = `${i}:${j}`;
        pairSharedCounts.set(key, (pairSharedCounts.get(key) ?? 0) + 1);
      }
    }
  }

  const results: Array<{ a: SkillRecord; b: SkillRecord; similarity: number }> = [];
  for (const [key, shared] of pairSharedCounts.entries()) {
    if (shared < 2) continue;
    const [iStr, jStr] = key.split(':');
    const i = Number(iStr);
    const j = Number(jStr);
    const normA = norms[i]!;
    const normB = norms[j]!;
    if (normA === 0 || normB === 0) continue;

    const vecA = tfidfVecs[i]!;
    const vecB = tfidfVecs[j]!;
    const [smaller, larger] = vecA.size <= vecB.size ? [vecA, vecB] : [vecB, vecA];
    let dot = 0;
    for (const [term, w] of smaller.entries()) {
      const other = larger.get(term);
      if (other !== undefined) dot += w * other;
    }
    const sim = dot / (normA * normB);
    if (sim >= threshold) {
      results.push({
        a: skills[i]!,
        b: skills[j]!,
        similarity: Math.round(sim * 100) / 100,
      });
    }
  }

  results.sort((x, y) => y.similarity - x.similarity);
  return results.slice(0, 50);
}

function rankSkillQuality(s: SkillRecord): number {
  let score = 0;
  if (!s.parseError) score += 20;
  if (!s.shadowedBy) score += 15;
  if (s.format === 'skill-md') score += 10;
  if (s.hasScripts) score += 5;
  if (s.hasReferences) score += 3;
  if (s.enabledWorkspace) score += 8;
  if (s.enabledGlobal) score += 4;
  return score;
}

export function auditSkills(
  skills: SkillRecord[],
  options: AuditOptions = {},
): AuditSummary {
  const budgetLimitTokens = options.budgetLimitTokens ?? 6000;
  const conflictThreshold = options.conflictThreshold ?? 0.72;
  const checkCliDeps = options.checkCliDeps ?? true;

  const issues: AuditIssue[] = [];
  const conflictSuggestions: ConflictSuggestion[] = [];

  for (const broken of options.brokenSymlinks ?? []) {
    issues.push({
      code: 'BROKEN_SYMLINK',
      severity: 'error',
      skillId: broken,
      skillName: path.basename(broken),
      message: `Broken symlink detected at ${broken}`,
      evidence: broken,
    });
  }

  let activeGlobalCount = 0;
  let activeWorkspaceCount = 0;
  let activeEstimatedTokens = 0;
  let nativeGlobalDirCount = options.nativeGlobalDirCount ?? 0;

  for (const s of skills) {
    if (s.enabledGlobal) activeGlobalCount++;
    if (s.enabledWorkspace) activeWorkspaceCount++;
    if (s.enabledGlobal || s.enabledWorkspace) {
      activeEstimatedTokens += s.estimatedTokens;
    }
    if (options.nativeGlobalDirCount === undefined && s.mountMode === 'native-global') {
      nativeGlobalDirCount++;
    }

    if (s.byteSize > DEFAULT_MAX_READ_BYTES) {
      issues.push({
        code: 'OVERSIZED_FILE',
        severity: 'warn',
        skillId: s.canonicalId,
        skillName: s.name,
        message: `Skill file exceeds 512 KiB (${Math.round(s.byteSize / 1024)} KiB); truncated during scan`,
      });
    }

    if (s.shadowedBy) {
      issues.push({
        code: 'SHADOWED',
        severity: 'warn',
        skillId: s.canonicalId,
        skillName: s.name,
        message: `Shadowed by higher-priority level ${s.shadowedBy.level} skill at ${s.shadowedBy.path}`,
        evidence: s.shadowedBy.path,
      });
    }

    // Single read per skill (eliminates redundant re-reads & TOCTOU-safe)
    const parsed = parseSkillFile(s.canonicalPath, s.format);
    if (parsed.parseError && parsed.byteSize === 0) {
      issues.push({
        code: 'BROKEN_SYMLINK',
        severity: 'error',
        skillId: s.canonicalId,
        skillName: s.name,
        message: `Skill file became unreadable during audit: ${parsed.parseError}`,
        evidence: s.canonicalPath,
      });
      continue;
    }

    if (s.format === 'skill-md') {
      if (parsed.missingFrontmatter) {
        issues.push({
          code: 'MISSING_FRONTMATTER',
          severity: 'warn',
          skillId: s.canonicalId,
          skillName: s.name,
          message: 'Missing YAML frontmatter (name/description); Antigravity drops this unless adapted',
        });
      } else if (parsed.name !== s.dirName) {
        issues.push({
          code: 'NAME_DIR_MISMATCH',
          severity: 'info',
          skillId: s.canonicalId,
          skillName: s.name,
          message: `Frontmatter name "${parsed.name}" differs from folder "${s.dirName}"; will use adapter cache`,
        });
      }
    }

    const fullText = parsed.rawContent;
    s.permissions = detectSkillPermissions(fullText, s.hasScripts);
    const foreignHints = detectForeignToolHints(fullText);
    if (foreignHints.length > 0) {
      issues.push({
        code: 'FOREIGN_TOOL_REF',
        severity: 'info',
        skillId: s.canonicalId,
        skillName: s.name,
        message: foreignHints.join('; '),
      });
    }

    for (const issue of auditRawContent(s.canonicalId, s.name, fullText)) {
      issues.push(issue);
    }

    // Also scan sibling scripts/ directory so malicious payloads cannot hide outside SKILL.md
    scanSiblingScriptsForRisks(s, issues);

    if (checkCliDeps) {
      for (const [bin, re] of CLI_DEP_PROBES) {
        if (re.test(fullText) && !isCliInstalled(bin)) {
          issues.push({
            code: 'MISSING_CLI_DEP',
            severity: 'info',
            skillId: s.canonicalId,
            skillName: s.name,
            message: `Skill references CLI "${bin}" which was not found in PATH`,
            evidence: bin,
          });
        }
      }
    }
  }

  const conflictPool =
    options.conflictScope === 'active-only'
      ? skills.filter((s) => s.enabledGlobal || s.enabledWorkspace)
      : skills;

  const pairs = findSimilarDescriptionPairs(conflictPool, conflictThreshold);
  for (const pair of pairs) {
    issues.push({
      code: 'DESCRIPTION_CONFLICT',
      severity: 'warn',
      skillId: pair.a.canonicalId,
      skillName: pair.a.name,
      relatedSkillId: pair.b.canonicalId,
      message: `High description overlap (${Math.round(pair.similarity * 100)}%) with "${pair.b.name}" — may cause mis-triggering`,
    });

    const rankA = rankSkillQuality(pair.a);
    const rankB = rankSkillQuality(pair.b);
    const [keep, disable] = rankA >= rankB ? [pair.a, pair.b] : [pair.b, pair.a];
    conflictSuggestions.push({
      keepSkillId: keep.canonicalId,
      keepName: keep.name,
      disableSkillId: disable.canonicalId,
      disableName: disable.name,
      reason: `Description overlap ${Math.round(pair.similarity * 100)}%; "${keep.name}" has stronger metadata/priority`,
      similarity: pair.similarity,
    });
  }

  const countsBySeverity: Record<AuditSeverity, number> = {
    info: 0,
    warn: 0,
    error: 0,
    critical: 0,
  };
  for (const issue of issues) {
    countsBySeverity[issue.severity]++;
  }

  return {
    totalSkills: skills.length,
    activeGlobalCount,
    activeWorkspaceCount,
    activeEstimatedTokens,
    budgetLimitTokens,
    budgetPercent: Math.round((activeEstimatedTokens / budgetLimitTokens) * 100),
    nativeGlobalDirCount,
    nativeGlobalOverloaded: nativeGlobalDirCount > 40,
    issues,
    conflictSuggestions,
    countsBySeverity,
  };
}
