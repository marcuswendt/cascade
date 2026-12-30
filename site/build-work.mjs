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
const { groups } = JSON.parse(readFileSync(listPath, 'utf8'));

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
  if (p.ground && !/^#[0-9a-f]{3,8}$/i.test(p.ground)) throw new Error(`${p.slug}: ground must be a hex colour`);
  // Pictures fill the tile; fit "contain" shows the whole picture on its ground colour.
  const whole = p.fit === 'contain' ? ` whole"${p.ground ? ` style="background:${p.ground}"` : ''}` : '"';
  const poster = url(p.slug, p.poster);
  const video = loop ? url(p.slug, p.video) : '';
  // The poster is a lazy image under the video, because a poster attribute is always fetched at once.
  return [
    `    <li><a href="${video || poster}" id="work-${esc(p.slug)}">`,
    `      <span class="frame${whole}><img src="${poster}" ${size} alt="${esc(p.alt)}" loading="lazy" decoding="async">`
      + (loop ? `<video src="${video}" ${size} muted loop playsinline preload="none" aria-hidden="true" tabindex="-1"></video>` : '') + '</span>',
    `      <strong>${esc(p.title)}</strong> <span class="line">${esc(p.line)}</span>`,
    '    </a></li>',
  ].join('\n');
};

const group = (g) => [
  `  <h3 class="group" id="group-${esc(g.slug)}">${esc(g.title)}</h3>`,
  `  <ul class="work" aria-labelledby="group-${esc(g.slug)}">`,
  ...g.pieces.map(tile),
  '  </ul>',
].join('\n');

const html = [START, ...groups.map(group), END].join('\n');

const page = readFileSync(pagePath, 'utf8');
const a = page.indexOf(START), b = page.indexOf(END);
if (a < 0 || b < 0) throw new Error('work markers missing from site/index.html');
writeFileSync(pagePath, page.slice(0, a) + html + page.slice(b + END.length));
console.log(`work: ${groups.flatMap((g) => g.pieces).length} pieces in ${groups.length} groups rendered`);
