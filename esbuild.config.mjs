import { build } from 'esbuild';
import { chmodSync } from 'node:fs';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'esm',
  sourcemap: false,
  minify: true,
  banner: {
    js: `#!/usr/bin/env node\nimport { createRequire as __sbCreateRequire } from 'node:module';\nconst require = __sbCreateRequire(import.meta.url);`,
  },
};

await Promise.all([
  build({ ...common, entryPoints: ['src/server/index.ts'], outfile: 'dist/server.mjs' }),
  build({ ...common, entryPoints: ['src/cli/index.ts'], outfile: 'dist/cli.mjs' }),
]);

chmodSync('dist/server.mjs', 0o755);
chmodSync('dist/cli.mjs', 0o755);
console.log('Built dist/server.mjs & dist/cli.mjs');
