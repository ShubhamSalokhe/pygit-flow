import * as esbuild from 'esbuild';
import * as fs from 'node:fs';
import * as path from 'node:path';

const testDir = 'src/test';
const entryPoints = fs.readdirSync(testDir)
  .filter((f) => f.endsWith('.test.ts'))
  .map((f) => path.join(testDir, f));

await esbuild.build({
  entryPoints,
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  outdir: 'dist-test',
  external: ['vscode'],
  logLevel: 'info',
});
