import { unzipSync, strFromU8 } from 'fflate';
const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const all = (x, t) => Array.from(x?.getElementsByTagNameNS(ns, t) ?? []);
const attr = (el, n) => el?.getAttributeNS(ns, n);
const val = (el, n) => attr(all(el, n)[0], 'val');
const parse = (bytes) => new DOMParser().parseFromString(strFromU8(bytes), 'application/xml');
export async function inspect(file) {
  if (file.size > 128 * 1024 ** 2) throw Error('Размер DOCX превышает 128 МБ');
  const zip = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: (f) =>
      ['word/styles.xml', 'word/document.xml'].includes(f.name) && f.originalSize < 24 * 1024 ** 2,
  });
  if (!zip['word/document.xml'] || !zip['word/styles.xml']) return [];
  const styles = new Map(
    all(parse(zip['word/styles.xml']), 'style').map((s) => [attr(s, 'styleId'), s]),
  );
  function isHeading(sid) {
    const seen = new Set();
    while (styles.has(sid) && !seen.has(sid)) {
      seen.add(sid);
      const s = styles.get(sid),
        name = val(s, 'name') || '',
        outline = val(s, 'outlineLvl');
      if (/^(toc|оглавление)\s*\d/i.test(name)) return false;
      if (outline != null) return Number(outline) < 9;
      if (/^(heading|заголовок)\s*[1-9]$/i.test(name)) return true;
      sid = val(s, 'basedOn');
    }
    return false;
  }
  const result = [];
  function* items(root) {
    for (const el of root?.children || []) {
      if (['sdt', 'sdtContent', 'customXml', 'ins', 'moveTo'].includes(el.localName)) yield* items(el);
      else yield el;
    }
  }
  for (const el of items(all(parse(zip['word/document.xml']), 'body')[0])) {
    const t = all(el, 't')
      .map((n) => n.textContent)
      .join('')
      .trim();
    if (!t || /^(составили|согласовано)$/i.test(t)) continue;
    if (el.localName === 'p' && isHeading(val(el, 'pStyle'))) result.push({ title: t, text: '' });
    else if (result.length) result.at(-1).text += t + '\n';
  }
  return result;
}
