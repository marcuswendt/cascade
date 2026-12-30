// Renders the "Made with Cascade" grid of site/index.html from site/work.json.
// Run before every deploy: node site/build-work.mjs
// Pass another list to try it out: node site/build-work.mjs /tmp/work.json
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const listPath = process.argv[2] ?? here('./work.json');
const pagePath = here('./index.html');
const START = '<!-- work:start -->';
const END = '<!-- work:end -->';

if (!existsSync(listPath)) {
  console.log('work: no work.json, the grid stays as it is');
  process.exit(0);
}
const { pieces } = JSON.parse(readFileSync(listPath, 'utf8'));

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Paths are relative to site/; a missing file stops the build rather than going live as a 404.
const url = (slug, p) => {
  const rel = p.replace(/^\//, '');
  if (!existsSync(here(`./${rel}`))) throw new Error(`${slug}: site/${rel} does not exist`);
  return esc('/' + rel);
};

const tile = (p) => {
  for (const k of ['slug', 'title', 'line', 'poster', 'width', 'height', 'alt']) if (!p[k]) throw new Error(`${p.slug ?? '?'}: no ${k}`);
  const loop = p.kind === 'loop';
  if (loop && !p.video) throw new Error(`${p.slug}: a loop needs a video`);
  const size = `width="${p.width}" height="${p.height}"`;
  const poster = url(p.slug, p.poster);
  const video = loop ? url(p.slug, p.video) : '';
  // The poster is a lazy image under the video, because a poster attribute is always fetched at once.
  return [
    `    <li style="--r:${(p.width / p.height).toFixed(4)}"><a href="${video || poster}" id="work-${esc(p.slug)}">`,
    `      <span class="frame"><img src="${poster}" ${size} alt="${esc(p.alt)}" loading="lazy" decoding="async">`
      + (loop ? `<video src="${video}" ${size} muted loop playsinline preload="none" aria-hidden="true" tabindex="-1"></video>` : '') + '</span>',
    `      <strong>${esc(p.title)}</strong> <span class="line">${esc(p.line)}</span>`,
    '    </a></li>',
  ].join('\n');
};

const html = [START, '  <ul class="work">', ...pieces.map(tile), '  </ul>', END].join('\n');

const page = readFileSync(pagePath, 'utf8');
const a = page.indexOf(START), b = page.indexOf(END);
if (a < 0 || b < 0) throw new Error('work markers missing from site/index.html');
writeFileSync(pagePath, page.slice(0, a) + html + page.slice(b + END.length));
console.log(`work: ${pieces.length} pieces rendered`);
