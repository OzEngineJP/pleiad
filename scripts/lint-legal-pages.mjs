import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export const legalLimits = 'docs/legal-limits.json';
export const legalSpec = 'docs/specs/public-site.md';
export const pages = { ja: 'site/privacy/index.html', en: 'site/en/privacy/index.html' };
const contact = { ja: '運営者と問い合わせ', en: 'Operator and contact' };

export function rules(spec) {
  const section = spec.replace(/\r\n/g, '\n').split(/^## 法的なページ *$/m)[1]?.split(/^##? /m)[0].trim();
  if (!section) throw new Error(legalSpec + ': 「法的なページ」の決まりがありません');
  return section;
}

// Inline tags can split a word. Only block boundaries and line breaks add spaces.
function visible(node) {
  const text = [...node.childNodes].map(child => child.nodeType === 3 ? child.data
    : child.nodeType === 1 ? visible(child) : '').join('');
  return /^(P|H[1-6]|BR|DIV|SECTION|LI|TD|TH|TR|UL|OL|TABLE|ARTICLE|DT|DD)$/.test(node.tagName)
    ? ' ' + text + ' ' : text;
}

const normalize = text => text.replace(/\s+/g, ' ').trim();
const months = 'January February March April May June July August September October November December'.split(' ');

function parse(html, lang) {
  const { JSDOM } = require('jsdom');
  const main = JSDOM.fragment(html).querySelector('main');
  if (!main) throw new Error(pages[lang] + ': main がありません');
  main.querySelectorAll('script,style,template,[hidden],noscript').forEach(node => node.remove());
  for (const node of main.querySelectorAll('[style]')) {
    if (node.style.display === 'none' || node.style.visibility === 'hidden') node.remove();
  }
  const text = normalize(visible(main));
  const headings = [...main.querySelectorAll('h2')].map(node => normalize(visible(node)));
  const meta = main.querySelector('.legal-meta');
  const info = meta ? normalize(visible(meta)) : '';
  const version = (lang === 'ja' ? /第 *(\d+(?:\.\d+)*) *版/ : /Version (\d+(?:\.\d+)*)\b/).exec(info)?.[1];
  const dates = lang === 'ja'
    ? [...info.matchAll(/(\d{4}) *年 *(\d+) *月 *(\d+) *日/g)].map(([, y, m, d]) => [y, +m, +d])
    : [...info.matchAll(/([A-Z][a-z]+) (\d+), (\d{4})/g)].map(([, m, d, y]) => [y, months.indexOf(m) + 1, +d]);
  if (!version || dates.length !== 2 || dates.some(([, m, d]) => !m || m > 12 || !d || d > 31)) {
    throw new Error(pages[lang] + ': 版・制定日・改定日を読み取れません');
  }
  const [established, revised] = dates.map(date => date.join('-'));
  return { text, headings, version, established, revised };
}

// 第 2.1 版で保存先の国が確約されないことを説明した英文だけ、1 回分を除く。
const existingRegion = 'Backups are stored in the Asia-Pacific (APAC) region (the region is a best-effort placement and the country is not guaranteed)';
const segmenter = new Intl.Segmenter('ja', { granularity: 'word' });

function containsName(text, name) {
  const literal = name.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  if (/^[\w ]+$/.test(name)) return new RegExp('\\b' + literal + '\\b', 'iu').test(text);
  if (!text.includes(name)) return false;
  const words = segmenter.segment(text);
  for (const { index } of text.matchAll(new RegExp(literal, 'gu'))) {
    const end = index + name.length;
    if (words.containing(index).index === index && (end === text.length || words.containing(end).index === end)) return true;
  }
  return false;
}

export function checkPages(config, read, before) {
  const errors = [];
  const current = {};
  for (const [lang, file] of Object.entries(pages)) {
    current[lang] = parse(read(file), lang);
    const { text, headings, version, revised } = current[lang];
    const bytes = Buffer.byteLength(text);
    const limit = config.bytes[lang];
    if (!Number.isSafeInteger(limit) || bytes > limit) errors.push(file + ': ' + bytes + ' bytes / 上限 ' + limit);
    const checked = lang === 'en' ? text.replace(existingRegion, ' ') : text;
    for (const name of config.forbidden) {
      if (containsName(checked, name)) errors.push(file + ': 本文に書かない名前 ' + name);
    }
    if (headings.at(-1)?.replace(/^\d+\.\s*/, '') !== contact[lang]) errors.push(file + ': 最後の h2 は ' + contact[lang]);
    if (before) {
      const old = parse(before(file), lang);
      if (old.text !== text && (old.version === version || old.revised === revised)) {
        errors.push(file + ': 本文を変えたら版と改定日を両方更新してください');
      }
    }
  }
  const { ja, en } = current;
  if (ja.headings.length !== en.headings.length) errors.push('日英の h2 の数が違います');
  if (ja.version !== en.version) errors.push('日英の版が違います');
  if (ja.established !== en.established) errors.push('日英の制定日が違います');
  if (ja.revised !== en.revised) errors.push('日英の改定日が違います');
  return errors;
}
