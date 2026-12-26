import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-mcp-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('MCP server protocol, startup latency & permission isolation', () => {
  it('completes initialize handshake quickly, enforces app-only visibility on Vault/write tools, and serves MCP App resource', async () => {
    const serverBin = path.resolve(process.cwd(), 'dist/server.mjs');
    if (!fs.existsSync(serverBin)) {
      throw new Error('dist/server.mjs not built; run npm run build:server first');
    }

    const fakeHome = makeTmpDir();
    const dataDir = path.join(fakeHome, 'data');
    const claudeSkill = path.join(fakeHome, '.claude', 'skills', 'demo-skill');
    fs.mkdirSync(claudeSkill, { recursive: true });
    fs.writeFileSync(
      path.join(claudeSkill, 'SKILL.md'),
      `---\nname: demo-skill\ndescription: Demo skill from Claude Code\n---\n# Demo\nRun Bash tool.\n`,
      'utf8',
    );

    const t0 = Date.now();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverBin, '--data-dir', dataDir, '--home-dir', fakeHome],
      cwd: fakeHome,
    });
    const client = new Client({ name: 'test-client', version: '1.0.0' }, {});
    await client.connect(transport);
    const handshakeMs = Date.now() - t0;

    try {
      expect(handshakeMs).toBeLessThan(1500);

      const toolsRes = await client.listTools();
      const hubTool = toolsRes.tools.find((t) => t.name === 'open_skill_hub');
      expect(hubTool).toBeDefined();
      const hubMeta = (hubTool as unknown as { _meta?: Record<string, unknown> })._meta;
      expect((hubMeta?.['ui'] as { resourceUri?: string })?.resourceUri).toBe('ui://skill-bridge/app.html');

      // Every app_* tool (including Vault, Preset & Eval mutations) MUST be app-only!
      const appTools = toolsRes.tools.filter((t) => t.name.startsWith('app_'));
      expect(appTools.length).toBeGreaterThanOrEqual(10);
      for (const t of appTools) {
        const meta = (t as unknown as { _meta?: { ui?: { visibility?: string[] } } })._meta;
        expect(meta?.ui?.visibility).toEqual(['app']);
      }

      // Check UI resource MIME type
      const resourcesRes = await client.listResources();
      expect(resourcesRes.resources[0]?.mimeType).toBe('text/html;profile=mcp-app');
      const htmlRes = await client.readResource({ uri: 'ui://skill-bridge/app.html' });
      expect(htmlRes.contents[0]?.mimeType).toBe('text/html;profile=mcp-app');

      // Call open_skill_hub with empty {} args (required by entrypoint spec)
      const hubCall = await client.callTool({ name: 'open_skill_hub', arguments: {} });
      const rawBytes = Buffer.byteLength(JSON.stringify(hubCall), 'utf8');
      expect(rawBytes).toBeLessThan(512 * 1024);
      const structured = hubCall.structuredContent as {
        summary?: { totalSkills?: number };
        skills?: Array<{ id: string }>;
      };
      expect(structured?.summary?.totalSkills).toBe(1);

      // Call L2 routing simulation via app_run_eval
      const evalCall = await client.callTool({
        name: 'app_run_eval',
        arguments: { mode: 'l2-sim', skillIds: [structured.skills![0]!.id] },
      });
      const evalSc = evalCall.structuredContent as { report?: { results?: Array<{ mode: string }> } };
      expect(evalSc?.report?.results?.[0]?.mode).toBe('l2-sim');

      // Call load_skill_now (zero-budget borrow)
      const borrow = await client.callTool({
        name: 'load_skill_now',
        arguments: { skillId: 'demo-skill' },
      });
      const borrowText = (borrow.content as Array<{ text?: string }>)[0]?.text ?? '';
      expect(borrowText).toContain('Skill Bridge Compatibility Note');
      expect(borrowText).toContain('run_command');
    } finally {
      await client.close();
    }
  });
});
