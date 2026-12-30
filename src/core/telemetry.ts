import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ColdSkillItem, SkillRecord, TelemetryData, SkillTelemetryEntry } from './types.js';
import { resolveGeminiHome, safeAtomicWrite, safeReadJsonWithBackup } from './fs-safe.js';

export class TelemetryStore {
  private readonly filePath: string;
  private readonly backupDir: string;

  constructor(homeDir = os.homedir(), env: NodeJS.ProcessEnv = process.env, vaultRoot?: string) {
    const base = vaultRoot ?? path.join(resolveGeminiHome(homeDir, env), 'skill-bridge-vault');
    this.filePath = path.join(base, 'telemetry.json');
    this.backupDir = path.join(base, '.backups');
  }

  getFilePath(): string {
    return this.filePath;
  }

  load(): TelemetryData {
    const parsed = safeReadJsonWithBackup<Partial<TelemetryData>>(this.filePath, {
      backupDir: this.backupDir,
      fallback: () => ({ version: 1, entries: {} }),
      validate: (v): v is Partial<TelemetryData> => Boolean(v && typeof v === 'object' && !Array.isArray(v)),
    });
    return {
      version: 1,
      entries: parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {},
    };
  }

  save(data: TelemetryData): void {
    safeAtomicWrite(this.filePath, JSON.stringify(data, null, 2) + '\n', {
      backupDir: this.backupDir,
      maxBackups: 5,
    });
  }

  recordEvent(
    skill: Pick<SkillRecord, 'canonicalId' | 'name' | 'estimatedTokens'>,
    kind: 'borrow' | 'mount',
  ): SkillTelemetryEntry {
    const data = this.load();
    const existing = data.entries[skill.canonicalId] ?? {
      skillId: skill.canonicalId,
      skillName: skill.name,
      borrowCount: 0,
      mountCount: 0,
      lastUsedAt: new Date(0).toISOString(),
      estTokensSaved: 0,
    };

    if (kind === 'borrow') {
      existing.borrowCount += 1;
      existing.estTokensSaved += Math.max(0, skill.estimatedTokens);
    } else {
      existing.mountCount += 1;
    }
    existing.skillName = skill.name;
    existing.lastUsedAt = new Date().toISOString();
    data.entries[skill.canonicalId] = existing;
    this.save(data);
    return existing;
  }

  getUsageMap(): Record<string, SkillTelemetryEntry> {
    return this.load().entries;
  }

  findColdSkills(skills: SkillRecord[], staleDays = 30, nowMs = Date.now()): ColdSkillItem[] {
    const entries = this.getUsageMap();
    const cutoffMs = staleDays * 24 * 60 * 60 * 1000;
    const cold: ColdSkillItem[] = [];

    for (const s of skills) {
      if (!s.enabledGlobal && !s.enabledWorkspace) continue;
      if (s.mountMode === 'plugin') continue;
      const entry = entries[s.canonicalId];
      const useCount = entry ? entry.borrowCount + entry.mountCount : 0;
      const lastActivityMs = entry
        ? Math.max(Date.parse(entry.lastUsedAt) || 0, s.installedAtMs || 0)
        : s.installedAtMs || s.mtimeMs || 0;
      const inactiveMs = Math.max(0, nowMs - lastActivityMs);
      if (useCount === 0 && inactiveMs >= cutoffMs) {
        cold.push({
          skillId: s.canonicalId,
          name: s.name,
          estimatedTokens: s.estimatedTokens,
          daysInactive: Math.floor(inactiveMs / (24 * 60 * 60 * 1000)),
          mountMode: s.mountMode,
          useCount,
        });
      }
    }

    cold.sort((a, b) => b.estimatedTokens - a.estimatedTokens || b.daysInactive - a.daysInactive);
    return cold;
  }
}
