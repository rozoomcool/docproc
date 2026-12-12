import { build } from 'esbuild';
import { createHash } from 'node:crypto';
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
// Keep the filenames used by the desktop packages, but refresh each changed asset's URL.
const index = 'static/index.html';
const html = readFileSync(index, 'utf8').replace(
  /(\/editor\.(?:js|css))(?:\?v=[a-f0-9]+)?"/g,
  (_, path) => {
    const hash = createHash('sha256')
      .update(readFileSync('static' + path))
      .digest('hex')
      .slice(0, 12);
    return path + '?v=' + hash + '"';
  },
);
writeFileSync(index, html);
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
