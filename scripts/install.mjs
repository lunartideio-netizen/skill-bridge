#!/usr/bin/env node
/**
 * Cross-platform zero-dependency installer for Skill Bridge.
 * - Verifies Node.js >= 18
 * - Copies the zero-dependency plugin bundle into ~/.gemini/config/plugins/skill-bridge/
 * - Detects nvm/fnm/volta/mise Node installs and optionally pins the absolute `node` path
 *   in mcp_config.json so GUI-launched Antigravity Desktop always finds Node.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const major = Number(process.versions.node.split('.')[0] ?? 0);
if (major < 18) {
  console.error(`[skill-bridge] Node.js >= 18 is required (found v${process.versions.node}).`);
  process.exit(1);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const distServer = path.join(repoRoot, 'dist', 'server.mjs');
const distUi = path.join(repoRoot, 'dist', 'ui', 'index.html');

if (!fs.existsSync(distServer) || !fs.existsSync(distUi)) {
  console.error('[skill-bridge] Built artifacts missing. Run `npm install && npm run build` first.');
  process.exit(1);
}

const geminiHome = process.env['GEMINI_HOME']
  ? path.resolve(process.env['GEMINI_HOME'].replace(/^~(?=$|[\\/])/, os.homedir()))
  : path.join(os.homedir(), '.gemini');
const targetDir = path.join(geminiHome, 'config', 'plugins', 'skill-bridge');

fs.mkdirSync(targetDir, { recursive: true });
for (const entry of ['plugin.json', 'mcp_config.json', 'README.md', 'LICENSE', 'assets', 'skills', 'rules', 'dist']) {
  const src = path.join(repoRoot, entry);
  if (!fs.existsSync(src)) continue;
  const dest = path.join(targetDir, entry);
  fs.cpSync(src, dest, { recursive: true, force: true });
}

// Detect version-manager Node paths (nvm/fnm/volta/mise/asdf) that GUI apps may miss in PATH
const nodeExec = process.execPath;
const isManagedNode = /(\.nvm|\.fnm|\.volta|\.asdf|\.local\/share\/mise|nvm4w)/i.test(nodeExec);
if (isManagedNode || process.argv.includes('--pin-node')) {
  const mcpPath = path.join(targetDir, 'mcp_config.json');
  const cfg = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
  if (cfg?.mcpServers?.['skill-bridge']) {
    cfg.mcpServers['skill-bridge'].command = nodeExec;
    fs.writeFileSync(mcpPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
    console.log(`[skill-bridge] Pinned Node binary in mcp_config.json: ${nodeExec}`);
  }
}

console.log(`[skill-bridge] Installed cleanly to ${targetDir}`);
console.log('[skill-bridge] Open Antigravity -> Customizations / Plugins or "+" side pane menu -> Skill Bridge.');
