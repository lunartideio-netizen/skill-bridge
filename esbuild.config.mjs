import { build } from 'esbuild';
import { chmodSync } from 'node:fs';

await build({
  entryPoints: ['src/server/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'esm',
  outfile: 'dist/server.mjs',
  sourcemap: false,
  minify: true,
  banner: {
    js: `#!/usr/bin/env node\nimport { createRequire as __sbCreateRequire } from 'node:module';\nconst require = __sbCreateRequire(import.meta.url);`,
  },
});

chmodSync('dist/server.mjs', 0o755);
console.log('Built dist/server.mjs');
