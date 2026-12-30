import os from 'node:os';
import { resolveGeminiHome } from '../core/fs-safe.js';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  APP_RESOURCE_URI,
  SkillBridgeService,
  getToolDefinitions,
  handleToolCall,
  loadAppHtml,
} from './tools.js';

function parseCliArgs(argv: string[]): {
  dataDir: string;
  uiHtml?: string;
  homeDir?: string;
  vaultRoot?: string;
} {
  let dataDirExplicit: string | undefined;
  let uiHtml: string | undefined;
  let homeDir: string | undefined;
  let vaultRoot: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--data-dir' && argv[i + 1]) {
      dataDirExplicit = argv[++i]!;
    } else if (arg.startsWith('--data-dir=')) {
      dataDirExplicit = arg.slice('--data-dir='.length);
    } else if (arg === '--ui-html' && argv[i + 1]) {
      uiHtml = argv[++i]!;
    } else if (arg.startsWith('--ui-html=')) {
      uiHtml = arg.slice('--ui-html='.length);
    } else if (arg === '--home-dir' && argv[i + 1]) {
      homeDir = argv[++i]!;
    } else if (arg === '--vault-root' && argv[i + 1]) {
      vaultRoot = argv[++i]!;
    }
  }
  const effectiveHome = homeDir ?? os.homedir();
  const dataDir =
    dataDirExplicit ?? path.join(resolveGeminiHome(effectiveHome, process.env), 'skill-bridge-data');
  return { dataDir, uiHtml, homeDir, vaultRoot };
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));

  // Zero synchronous I/O during startup so MCP initialize completes in <100ms
  const service = new SkillBridgeService({
    dataDir: cli.dataDir,
    homeDir: cli.homeDir,
    vaultRoot: cli.vaultRoot,
    defaultWorkspace: process.cwd(),
  });

  const server = new Server(
    { name: 'skill-bridge', version: '2.2.0' },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: getToolDefinitions() };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    const result = await handleToolCall(
      service,
      name,
      (rawArgs ?? {}) as Record<string, unknown>,
    );
    return result;
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    return {
      resources: [
        {
          uri: APP_RESOURCE_URI,
          name: 'Skill Bridge App',
          description: 'Interactive cross-AI skill discovery, mounting, auditing, and vault UI.',
          mimeType: 'text/html;profile=mcp-app',
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  });

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    if (request.params.uri !== APP_RESOURCE_URI) {
      throw new Error(`Unknown resource URI: ${request.params.uri}`);
    }
    const html = loadAppHtml(cli.uiHtml);
    return {
      contents: [
        {
          uri: APP_RESOURCE_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: html,
        },
      ],
    };
  });

  const cleanup = () => service.watcher.close();
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
  process.on('exit', cleanup);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[skill-bridge] Fatal startup error:', err);
  process.exit(1);
});
