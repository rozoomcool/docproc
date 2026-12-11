import { build } from 'esbuild';
import { writeFileSync, readFileSync } from 'node:fs';
const result = await build({
  entryPoints: ['ui/editor.jsx'],
  outdir: 'static',
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  metafile: true,
  legalComments: 'eof',
  define: { 'process.env.NODE_ENV': '"production"' },
});
const libs = new Set(
  Object.keys(result.metafile.inputs)
    .map((i) => i.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1])
    .filter(Boolean),
);
let notices = '';
for (const lib of [...libs].sort()) {
  for (const f of [
    'LICENSE',
    'LICENSE.md',
    'LICENSE.txt',
    'LICENSE-MIT',
    'LICENCE',
    'LICENSE-MIT.txt',
  ]) {
    try {
      const t = readFileSync('node_modules/' + lib + '/' + f, 'utf8');
      notices += lib + '\n' + t + '\n\n';
      break;
    } catch {}
  }
}
writeFileSync(
  'static/licenses.txt',
  notices
    .replaceAll('\r\n', '\n')
    .trimEnd()
    .replace(/[ \t]+$/gm, '') + '\n',
);
