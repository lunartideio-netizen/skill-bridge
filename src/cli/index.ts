import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SkillBridgeService } from '../server/tools.js';
import { buildLockfile, verifyLockfile, writeLockfile } from '../core/lockfile.js';
import { recommendForWorkspace } from '../core/discovery.js';
import { resolveGeminiHome } from '../core/fs-safe.js';

function getRepoRoot(): string {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(__dirname, '..');
}

function cmdInstall(args: string[]): number {
  const repoRoot = getRepoRoot();
  const distServer = path.join(repoRoot, 'dist', 'server.mjs');
  const distUi = path.join(repoRoot, 'dist', 'ui', 'index.html');
  if (!fs.existsSync(distServer) || !fs.existsSync(distUi)) {
    console.error('[skill-bridge] dist/ missing. Run `npm run build` first.');
    return 1;
  }

  const geminiHome = process.env['GEMINI_HOME']
    ? path.resolve(process.env['GEMINI_HOME'].replace(/^~(?=$|[\\/])/, os.homedir()))
    : path.join(os.homedir(), '.gemini');
  const targetDir = path.join(geminiHome, 'config', 'plugins', 'skill-bridge');

  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of ['plugin.json', 'mcp_config.json', 'README.md', 'LICENSE', 'assets', 'skills', 'rules', 'dist']) {
    const src = path.join(repoRoot, entry);
    if (!fs.existsSync(src)) continue;
    fs.cpSync(src, path.join(targetDir, entry), { recursive: true, force: true });
  }

  const nodeExec = process.execPath;
  const isManagedNode = /(\.nvm|\.fnm|\.volta|\.asdf|\.local\/share\/mise|nvm4w)/i.test(nodeExec);
  if (isManagedNode || args.includes('--pin-node')) {
    const mcpPath = path.join(targetDir, 'mcp_config.json');
    const cfg = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
    if (cfg?.mcpServers?.['skill-bridge']) {
      cfg.mcpServers['skill-bridge'].command = nodeExec;
      fs.writeFileSync(mcpPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    }
  }
  console.log(`Installed -> ${targetDir}`);
  return 0;
}

function makeService(workspacePath: string, homeDir = os.homedir()): SkillBridgeService {
  const geminiHome = resolveGeminiHome(homeDir, process.env);
  return new SkillBridgeService({
    dataDir: path.join(geminiHome, 'skill-bridge-data'),
    homeDir,
    defaultWorkspace: workspacePath,
  });
}

function cmdDoctor(workspacePath: string, homeDir: string): number {
  const service = makeService(workspacePath, homeDir);
  const { scan, audit } = service.getScan(workspacePath, true);
  service.watcher.close();
  console.log(
    `Skill Bridge Doctor · ${scan.skills.length} skills · Active ${audit.activeGlobalCount}g/${audit.activeWorkspaceCount}w · Budget ${audit.activeEstimatedTokens}/${audit.budgetLimitTokens}t (${audit.budgetPercent}%)`,
  );
  console.log(
    `Alerts: critical=${audit.countsBySeverity.critical} error=${audit.countsBySeverity.error} warn=${audit.countsBySeverity.warn} info=${audit.countsBySeverity.info}`,
  );
  const highRisk = audit.issues.filter((i) => i.code === 'SECURITY_HIGH');
  if (highRisk.length > 0) {
    console.log('\nSECURITY_HIGH:');
    for (const h of highRisk.slice(0, 10)) {
      console.log(`  - ${h.skillName}: ${h.message}`);
    }
  }
  const cold = service.telemetry.findColdSkills(scan.skills, 30);
  if (cold.length > 0) {
    console.log(`\nCold skills (30d unused): ${cold.length}`);
  }
  return highRisk.length > 0 ? 2 : 0;
}

function cmdLock(workspacePath: string, homeDir: string, args: string[]): number {
  const budgetIdx = args.indexOf('--budget');
  const budget = budgetIdx >= 0 ? Number(args[budgetIdx + 1]) || 6000 : 6000;
  const service = makeService(workspacePath, homeDir);
  const { scan, audit } = service.getScan(workspacePath, true);
  service.watcher.close();
  const lock = buildLockfile(scan.skills, audit.issues, budget);
  const file = writeLockfile(workspacePath, lock);
  console.log(`Wrote ${file} (${lock.skills.length} skills, ${lock.totalEstimatedTokens}t / ${budget}t)`);
  return 0;
}

function cmdCheck(workspacePath: string, homeDir: string): number {
  const service = makeService(workspacePath, homeDir);
  const { scan, audit } = service.getScan(workspacePath, true);
  service.watcher.close();
  const res = verifyLockfile(workspacePath, scan.skills, audit.issues);
  console.log(
    `${res.passed ? 'PASS' : 'FAIL'} · ${res.totalEstimatedTokens}/${res.budgetLimitTokens}t · missing=${res.missing.length} mismatch=${res.hashMismatch.length} highRisk=${res.highRiskBlocked.length}`,
  );
  if (!res.passed) {
    if (res.missing.length) console.error('Missing:', res.missing.join(', '));
    if (res.hashMismatch.length) console.error('Hash drift:', res.hashMismatch.map((m) => m.name).join(', '));
    if (res.highRiskBlocked.length) console.error('High risk:', res.highRiskBlocked.join(', '));
    if (res.budgetExceeded) console.error('Budget exceeded');
  }
  return res.passed ? 0 : 1;
}

async function cmdAutopilot(workspacePath: string, homeDir: string): Promise<number> {
  const service = makeService(workspacePath, homeDir);
  const cfg = service.autopilot.load();
  if (!cfg.enabled) {
    service.watcher.close();
    console.log('Auto-Pilot OFF');
    return 0;
  }
  const { scan, audit } = service.getScan(workspacePath, true);
  const rec = recommendForWorkspace(scan.skills, workspacePath);
  const match = service.autopilot.matchPreset(rec.workspaceSignals, service.mounter.loadState().presets);
  if (!match) {
    service.watcher.close();
    console.log(`No matching preset for signals: ${rec.workspaceSignals.join(', ') || 'none'}`);
    return 0;
  }
  const blocked = new Set(audit.issues.filter((i) => i.code === 'SECURITY_HIGH').map((i) => i.skillId));
  await service.mounter.applyPreset({
    presetId: match.preset.id,
    skills: scan.skills,
    workspacePath,
    blockedSkillIds: blocked,
  });
  service.autopilot.recordTrigger(workspacePath, match.preset.id);
  service.watcher.close();
  console.log(`Auto-Pilot -> "${match.preset.name}" (${match.matchedSignals.join(', ')})`);
  return 0;
}

async function main() {
  const [cmd = 'help', ...rest] = process.argv.slice(2);
  const wsIdx = rest.indexOf('--workspace');
  const workspacePath = wsIdx >= 0 && rest[wsIdx + 1] ? path.resolve(rest[wsIdx + 1]!) : process.cwd();
  const homeIdx = rest.indexOf('--home-dir');
  const homeDir = homeIdx >= 0 && rest[homeIdx + 1] ? path.resolve(rest[homeIdx + 1]!) : os.homedir();

  switch (cmd) {
    case 'install':
      process.exit(cmdInstall(rest));
      break;
    case 'doctor':
      process.exit(cmdDoctor(workspacePath, homeDir));
      break;
    case 'lock':
      process.exit(cmdLock(workspacePath, homeDir, rest));
      break;
    case 'check':
      process.exit(cmdCheck(workspacePath, homeDir));
      break;
    case 'autopilot':
      process.exit(await cmdAutopilot(workspacePath, homeDir));
      break;
    default:
      console.log('Usage: skill-bridge <install|doctor|lock|check|autopilot> [--workspace <dir>] [--home-dir <dir>] [--budget <tokens>]');
      process.exit(0);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
