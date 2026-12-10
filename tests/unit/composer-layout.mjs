// 入力欄と上端の見直し（docs/design-system.md「入力欄と上端」「入力欄の設定」）。
//   - 字の欄の上限（マウス 10 行・タッチ 6 行・画面の 40%）、モデルのチップの「名前 · 段」の分け方
//   - 添付の出どころを選ばせる接続の判定（plyRemote・osActions === false）と札の出どころ
//   - ホストのファイルの面のパンくず・パスのつなぎ方
//   - 規則が載っているか（箱・1 行・チップの字をそろえる・700px 以下のタイトル行・塗りをやめた帯）。見た目は tests/browser と手で確かめる
import fs from 'node:fs';
import { promptMaxHeight, PROMPT_LINES, splitChipLabel, attachSources, attachOrigin, attachFolderHints, crumbs, joinPath } from '../../web/composer-layout.mjs';

export const name = 'composer-layout';
export const title = '入力欄と上端: 字の欄の上限・チップの字・添付の出どころ・パンくず・規則';

export default async function (t) {
  // ---- 字の欄の上限
  t.ok('上限の行数はマウス 10・タッチ 6', PROMPT_LINES.mouse === 10 && PROMPT_LINES.touch === 6);
  t.ok('マウス: 22.4px × 10 行 + 余白 12px', promptMaxHeight({ line: 22.4, pad: 12, touch: false, viewport: 2000 }) === 236);
  t.ok('タッチ: 24px × 6 行 + 余白 12px', promptMaxHeight({ line: 24, pad: 12, touch: true, viewport: 2000 }) === 156);
  t.ok('画面が低い（キーボード）ときは画面の 40% で止める', promptMaxHeight({ line: 24, pad: 12, touch: true, viewport: 300 }) === 120);
  t.ok('それでも 1 行より低くはしない', promptMaxHeight({ line: 24, pad: 12, touch: true, viewport: 50 }) === 36);

  // ---- モデルのチップ
  t.ok('「名前 · 段」は最後の区切りで分ける（段は削らない側）', JSON.stringify(splitChipLabel('Opus 5.5 · high')) === JSON.stringify({ head: 'Opus 5.5', tail: ' · high' }));
  t.ok('区切りが無ければ全部が名前', JSON.stringify(splitChipLabel('既定（agy の設定）')) === JSON.stringify({ head: '既定（agy の設定）', tail: '' }));
  t.ok('接続先 · モデル · 段は段だけを後ろに残す', splitChipLabel('OpenRouter · Kimi K2 · high').head === 'OpenRouter · Kimi K2');

  // ---- 添付の出どころ
  const HOST = 'trleh4p5diok2b3hxpcck5nsba';
  t.ok('デスクトップ版のリモートの窓: 選ばせる（フォルダーを送るも）', JSON.stringify(attachSources({ remote: { hostId: HOST, shell: 'desktop' } })) === '{"folder":true}');
  t.ok('モバイル版の殻: 選ばせる（フォルダーを送るは出さない）', JSON.stringify(attachSources({ remote: { hostId: HOST, shell: 'mobile' } })) === '{"folder":false}');
  t.ok('ホストの画面ではないブラウザー（osActions === false）: 選ばせる', JSON.stringify(attachSources({ osActions: false })) === '{"folder":false}');
  t.ok('ホストの画面（osActions === true）・まだ分からない: 選ばせない（クリップはすぐファイルを選ぶ）',
    attachSources({ osActions: true }) === null && attachSources({}) === null && attachSources({ remote: {}, osActions: undefined }) === null);
  const on = { folder: false };
  t.ok('札の出どころ: 印があればそれ', attachOrigin({ from: 'host' }, on) === 'host' && attachOrigin({ from: 'device' }, on) === 'device');
  t.ok('札の出どころ: 印の無い古い下書きは画像だけ端末', attachOrigin({ dataUri: 'data:image/png;base64,' }, on) === 'device' && attachOrigin({ path: 'x' }, on) === null);
  t.ok('札の出どころ: 選べない接続（ホストの画面）では付けない', attachOrigin({ from: 'host' }, null) === null);

  // ---- 同じ名前の札に添えるフォルダー
  const hints = (items, o) => JSON.stringify(attachFolderHints(items, o));
  t.ok('名前が重ならない札には添えない', hints([{ name: 'a.md', path: String.raw`D:\x\a.md` }, { name: 'b.md', path: String.raw`D:\y\b.md` }]) === '["",""]');
  t.ok('名前が重なった札には親のフォルダー', hints([{ name: 'r.md', path: String.raw`D:\dev\temporary\r.md` }, { name: 'r.md', path: 'D:/dev/temporary/reports/r.md' }, { name: 'd.md', path: String.raw`D:\d.md` }]) === '["temporary","reports",""]');
  t.ok('親まで同じなら違いが出るところまで遡る（a/x と b/x）', hints([{ name: 'f.md', path: '/p/a/x/f.md' }, { name: 'f.md', path: '/p/b/x/f.md' }]) === '["a/x","b/x"]');
  t.ok('名前の大文字・小文字は同じとみなす', hints([{ name: 'F.md', path: '/a/F.md' }, { name: 'f.md', path: '/b/f.md' }]) === '["a","b"]');
  t.ok('端末から送った札は「この端末」を場所にする', hints([{ name: 'f.png', path: '/data/uploads/_new/2026_f.png', from: 'device' }, { name: 'f.png', path: '/home/me/f.png', from: 'host' }], { deviceLabel: 'この端末' }) === '["この端末","me"]');
  t.ok('置き場まで同じなら添えない', hints([{ name: 'f.png', path: '/u/1_f.png', from: 'device' }, { name: 'f.png', path: '/u/2_f.png', from: 'device' }], { deviceLabel: 'この端末' }) === '["",""]');

  // ---- パンくず
  t.ok('Windows のパンくず: ドライブから', JSON.stringify(crumbs('D:\\dev\\pleiad')) === JSON.stringify([{ name: 'D:', path: 'D:\\' }, { name: 'dev', path: 'D:\\dev' }, { name: 'pleiad', path: 'D:\\dev\\pleiad' }]), JSON.stringify(crumbs('D:\\dev\\pleiad')));
  t.ok('Windows のドライブの根', JSON.stringify(crumbs('C:\\')) === JSON.stringify([{ name: 'C:', path: 'C:\\' }]));
  t.ok('POSIX のパンくず: / から', JSON.stringify(crumbs('/home/me')) === JSON.stringify([{ name: '/', path: '/' }, { name: 'home', path: '/home' }, { name: 'me', path: '/home/me' }]));
  t.ok('パスをつなぐ（区切りはパスに合わせる・根の区切りを重ねない）', joinPath('D:\\dev', 'a.txt') === 'D:\\dev\\a.txt' && joinPath('C:\\', 'x') === 'C:\\x' && joinPath('/', 'etc') === '/etc' && joinPath('/home/me', 'a') === '/home/me/a');

  // ---- 規則が載っているか
  const css = fs.readFileSync(new URL('../../web/style.css', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
  const box = html.slice(html.indexOf('class="cbox"'), html.indexOf('id="cwdPop"'));
  const crow = box.slice(box.indexOf('class="crow"'));
  t.ok('箱の中は 字の欄 → チップと送信の行（「添付 N 件 ▾」の行は無い）', box.indexOf('id="prompt"') < box.indexOf('class="crow"') && !box.includes('id="attached"') && !/att-entry/.test(box));
  t.ok('行は ＋ → 宛先とモデル → 作業ディレクトリ → … → 送信。承認モードのチップは無い（モデルの面の区分け）',
    ['id="attach"', 'id="modelChip"', 'id="cwdChip"', 'class="crow-gap"', 'id="abort"', 'id="send"'].every((k, i, a) => crow.includes(k) && (i === 0 || crow.indexOf(a[i - 1]) < crow.indexOf(k)))
      && !html.includes('id="modeChip"') && !html.includes('id="modePop"') && /class="btn btn-icon attach-plus" id="attach"/.test(crow));
  t.ok('＋は開いている間 45° 回って × に（aria-expanded。動きを減らす設定では回さない）', /\.attach-plus\[aria-expanded=true\] svg\.i\{[^}]*rotate\(45deg\)/.test(css)
    && /@media \(prefers-reduced-motion:reduce\)\{\.attach-plus svg\.i\{transition:none\}\}/.test(css));
  t.ok('承認モードの印は既定でないときだけ --ink-blue、Bypass は強い字', /\.chip \.mk\{[^}]*color:var\(--ink-blue\)/.test(css) && /\.chip \.mk\.danger\{color:var\(--ink-strong\)\}/.test(css));
  t.ok('字の欄は 1 行から（編集欄の最小の高さは 1 行。上限は fitPrompt が max-height で決める）', /<div id="prompt"/.test(html) && /:is\(#prompt,#thPrompt,#chFeedPrompt,#wkPrompt\)\{[^}]*min-height:calc\(1\.6em \+ 12px\)/.test(css) && /:is\(#prompt,#thPrompt,#chFeedPrompt,#wkPrompt\)\{[^}]*overflow-y:auto/.test(css));
  t.ok('作業ディレクトリのチップは等幅にしない（逸脱 a）', /id="cwdChip"/.test(html) && !/class="chip mono/.test(html) && !/\.chip\.mono\{/.test(css));
  t.ok('チップの行は折り返さない（700px 以下の flex-wrap:wrap を外した）', /\.crow\{[^}]*flex-wrap:nowrap/.test(css) && !/\.crow\{flex-wrap:wrap\}/.test(css));
  const chip = /\n\.chip\{([^}]*)\}/.exec(css)?.[1] ?? '';
  t.ok('チップは 3 つとも同じ字（本文の書体・14px・400）と高さ 30px・余白 0 8px', /font:400 var\(--fs\)\/1\.5 var\(--font\)/.test(chip) && /height:30px/.test(chip) && /padding:0 8px/.test(chip), chip);
  t.ok('Bypass は太字にしない（逸脱 b）', /\.chip\.danger\{color:var\(--ink-strong\)\}/.test(css) && !/\.chip\.danger\{[^}]*font-weight/.test(css));
  t.ok('1 行に収める順: 承認モードの短い名前 → モデルの段を外す → モデル名 → 作業ディレクトリ（fitRow の印と縮める比）',
    /\.crow\.fit-short \.chip\.mode \.v \.short\{display:inline\}/.test(css) && /\.crow\.fit-noef \.chip \.v \.ef\{display:none\}/.test(css)
      && /\.crow\.measuring > \*\{flex-shrink:0\}/.test(css) && /\.chip\.model\{flex-shrink:20\}/.test(css) && /\.chip\.folder\{flex-shrink:1\}/.test(css) && /\.chip\.mode\{flex-shrink:0\}/.test(css));
  const controlsSrc = fs.readFileSync(new URL('../../web/composer-controls.mjs', import.meta.url), 'utf8');
  const placeSrc = fs.readFileSync(new URL('../../web/ui/composer/WorkspacePlacePop.tsx', import.meta.url), 'utf8');
  t.ok('名前の最小の幅は作業ディレクトリ 9 → 7 字・宛先とモデル 6 字（bot なしのモデル名は 4 字）まで。それより削らず、作業ディレクトリ → 承認モード → 宛先とモデルの順にアイコンだけ',
    /\[\[9, 6\], \[7, bot \? 6 : 4\]\]/.test(controlsSrc) && /fit-short/.test(controlsSrc) && /fit-noef/.test(controlsSrc) && /fit-nomodel/.test(controlsSrc)
      && /\["fit-cwd-icon", "fit-mode-icon", "fit-model-icon"\]/.test(controlsSrc));
  t.ok('名前の最小の幅は先頭 N 字と … を実際の書体で測る（ch では「Smart 3.5」の 4 字が「Sm…」になり、アイコンだけにする段へ進まなかった。画面の順は tests/browser/composer-fit.cjs）',
    /measureText\(`\$\{chars\.slice\(0, n\)\.join\(""\)\}…`\)/.test(controlsSrc) && !/calc\(\$\{frame\}px \+ \$\{ch\}ch\)/.test(controlsSrc));
  const threadSrc = fs.readFileSync(new URL('../../web/ui/channels/ChannelComposer.tsx', import.meta.url), 'utf8');
  // 例外は 1 つ: いま動いているエージェントとモデルを見せる読むだけの札（承認済み 2026-12-01。選ぶ口ではない）。tests/unit/channels-agent-run.mjs
  t.ok('スレッドの入力欄は選ぶチップを持たない（宛先・承認モードは無く、作業場所のボタンはメインを「この PC」に固定して触れてよいフォルダーだけを出す。ほかは読むだけのモデルの札 1 つ）',
    !/const UNUSED = \[[^\]]*'cwdChip'\]/.test(threadSrc) && !/'modelChip'\]/.test(threadSrc) && /els\.modelChip\.hidden = true/.test(threadSrc)
      && /mainLocked: state\.place\.mainLocked \?\? true/.test(threadSrc) && !/destChip|modeChip|fitComposerRow/.test(threadSrc));
  const hideFn = controlsSrc.slice(controlsSrc.indexOf('hide(returnFocus = true) {'), controlsSrc.indexOf('place() {'));
  t.ok('面を閉じたら（Esc・面の外・チップのどれでも hide を通る）onHide を呼ぶ。モデルの面の 2 段目の Esc は閉じずに 1 段目へ戻る', /onHide\?\.\(\);/.test(hideFn)
    && /export function panel\(chip, pop, \{[^}]*onHide[^}]*\}\)/.test(controlsSrc) && /if \(e\.key === "Escape"\) \{[\s\S]{0,800}?if \(v && v\.view !== "top"\) \{[\s\S]{0,400}?return;\s*\}\s*self\.hide\(\);/.test(controlsSrc) && /openPanel\.hide\(false\)/.test(controlsSrc));
  t.ok('作業ディレクトリの面を閉じたら確かめている途中のパスを取り消す（閉じた後に通って変わっていた）',
    /const folder = panel\(chips\.cwd, pops\.cwd, \{[\s\S]{0,300}?onHide: \(\) => reactPlace\.cancel\(\)/.test(controlsSrc)
      && /cancel\(\) \{ state\.seq\+\+; \}/.test(placeSrc)
      && /found = await state\.listFolders\(value\);[\s\S]*?if \(mine !== state\.seq\) return;\s*settle\(\);\s*setCheck\(null\);[\s\S]*?commit\(/.test(placeSrc));
  t.ok('タッチではチップも 36px', /@media \(pointer:coarse\)\{[^@]*\.chip\{height:36px\}/s.test(css));
  t.ok('480px 以下は ▾ を省く', /@media \(max-width:480px\)\{[^@]*\.chip svg\.caret\{display:none\}/s.test(css));
  // 中断は全幅で同じ形（面なしの灰色の塗りの四角・送信と同じ高さの押せる箱・字なし。承認済み 2026-12-09）。480px 以下で別の形にしない
  t.ok('中断は全幅で、面なしの灰色（＋・▾ と同じ .btn の素の色）の塗りの四角（PC 12px・スマホ 14px）を、送信と同じ高さの箱（34px・タッチ 36px・スマホ 44px）に置く。字は出さない',
    /\n\.abort\{[^}]*width:34px;height:34px[^}]*border-radius:var\(--r-s\)\}/.test(css)
      && /\n\.abort svg\.i\{[^}]*width:12px;height:12px;fill:currentColor;stroke:none\}/.test(css)
      && /\n\.abort:active\{background:var\(--surface-3\);color:var\(--ink\)\}/.test(css)
      && /@media \(max-width:700px\)\{[^@]*\.abort svg\.i\{width:14px;height:14px\}/s.test(css)
      && /\.send,\.abort\{width:36px;height:36px\}/.test(css)
      && /\.crow > :is\(\.btn-icon,\.send,\.abort\)\{width:var\(--hit\)/.test(css)
      && !/\.abort span/.test(css) && !/\.abort\{[^}]*(background|color):/.test(css)
      && /class="btn abort" id="abort"/.test(html) && !/class="[^"]*btn-quiet[^"]*abort/.test(html)
      && /id="abort"[^>]*data-i18n-aria-label="chat\.composer\.abort"/.test(html) && !/id="abort"[^>]*>[^<]*<svg[^>]*>.*<\/svg><span/.test(html));
  t.ok('送信の右の ▾ はブラウザーの既定の地を出さない（面なし。触れたときだけ --surface-2）', /\n\.send-more\{[^}]*background:transparent[^}]*\}/.test(css) && /\.send-more:hover,\.send-more\[aria-expanded=true\]\{background:var\(--surface-2\)/.test(css));
  t.ok('700px 以下は行に「保存済み」を出さず、失敗はチップの行の上の一行に（行の隙間では文が途中で切れた）',
    /@media \(max-width:700px\)\{[^@]*\.crow \.draft-saved\{display:none\}[^@]*\.draft-fail:not\(\[hidden\]\)\{display:flex\}/s.test(css)
      && /\n\.draft-fail\{display:none;/.test(css)
      && box.indexOf('id="draftFail"') > box.indexOf('id="prompt"') && box.indexOf('id="draftFail"') < box.indexOf('class="crow"')
      && /id="draftFail"[^>]*role="status"[^>]*hidden/.test(html) && /id="draftFailRetry"[^>]*data-i18n="chat\.draft\.retry"/.test(html));
  const clientSrc = fs.readFileSync(new URL('../../web/ui/data/conversation-drafts.mjs', import.meta.url), 'utf8');
  const noteFn = clientSrc.slice(clientSrc.indexOf('function setDraftNote('), clientSrc.indexOf('function loadDraft('));
  t.ok('保存の失敗の一行は failed のときだけ出し、字はそのときに入れる（読み上げのため）',
    /setShownOnChange\(fail, failed/.test(noteFn) && /failText\.textContent = t\("chat\.draft\.saveFailedNote"\)/.test(noteFn) && /failText\.textContent = ""/.test(noteFn)
      && /\$\("draftFailRetry"\)\.onclick = \(\) => \{ \$\("prompt"\)\.focus\(\); saveDraft\(\)/.test(clientSrc));
  const locales = ['ja', 'en'].map((l) => JSON.parse(fs.readFileSync(new URL(`../../web/locales/${l}/ui.json`, import.meta.url), 'utf8')).chat.draft);
  t.ok('文言（下書きを保存できなかった一行・再試行）は ja・en の辞書にある', locales.every((d) => d.saveFailedNote && d.retry));
  t.ok('700px 以下は題（✦ を含む）を頭に出さず ⋮ の中へ（プラグインの字・件数の畳みは無い）', /main > \.top > \.title-col > #conversationTitle\{display:none\}/.test(css) && !/\.ctxlink/.test(css));
  t.ok('モバイル版の殻・リモートの窓の 700px 以下はタイトルの下の添え字（モバイルの帯は 701px 以上だけ）', /@media \(max-width:700px\)\{[^@]*:root\.remote \.host-sub\{display:inline-flex\}/s.test(css)
    && /@media \(min-width:701px\)\{[^@]*:root\.remote-mobile \.host-bar\{display:flex/s.test(css));
  t.ok('リモートの帯を塗らない（--fill-primary を帯・殻の帯に使わない）', !/:root\.remote \.titlebar\{[^}]*fill-primary/.test(css) && !/\.host-bar\{[^}]*fill-primary/.test(css));
  t.ok('リモートの窓の帯・脇・タイトル行はホストと同じ構造（リモート専用の配置ルールは無い。2026-11-09 承認）',
    !/:root\.desktop\.remote[^\n{]*titlebar|:root\.desktop\.remote #sidebar|:root\.desktop\.remote[^\n{]*\.top\{position:fixed/.test(css));
  // サイドバーのリモート印・窓は U-5-1 で撤去済み
  t.ok('デスクトップ版のサイドバーリモート印・Plus の浮く窓のスタイルは無い',
    !/#sidebar > \.remote-badge/.test(css) && !/\.remote-pop\b/.test(css) && !/\.win-layer\b/.test(css));
  t.ok('簡易ブラウザーの行の輪は内側に描く（一覧のスクロールの箱の端で切れていた）', /\.cbrowse \.copt:focus-visible\{outline-offset:-2px\}/.test(css));
  // ---- 700px 以下の浮かせた頭と丸い入力欄（承認済み 2026-12-10。見た目は temporary の前後の画像で確かめる）
  const navCss = fs.readFileSync(new URL('../../web/conversation-nav.css', import.meta.url), 'utf8');
  const threadJs = fs.readFileSync(new URL('../../web/channels/thread.mjs', import.meta.url), 'utf8');
  const feedJs = fs.readFileSync(new URL('../../web/channels/feed.mjs', import.meta.url), 'utf8');
  const threadCss = fs.readFileSync(new URL('../../web/channels-thread.css', import.meta.url), 'utf8');
  const feedCss = fs.readFileSync(new URL('../../web/channels-feed.css', import.meta.url), 'utf8');
  t.ok('浮かせた頭（≡・⋮・✕）は z-index:1 で、ログの中の札（コードの写し・最新へ・地図など）は .log-frame の isolation に閉じるので頭の下に潜らない',
    /@media \(max-width:700px\)\{\s*main > \.top,\.ch-thread \.th-top\{position:absolute;z-index:1;/.test(css)
      && /\n\.log-frame\{[^}]*position:relative;isolation:isolate/.test(navCss)
      && /<div class="log-frame" id="logFrame"/.test(html) && threadJs.includes("el('div', 'log-frame th-frame')"));
  // 2026-12-10: 頭には 64px・0.9 始まりのグラデーションを戻す。100% の平らな帯は置かず、小さな丸いボタンは影でなくグラデーションで浮かせる
  const mobileHead = css.match(/@media \(max-width:700px\)\{\s*main > \.top,\.ch-thread \.th-top\{[^}]*\}/)?.[0] ?? '';
  t.ok('浮かせた頭は 64px・0.9 始まりの共通の薄れ方のグラデーション。≡・⋮・✕ は --surface-float の浮く面で、影は付けない',
    /background:linear-gradient\(var\(--scrim-stops\)\)/.test(mobileHead) && !/background:transparent/.test(mobileHead)
      && /:is\(main > \.top,\.ch-thread \.th-top\) :is\(\.side-opener,\.more-btn,\.th-close\),\s*main > \.top \.title-sub:has\(> :not\(\[hidden\]\)\)\{background:var\(--surface-float\);box-shadow:none/.test(css)
      && /:is\(\.log-frame,main > \.top,\.th-top,\.composer\)\{--surface-float:/.test(navCss));
  const tokenCss = fs.readFileSync(new URL('../../web/tokens.css', import.meta.url), 'utf8');
  t.ok('グラデーションは共通の 2 つの変数（始まりの不透明度 0.9 と薄れ方）で、100% の平らな帯を持たない',
    /--scrim-a:\.9/.test(tokenCss) && /--scrim-stops:color-mix/.test(tokenCss)
      && /transparent 100%/.test(tokenCss) && !/--scrim-stops:[^;]*100% 100%/.test(tokenCss));
  t.ok('チャット・スレッド・チャンネルの流れの入力欄は履歴に重ね、下のグラデーションは丸い入力欄の上端で切り替える',
    /:is\(#composer,\.th-composer\)\{position:absolute;left:0;right:0;bottom:0;pointer-events:none;--composer-pill-top:0px;\s*background:linear-gradient\(to top,var\(--scrim-stops\)\) top\/100% var\(--composer-pill-top\) no-repeat/.test(css)
      && /linear-gradient\(var\(--scrim-solid\),var\(--scrim-solid\)\) bottom\/100% calc\(100% - var\(--composer-pill-top\)\) no-repeat/.test(css)
      && threadJs.includes('watchComposerOverlay({') && feedJs.includes('watchComposerOverlay({')
      && /padding-bottom:calc\(12px \+ var\(--composer-h,0px\)\)/.test(threadCss) && /padding-bottom:calc\(12px \+ var\(--composer-h,0px\)\)/.test(feedCss));
  t.ok('最新へと作業ボタンは浮く面の色を保ち、影は付けない',
    /\.nav-latest\{[^}]*background:var\(--surface-float\);color:var\(--ink\);box-shadow:none/.test(navCss)
      && /\.strip-chip\{[^}]*background:var\(--surface-float\);[^}]*box-shadow:none/.test(css)
      && /\.bg-chip\{background:var\(--surface-float\)\}/.test(css));
  t.ok('丸のままの再開は 44px の箱に印だけ（言葉は右端の 2 つぶんの余白に収まらない）。名前は aria-label に残る',
    /\.cbox\[data-pill=closed\] > \.crow > \.resume\{width:var\(--hit\);height:var\(--hit\);padding:0/.test(css)
      && /\.cbox\[data-pill=closed\] > \.crow > \.resume span\{display:none\}/.test(css)
      && /:is\(\.abort,\.resume\):not\(\[hidden\]\)\) :is\(#prompt,#thPrompt,#chFeedPrompt\)\{--pill-pr:calc\(96px - 88px \* var\(--pill-t\)\)\}/.test(css)
      && /id="resume"[^>]*data-i18n-aria-label="interrupt\.resume"/.test(html));
  const focusOnOpen = /const focusOnOpen = \(\) => \{ if \(!\(narrow\.matches && coarse\.matches\)\) composer\.focus\(\); \};/;
  t.ok('スレッドを開いたときの入力欄への焦点は、タッチ・700px 以下では入れない（キーボードで画面が半分隠れる。丸は畳んだまま）',
    focusOnOpen.test(threadJs) && /const coarse = matchMedia\('\(pointer:coarse\)'\)/.test(threadJs)
      && /if \(seq === S\.seq\) focusOnOpen\(\);/.test(threadJs) && /syncContext\(\);\s*focusOnOpen\(\);\s*flushReveal\(\);/.test(threadJs));
  // 発言の引用は入力欄の引用と同じ左の縦線（docs/design-system.md「4.5 会話」。見た目は tests/browser/message-quote-bar.cjs）
  const Q = String.raw`:is\((?=[^)]*\.body\b)(?=[^)]*\.post-body\b)(?=[^)]*\.th-log-text\b)[^)]+\) blockquote`;
  const tokens = fs.readFileSync(new URL('../../web/tokens.css', import.meta.url), 'utf8');
  const rule = (sel) => new RegExp(Q + sel + String.raw`\{([^}]*)\}`).exec(css)?.[1] ?? '';
  t.ok('発言の引用は面も角丸も敷かず、弱い字（.body・Channels の投稿・スレッドの作業ログ）', /position:relative/.test(rule('')) && /color:var\(--ink-weak\)/.test(rule('')) && !/background|border/.test(rule('')));
  t.ok('発言の引用の線は ::before の 2px の --line-strong（border-left にしない）', /width:2px/.test(rule('::before')) && /var\(--line-strong\)/.test(rule('::before')) && !/border-left/.test(rule('') + rule('::before')));
  t.ok('入れ子の引用は 16px 間隔（字下げ 12px ＋ 4px）で、中の最初・最後の段の余白を溜めない', /padding:2px 0 2px var\(--md-quote-indent\)/.test(rule('')) && /margin:\.4em 0 \.4em var\(--md-quote-nest\)/.test(rule(' blockquote')) && /--md-quote-indent:12px/.test(tokens) && /--md-quote-nest:4px/.test(tokens) && /margin-top:0/.test(rule('>:first-child')) && /margin-bottom:0/.test(rule('>:last-child')));
}
