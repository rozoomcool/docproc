import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const result = await build({
  entryPoints: ['src/editor.jsx'],
  outdir: 'static',
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  metafile: true,
  legalComments: 'eof',
  define: { 'process.env.NODE_ENV': '"production"' },
});
function asset(file) {
  const hash = createHash('sha256')
    .update(readFileSync('static/' + file))
    .digest('hex')
    .slice(0, 12);
  return '/' + file + '?v=' + hash;
}

// The same HTML entry point is used by Vite and by the offline distribution.
const html = readFileSync('index.html', 'utf8').replace(
  '<script type="module" src="/src/editor.jsx"></script>',
  '<link rel="stylesheet" href="' +
    asset('editor.css') +
    '" />\n  ' +
    '<script type="module" src="' +
    asset('editor.js') +
    '"></script>',
);
writeFileSync('static/index.html', html);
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
