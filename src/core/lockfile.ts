import fs from 'node:fs';
import path from 'node:path';
import type {
  AuditIssue,
  LockfileCheckResult,
  LockfileSchema,
  LockfileSkillEntry,
  PresetConfig,
  SkillPackSchema,
  SkillRecord,
} from './types.js';
import { safeAtomicWrite, safeReadText } from './fs-safe.js';
import { sha256Text } from './diff.js';

export const LOCKFILE_NAME = 'skill-bridge.lock.json';

export function buildLockfile(
  skills: SkillRecord[],
  issues: AuditIssue[],
  budgetLimitTokens = 6000,
  includeIds?: string[],
): LockfileSchema {
  const highRiskSet = new Set(issues.filter((i) => i.code === 'SECURITY_HIGH').map((i) => i.skillId));
  const selected = includeIds
    ? skills.filter((s) => includeIds.includes(s.canonicalId))
    : skills.filter((s) => s.enabledWorkspace || s.enabledGlobal);

  const entries: LockfileSkillEntry[] = selected
    .map((s) => {
      let hash = s.contentHash;
      if (!hash) {
        try {
          hash = sha256Text(safeReadText(s.canonicalPath).content);
        } catch {
          hash = '';
        }
      }
      return {
        name: s.name,
        canonicalId: s.canonicalId,
        sourceTool: s.sourceRefs[0]?.tool ?? 'antigravity',
        sha256: hash,
        estimatedTokens: s.estimatedTokens,
        permissions: s.permissions ?? ['read'],
        highRisk: highRiskSet.has(s.canonicalId),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const totalEstimatedTokens = entries.reduce((sum, e) => sum + e.estimatedTokens, 0);

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    budgetLimitTokens,
    totalEstimatedTokens,
    skills: entries,
  };
}

export function writeLockfile(workspacePath: string, lockfile: LockfileSchema): string {
  const targetPath = path.join(workspacePath, LOCKFILE_NAME);
  safeAtomicWrite(targetPath, JSON.stringify(lockfile, null, 2) + '\n');
  return targetPath;
}

export function verifyLockfile(
  workspacePath: string,
  skills: SkillRecord[],
  issues: AuditIssue[],
): LockfileCheckResult {
  const lockfilePath = path.join(workspacePath, LOCKFILE_NAME);
  if (!fs.existsSync(lockfilePath)) {
    throw new Error(`Lockfile not found: ${lockfilePath}`);
  }
  const lock = JSON.parse(fs.readFileSync(lockfilePath, 'utf8')) as LockfileSchema;
  const highRiskSet = new Set(issues.filter((i) => i.code === 'SECURITY_HIGH').map((i) => i.skillId));

  const byId = new Map(skills.map((s) => [s.canonicalId, s]));
  const byName = new Map(skills.map((s) => [s.name.toLowerCase(), s]));

  const missing: string[] = [];
  const hashMismatch: Array<{ name: string; expected: string; actual: string }> = [];
  const highRiskBlocked: string[] = [];
  let totalTokens = 0;

  for (const entry of lock.skills) {
    const found = byId.get(entry.canonicalId) ?? byName.get(entry.name.toLowerCase());
    if (!found) {
      missing.push(entry.name);
      continue;
    }
    totalTokens += found.estimatedTokens;
    if (highRiskSet.has(found.canonicalId)) {
      highRiskBlocked.push(entry.name);
    }
    let actualHash = found.contentHash ?? '';
    if (!actualHash) {
      try {
        actualHash = sha256Text(safeReadText(found.canonicalPath).content);
      } catch {
        actualHash = '';
      }
    }
    if (entry.sha256 && actualHash && entry.sha256 !== actualHash) {
      hashMismatch.push({
        name: entry.name,
        expected: entry.sha256.slice(0, 12),
        actual: actualHash.slice(0, 12),
      });
    }
  }

  const budgetLimitTokens = lock.budgetLimitTokens || 6000;
  const budgetExceeded = totalTokens > budgetLimitTokens;
  const passed =
    missing.length === 0 &&
    hashMismatch.length === 0 &&
    highRiskBlocked.length === 0 &&
    !budgetExceeded;

  return {
    passed,
    lockfilePath,
    totalEstimatedTokens: totalTokens,
    budgetLimitTokens,
    missing,
    hashMismatch,
    highRiskBlocked,
    budgetExceeded,
  };
}

export function exportSkillPack(preset: PresetConfig, skills: SkillRecord[]): SkillPackSchema {
  const byId = new Map(skills.map((s) => [s.canonicalId, s]));
  return {
    version: 1,
    name: preset.name,
    scope: preset.scope,
    autoSignals: preset.autoSignals,
    exportedAt: new Date().toISOString(),
    skills: preset.skillIds
      .map((id) => byId.get(id))
      .filter((s): s is SkillRecord => Boolean(s))
      .map((s) => ({
        name: s.name,
        canonicalId: s.canonicalId,
        sourceTool: s.sourceRefs[0]?.tool ?? 'antigravity',
        sha256: s.contentHash,
      })),
  };
}

export function resolveSkillPackImport(
  pack: SkillPackSchema,
  skills: SkillRecord[],
): { matchedIds: string[]; missingNames: string[] } {
  const byId = new Map(skills.map((s) => [s.canonicalId, s]));
  const byName = new Map(skills.map((s) => [s.name.toLowerCase(), s]));
  const matchedIds: string[] = [];
  const missingNames: string[] = [];

  for (const item of pack.skills) {
    const found = byId.get(item.canonicalId) ?? byName.get(item.name.toLowerCase());
    if (found) matchedIds.push(found.canonicalId);
    else missingNames.push(item.name);
  }
  return { matchedIds: [...new Set(matchedIds)], missingNames };
}
