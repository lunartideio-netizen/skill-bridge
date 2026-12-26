import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OptimizationCandidate, SkillRecord } from './types.js';
import { estimateTokens } from './parser.js';
import { runL2RoutingSimulation } from './evaluator.js';
import { safeAtomicWrite } from './fs-safe.js';
import { buildAdaptedSkillMarkdown, sanitizeSkillName } from './adapter.js';
import { findSimilarDescriptionPairs } from './auditor.js';

const FILLER_PREFIXES: RegExp[] = [
  /^(?:use\s+this\s+skill\s+(?:when|whenever|if|for)\s+(?:the\s+user\s+(?:asks|wants|needs)\s+(?:to\s+)?)?)/i,
  /^(?:this\s+skill\s+(?:helps|is\s+used\s+to|provides|enables|allows)\s+(?:you\s+to\s+)?)/i,
  /^(?:activate\s+(?:this\s+skill\s+)?when\s+(?:the\s+user\s+)?)/i,
  /^(?:a\s+comprehensive\s+guide\s+(?:and\s+reference\s+)?(?:for|to)\s+)/i,
  /^(?:expert\s+guidance\s+(?:for|on)\s+)/i,
  /^(?:当用户(?:要求|需要|想要)[：:\s]*)/,
];

function stripFillerAndCompress(raw: string, maxChars = 190): string {
  let s = raw.replace(/\s+/g, ' ').trim();
  for (const re of FILLER_PREFIXES) {
    s = s.replace(re, '');
  }
  // Remove parenthetical fluff over 24 chars
  s = s.replace(/\([^)]{24,}\)/g, '').replace(/\s{2,}/g, ' ').trim();
  // Keep first 1-2 crisp clauses
  const clauses = s.split(/(?<=[.!?。！？;；])\s+/);
  let out = clauses[0] ?? s;
  if (out.length < 70 && clauses[1] && out.length + clauses[1].length + 1 <= maxChars) {
    out = `${out} ${clauses[1]}`;
  }
  if (out.length > maxChars) {
    out = out.slice(0, maxChars - 1).replace(/[,;:\s]+$/, '') + '…';
  }
  return out.charAt(0).toUpperCase() + out.slice(1);
}

function computeTokenOverlap(a: string, b: string): number {
  const tok = (t: string) =>
    new Set(
      (t.toLowerCase().match(/[a-z0-9]{3,}|[\u4e00-\u9fff]{2}/g) ?? []).filter(
        (w) => w.length >= 2,
      ),
    );
  const sa = tok(a);
  const sb = tok(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const w of sa) if (sb.has(w)) inter++;
  return Number((inter / Math.min(sa.size, sb.size)).toFixed(3));
}

/**
 * Generates an optimized, shorter, disambiguated description for a skill
 * and immediately verifies routing impact using zero-quota L2 simulation.
 */
export function generateOptimizationCandidate(
  target: SkillRecord,
  allSkills: SkillRecord[],
): OptimizationCandidate {
  // Find closest competitors
  const pairs = findSimilarDescriptionPairs(allSkills, 0.35);
  const competitors: Array<{ skill: SkillRecord; sim: number }> = [];
  for (const p of pairs) {
    if (p.a.canonicalId === target.canonicalId) competitors.push({ skill: p.b, sim: p.similarity });
    else if (p.b.canonicalId === target.canonicalId) competitors.push({ skill: p.a, sim: p.similarity });
  }
  competitors.sort((a, b) => b.sim - a.sim);
  const topComp = competitors.slice(0, 2);

  let optimized = stripFillerAndCompress(target.description || target.name, 170);

  // Add crisp negative boundary if overlapping heavily with a competitor
  if (topComp.length > 0 && topComp[0]!.sim >= 0.45) {
    const excludeNames = topComp.map((c) => c.skill.name).join(', ');
    const boundary = ` (Not for ${excludeNames})`;
    if (optimized.length + boundary.length <= 210 && !optimized.toLowerCase().includes('not for')) {
      optimized = `${optimized.replace(/[.。]$/, '')}${boundary}.`;
    }
  }

  // Ensure heading-backed specificity if description was too generic/short
  if (optimized.length < 30 && target.headings.length > 0) {
    optimized = `${target.name}: ${target.headings.slice(0, 2).join('; ')}`.slice(0, 180);
  }

  const tokensBefore = estimateTokens(`${target.name}: ${target.description}`);
  const tokensAfter = estimateTokens(`${target.name}: ${optimized}`);

  // Run L2 routing simulation Before vs After
  const simBefore = runL2RoutingSimulation(target, allSkills);
  const patchedTarget: SkillRecord = { ...target, description: optimized };
  const patchedAll = allSkills.map((s) =>
    s.canonicalId === target.canonicalId ? patchedTarget : s,
  );
  const simAfter = runL2RoutingSimulation(patchedTarget, patchedAll);

  const overlapBefore = topComp[0]
    ? computeTokenOverlap(target.description, topComp[0].skill.description)
    : 0;
  const overlapAfter = topComp[0]
    ? computeTokenOverlap(optimized, topComp[0].skill.description)
    : 0;

  return {
    skillId: target.canonicalId,
    skillName: target.name,
    originalDescription: target.description,
    optimizedDescription: optimized,
    tokensBefore,
    tokensAfter,
    tokenDelta: tokensAfter - tokensBefore,
    f1Before: simBefore.f1 ?? 0,
    f1After: simAfter.f1 ?? 0,
    precisionBefore: simBefore.precision ?? 0,
    precisionAfter: simAfter.precision ?? 0,
    overlapBefore,
    overlapAfter,
    competitorNames: topComp.map((c) => c.skill.name),
  };
}

/**
 * Applies an optimized description non-invasively into Skill Bridge's adapted directory
 * so the original source SKILL.md is NEVER mutated.
 */
export function applyOptimizedDescriptionNonInvasive(
  skill: SkillRecord,
  newDescription: string,
  homeDir = os.homedir(),
): { adaptedSkillDir: string; adaptedSkillFile: string } {
  const adaptedRoot = path.join(homeDir, '.gemini', 'config', 'skill-bridge-adapted');
  const dirName = sanitizeSkillName(skill.name);
  const targetDir = path.join(adaptedRoot, dirName);
  const targetFile = path.join(targetDir, 'SKILL.md');

  // Rewrite description inside frontmatter cleanly via adapter builder
  const { markdown } = buildAdaptedSkillMarkdown(skill, skill.name);
  const replaced = markdown.replace(
    /^(description:\s*).+$/m,
    `$1${JSON.stringify(newDescription.replace(/[\r\n]+/g, ' ').trim())}`,
  );
  fs.mkdirSync(targetDir, { recursive: true });
  safeAtomicWrite(targetFile, replaced);
  return { adaptedSkillDir: targetDir, adaptedSkillFile: targetFile };
}
