import { readFileSync } from 'node:fs';

export const name = 'text-cursor';
export const title = '字を入れる場所は OS の反転カーソルに頼らない';

export default function (t) {
  const css = readFileSync(new URL('../../web/style.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const declaration = /--text-cursor\s*:\s*url\("data:image\/svg\+xml,([^"\n]+)"\)\s+12\s+12\s*;/.exec(css);
  t.ok('テキストカーソルは SVG の実色カーソル（hotspot は中央）', Boolean(declaration));
  const svg = declaration ? decodeURIComponent(declaration[1]) : '';
  t.ok('白い縁取りと濃い芯を持ち、明るい面でも暗い面でも見える',
    /stroke='#ffffff'/.test(svg) && /stroke-width='5'/.test(svg) && /stroke='#000000'/.test(svg) && /stroke-width='2'/.test(svg), svg);
  const editable = ':is(input:not([type=checkbox],[type=radio],[type=range],[type=file],[type=button],[type=submit],[type=reset],[type=image],[type=color]),textarea,[contenteditable]:not([contenteditable="false"])):not(:disabled):not([aria-disabled="true"])';
  t.ok('input・textarea・contenteditable は OS の text カーソルではなく SVG を使う',
    css.includes(`${editable}{cursor:var(--text-cursor),text}`));
  const composer = /:is\(#prompt,#thPrompt,#chFeedPrompt,#wkPrompt\)\{[^}]*/.exec(css)?.[0] ?? '';
  t.ok('会話の入力欄も SVG を使う', /cursor:var\(--text-cursor\),text/.test(composer), composer);
  t.ok('会話の入力欄に裸の text カーソルを残さない', !/cursor:text\b/.test(composer), composer);
}
