import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AutoPilotConfig, PresetConfig } from './types.js';
import { resolveGeminiHome, safeAtomicWrite } from './fs-safe.js';

export class AutoPilotStore {
  private readonly filePath: string;

  constructor(homeDir = os.homedir(), env: NodeJS.ProcessEnv = process.env, vaultRoot?: string) {
    const base = vaultRoot ?? path.join(resolveGeminiHome(homeDir, env), 'skill-bridge-vault');
    this.filePath = path.join(base, 'autopilot.json');
  }

  getFilePath(): string {
    return this.filePath;
  }

  load(): AutoPilotConfig {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { enabled: false, rules: [] };
      }
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<AutoPilotConfig>;
      return {
        enabled: Boolean(parsed.enabled),
        rules: Array.isArray(parsed.rules) ? parsed.rules : [],
        lastTriggeredWorkspace: parsed.lastTriggeredWorkspace,
        lastTriggeredPresetId: parsed.lastTriggeredPresetId,
        lastTriggeredAt: parsed.lastTriggeredAt,
      };
    } catch {
      return { enabled: false, rules: [] };
    }
  }

  save(config: AutoPilotConfig): AutoPilotConfig {
    safeAtomicWrite(this.filePath, JSON.stringify(config, null, 2) + '\n');
    return config;
  }

  matchPreset(
    workspaceSignals: string[],
    presets: PresetConfig[],
  ): { preset: PresetConfig; matchedSignals: string[] } | null {
    if (workspaceSignals.length === 0) return null;
    const sigSet = new Set(workspaceSignals.map((s) => s.toLowerCase()));
    const cfg = this.load();
    const byId = new Map(presets.map((p) => [p.id, p]));

    let best: { preset: PresetConfig; matchedSignals: string[]; score: number } | null = null;

    // 1. Explicit AutoPilot rules first
    for (const rule of cfg.rules) {
      const preset = byId.get(rule.presetId);
      if (!preset) continue;
      const matched = rule.signals.filter((s) => sigSet.has(s.toLowerCase()));
      if (matched.length > 0 && (!best || matched.length > best.score)) {
        best = { preset, matchedSignals: matched, score: matched.length + 10 };
      }
    }

    // 2. Presets with autoSignals metadata
    for (const preset of presets) {
      if (!preset.autoSignals || preset.autoSignals.length === 0) continue;
      const matched = preset.autoSignals.filter((s) => sigSet.has(s.toLowerCase()));
      if (matched.length > 0 && (!best || matched.length > best.score)) {
        best = { preset, matchedSignals: matched, score: matched.length };
      }
    }

    return best ? { preset: best.preset, matchedSignals: best.matchedSignals } : null;
  }

  recordTrigger(workspacePath: string, presetId: string): void {
    const cfg = this.load();
    cfg.lastTriggeredWorkspace = workspacePath;
    cfg.lastTriggeredPresetId = presetId;
    cfg.lastTriggeredAt = new Date().toISOString();
    this.save(cfg);
  }
}
