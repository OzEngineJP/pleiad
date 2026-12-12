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

function body(html) {
  const { JSDOM } = require('jsdom');
  const main = JSDOM.fragment(html).querySelector('main');
  if (!main) return { main, text: '' };
  main.querySelectorAll('script,style,template,[hidden],noscript').forEach(node => node.remove());
  for (const node of main.querySelectorAll('[style]')) {
    if (node.style.display === 'none' || node.style.visibility === 'hidden') node.remove();
  }
  return { main, text: normalize(visible(main)) };
}

function metadata(main, lang) {
  if (!main) throw new Error(pages[lang] + ': main がありません');
  const meta = main.querySelector('.legal-meta');
  const info = meta ? normalize(visible(meta)) : '';
  const version = (lang === 'ja' ? /第 *(\d+(?:\.\d+)*) *版/ : /Version (\d+(?:\.\d+)*)\b/).exec(info)?.[1];
  const dates = lang === 'ja'
    ? [...info.matchAll(/(\d{4}) *年 *(\d+) *月 *(\d+) *日/g)].map(([, y, m, d]) => [y, +m, +d])
    : [...info.matchAll(/([A-Z][a-z]+) (\d+), (\d{4})/g)].map(([, m, d, y]) => [y, months.indexOf(m) + 1, +d]);
  const labeled = pattern => {
    const hit = pattern.exec(info);
    return hit && (lang === 'ja' ? [hit[1], +hit[2], +hit[3]] : [hit[3], months.indexOf(hit[1]) + 1, +hit[2]]);
  };
  // 第 2.1 版より前の meta には「前回の改定日」もある。比較に読む古いページでは、制定日と今の版の改定日を文から引く
  const pair = lang === 'ja'
    ? [labeled(/制定日は *(\d{4}) *年 *(\d+) *月 *(\d+) *日/), labeled(/改定日・適用日は *(\d{4}) *年 *(\d+) *月 *(\d+) *日/)]
    : [labeled(/established on *([A-Z][a-z]+) (\d+), (\d{4})/), labeled(/was revised and takes effect on *([A-Z][a-z]+) (\d+), (\d{4})/)];
  const valid = date => date && date[1] >= 1 && date[1] <= 12 && date[2] >= 1 && date[2] <= 31;
  const [established, revised] = pair.every(valid) ? pair : dates.length === 2 && dates.every(valid) ? dates : [];
  if (!version || !established || !revised) {
    throw new Error(pages[lang] + ': 版・制定日・改定日を読み取れません');
  }
  return {
    version,
    established: established[0] * 10000 + established[1] * 100 + established[2],
    revised: revised[0] * 10000 + revised[1] * 100 + revised[2],
  };
}

function newerVersion(version, previous) {
  const next = version.split('.').map(BigInt);
  const old = previous.split('.').map(BigInt);
  for (let i = 0; i < Math.max(next.length, old.length); i++) {
    const difference = (next[i] ?? 0n) - (old[i] ?? 0n);
    if (difference !== 0n) return difference > 0n;
  }
  return false;
}

function containsName(text, name) {
  return /^[a-z0-9 ]+$/i.test(name) ? new RegExp('\\b' + name + '\\b', 'i').test(text) : text.includes(name);
}

export function comparePage(lang, read, before) {
  const file = pages[lang];
  const page = body(read(file));
  const old = before && body(before(file));
  return { page, old, changed: Boolean(old && old.text !== page.text) };
}

export function checkPages(config, read, before) {
  const errors = [];
  const current = {};
  for (const [lang, file] of Object.entries(pages)) {
    const { page, old, changed } = comparePage(lang, read, before);
    const { main, text } = page;
    current[lang] = metadata(main, lang);
    const { version, revised } = current[lang];
    const headings = [...main.querySelectorAll('h2')].map(node => normalize(visible(node)));
    current[lang].headings = headings;
    const bytes = Buffer.byteLength(text);
    const limit = config.bytes[lang];
    if (!Number.isSafeInteger(limit) || bytes > limit) errors.push(file + ': ' + bytes + ' bytes / 上限 ' + limit);
    for (const name of config.forbidden) {
      if (containsName(text, name)) errors.push(file + ': 本文に書かない名前 ' + name);
    }
    if (headings.at(-1)?.replace(/^\d+\.\s*/, '') !== contact[lang]) errors.push(file + ': 最後の h2 は ' + contact[lang]);
    if (changed) {
      const previous = metadata(old.main, lang);
      if (!newerVersion(version, previous.version)) errors.push(file + ': 本文を変えたら版を ' + previous.version + ' より上げてください');
      if (revised < previous.revised) errors.push(file + ': 改定日を前の版より早くすることはできません');
    }
  }
  const { ja, en } = current;
  if (ja.headings.length !== en.headings.length) errors.push('日英の h2 の数が違います');
  if (ja.version !== en.version) errors.push('日英の版が違います');
  if (ja.established !== en.established) errors.push('日英の制定日が違います');
  if (ja.revised !== en.revised) errors.push('日英の改定日が違います');
  return errors;
}
