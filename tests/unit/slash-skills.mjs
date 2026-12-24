// 入力欄の「/」でスキル候補を出す部分（web/slash-skills.mjs）。
//
// 見張りたいのは 3 つ。
//  1. 文中・複数スキル・カーソル位置で補完し、URL/パスでは開かない
//  2. 候補の並びと、確定したときに入る文字列（`/名前 ` まで）
//  3. 送信キーの扱い。候補が開いていても Ctrl+Enter は送信のまま
import { setupSlashSkills, parseQuery, filterSkills, matchRange } from "../../web/slash-skills.mjs";
import { el } from "../../web/dom.mjs";

export const name = "slash-skills";
export const title = "入力欄の / でスキル候補を出す";

const SKILLS = [
  { name: "visualize", description: "会話の中に図を出す", hint: "", from: "ユーザー" },
  { name: "code-review", description: "差分をレビューする", hint: "[PR番号]", from: "組み込み" },
  { name: "daily-report", description: "進捗報告の下書きを作る。レビュー観点も添える", hint: "<日付>", from: "プロジェクト" },
];

// 非同期の続き（イテレーターの受け取り・await の連鎖）を流し切る。時間は待たない（マイクロタスクが空になるまで）
const flush = () => new Promise((r) => setImmediate(r));

// 手で進める時計。setupSlashSkills の待ち（印・間引き・閉じる遅れ）はこれで動かし、実時間の setTimeout に頼らない。
// advance(ms) は、期限が来た待ちを時刻の順に 1 つずつ動かし、そのたびに非同期の続きを流し切る（PC が忙しくても前後が入れ替わらない）
const vclock = (() => {
  let at = 0, seq = 0;
  const q = new Map();
  return {
    setTimeout(fn, ms) { const h = ++seq; q.set(h, { at: at + ms, fn }); return h; },
    clearTimeout(h) { q.delete(h); },
    now: () => at,
    async advance(ms) {
      const end = at + ms;
      await flush();
      for (;;) {
        let next = null;
        for (const [h, e] of q) if (e.at <= end && (next === null || e.at < q.get(next).at)) next = h;
        if (next === null) break;
        const e = q.get(next);
        q.delete(next);
        at = Math.max(at, e.at);
        e.fn();
        await flush();
      }
      at = end;
    },
  };
})();

function mount({ cwd = "D:/work", backend, load, raw, now, canCompact = () => true, compactNote, idPrefix, compact, headLabel, badge, timing } = {}) {
  const input = el("textarea");
  input.value = "";
  input.setSelectionRange = (start, end) => { input.selectionStart = start; input.selectionEnd = end; };
  const list = el("ul", "clist");
  list.hidden = true;
  const hint = el("div", "slash-hint");
  const calls = [];
  const slash = setupSlashSkills({
    input, list, hint,
    cwd: typeof cwd === "function" ? cwd : () => cwd,
    ...(backend !== undefined ? { backend: typeof backend === "function" ? backend : () => backend } : {}),
    now: now ?? vclock.now, canCompact, compactNote, idPrefix, compact, headLabel, badge, timing, clock: vclock,
    // raw は load をそのまま渡す（イテレーターを返すものを試す）
    load: raw ? (key, b) => { calls.push(b ? `${key}|${b}` : key); return raw(key, b); }
      : async (key, b) => { calls.push(b ? `${key}|${b}` : key); return load ? load(key, b) : SKILLS; },
  });
  const type = (value, caret = value.length) => { input.value = value; input.setSelectionRange(caret, caret); input.dispatchEvent({ type: "input" }); };
  const key = (k, mods = {}) => {
    let prevented = false;
    const taken = slash.keydown({ key: k, preventDefault: () => { prevented = true; }, ...mods });
    return { taken, prevented };
  };
  // load は async。マイクロタスクを流してから見る
  const settle = flush;
  const options = () => list.children.filter((c) => c.classList.contains("it"));
  return { input, list, hint, calls, slash, type, key, settle, options };
}

export default async function (t) {
  // ---- 出す条件（純関数）
  t.ok("/ だけのときは空の問い合わせ", parseQuery("/") === "");
  t.ok("/da は問い合わせ da", parseQuery("/da") === "da");
  t.ok("名前の後ろに空白が入ったら候補を出さない", parseQuery("/daily-report ") === null);
  t.ok("行の途中の / では出さない", parseQuery("見て /tmp/x") === null && parseQuery("a/b") === null);
  t.ok("空の入力では出さない", parseQuery("") === null && parseQuery(null) === null);
  t.ok("先頭の / の直後に / が来たら出さない", parseQuery("//x") === null);
  t.ok("文中・改行・日本語直後で候補を出す", parseQuery("これを /vi") === "vi"
    && parseQuery("これを/vi") === "vi" && parseQuery("調査\n/vi") === "vi");
  t.ok("複数のスキルの最後だけを検索する", parseQuery("/visualize と /co") === "co");
  t.ok("URL・パス・日付を候補にしない", ["https://example", "C:/work", "./foo", "../foo", "a/b", "9/14", "/tmp/x"].every(v => parseQuery(v) === null));
  t.ok("選択範囲があるときは補完しない", parseQuery("/code", 2, 5) === null);
  t.ok("名前の途中のカーソルで検索する", parseQuery("/code-review して", 3) === "co");

  // ---- 一致の範囲と並び
  t.ok("一致した範囲を返す", String(matchRange("daily-report", "rep")) === "6,9");
  t.ok("一致しなければ空", matchRange("daily-report", "zz").length === 0 && matchRange("daily", "").length === 0);

  const filt = filterSkills(SKILLS, "re");
  t.ok("名前の前方一致を先に並べる", filt.map((s) => s.name).join() === "code-review,daily-report",
    filt.map((s) => s.name).join());
  const byDesc = filterSkills(SKILLS, "図");
  t.ok("説明だけの一致も拾う", byDesc.length === 1 && byDesc[0].name === "visualize");
  const byName = filterSkills(SKILLS, "review");
  t.ok("名前の部分一致は説明の一致より先", byName.map((s) => s.name).join() === "code-review",
    byName.map((s) => s.name).join());
  t.ok("大文字小文字は区別しない", filterSkills(SKILLS, "VIS").map((s) => s.name).join() === "visualize");
  t.ok("空の問い合わせは全件（件数は絞らない）", filterSkills(SKILLS, "").length === SKILLS.length);

  // ---- 画面。作業ディレクトリごとに 1 回だけ取りに行く
  const m = mount();
  t.ok("最初は閉じている", m.list.hidden === true && m.slash.isOpen() === false);

  m.type("/");
  await m.settle();
  t.ok("作業ディレクトリを渡して候補を取りに行く", m.calls.join() === "D:/work", m.calls.join());
  t.ok("候補が開く", m.slash.isOpen() === true && m.list.hidden === false);
  t.ok("Pleiad のコマンドとスキルを出す", m.options().length === 4, String(m.options().length));
  t.ok("コマンドの組を先に出す", m.list.querySelector(".head").textContent === "Pleiad のコマンド");
  // textarea（textbox）は aria-expanded を持てない（axe の aria-allowed-attr）。開いているかは一覧の hidden で伝える
  t.ok("aria を一致させる", !m.input.hasAttribute("aria-expanded")
    && m.input.getAttribute("aria-activedescendant") === "slash-option-0");
  const first = m.options()[0];
  t.ok("/compact を空白なしで確定できる", first.querySelector(".name").textContent === "/compact"
    && first.querySelector(".desc").textContent === "会話を圧縮");
  t.ok("スキルは次の組に残る", m.options()[1].querySelector(".desc").textContent === "会話の中に図を出す");
  // 理由の文は画面（client.mjs）がエージェントの名前を差し込んで渡す（compaction.agentManaged）
  const agy = mount({ canCompact: () => false, compactNote: () => 'Antigravity が必要に応じて自動で圧縮します' });
  agy.type('/'); await agy.settle();
  t.ok('Antigravity では圧縮候補を選べず理由が見える', agy.options()[0].getAttribute('aria-disabled') === 'true'
    && agy.options()[0].querySelector('.desc').textContent.includes('Antigravity'));
  agy.key('Enter');
  t.ok('押しても入力欄を圧縮コマンドに変えない', agy.input.value === '/');

  m.type("/re");
  await m.settle();
  t.ok("絞り込む（再取得しない）", m.calls.length === 1 && m.options().length === 2, m.calls.join());
  t.ok("一致した文字だけ印を付ける", m.options()[0].querySelector(".name").querySelector("b").textContent === "re");

  m.type("/zzz");
  await m.settle();
  t.ok("一致が無くても閉じない", m.slash.isOpen() === true && m.options().length === 0);
  t.ok("一致が無いと伝える", m.list.querySelector(".none").textContent === "一致するスキルがありません");

  // ---- 確定
  m.type("/re");
  await m.settle();
  const down = m.key("ArrowDown");
  t.ok("↓ で次の候補に移る", down.taken && down.prevented
    && m.input.getAttribute("aria-activedescendant") === "slash-option-1");
  const enter = m.key("Enter");
  t.ok("Enter で確定し、そのキーは他へ渡さない", enter.taken && enter.prevented);
  t.ok("名前の後ろに空白まで入る", m.input.value === "/daily-report ", JSON.stringify(m.input.value));
  t.ok("選んだ直後に引数の書き方を出す", m.hint.textContent === "引数  <日付>", m.hint.textContent);
  t.ok("確認後は閉じる", m.slash.isOpen() === false);
  t.ok("引数を打ち始めたらヒントを消す", (() => {
    m.type("/daily-report 9/14");
    return m.hint.textContent === "";
  })());
  t.ok("引数を打っている間は候補を出さない", m.slash.isOpen() === false);

  m.type("これを/vi");
  m.key("Enter");
  t.ok("日本語の前文を残して確定", m.input.value === "これを/visualize ");
  m.type(m.input.value + "と /co");
  m.key("ArrowDown");
  m.key("Tab");
  t.ok("2つ目を確定しても1つ目と文章が残る", m.input.value === "これを/visualize と /code-review ");
  t.ok("文中でも引数ヒントが出る", m.hint.textContent === "引数  [PR番号]");
  m.type("前文 /co 後文 /visualize", 6);
  m.options()[1].onmousedown({ preventDefault() {} });
  t.ok("クリック確定も前後を保ち余分な空白を増やさない", m.input.value === "前文 /code-review 後文 /visualize");
  t.ok("カーソルは補完したスキルの直後", m.input.selectionStart === "前文 /code-review ".length);
  m.type("前文 /code-review 後文", 6);
  m.key("ArrowDown");
  m.key("Tab");
  t.ok("名前の途中からの補完で古い語尾を残さない", m.input.value === "前文 /code-review 後文");
  m.type("/vi 後文");
  m.input.setSelectionRange(3, 3);
  m.input.dispatchEvent({ type: "keyup", key: "ArrowLeft" });
  t.ok("カーソルを戻した位置で候補が開く", m.slash.isOpen());
  m.input.setSelectionRange(6, 6);
  m.input.dispatchEvent({ type: "click" });
  t.ok("カーソルがスキルを離れると閉じる", !m.slash.isOpen());

  // ---- キーの扱い
  const m2 = mount();
  m2.type("/");
  await m2.settle();
  t.ok("Ctrl+Enter は候補が開いていても送信のまま", m2.key("Enter", { ctrlKey: true }).taken === false);
  t.ok("変換中のキーは取らない", m2.key("Enter", { isComposing: true }).taken === false);
  t.ok("Tab は確定に使う", (() => {
    m2.type("/code");
    return m2.key("Tab").taken && m2.input.value === "/code-review ";
  })(), m2.input.value);
  t.ok("Esc で閉じる", (() => {
    m2.type("/");
    const esc = m2.key("Escape");
    return esc.taken && m2.slash.isOpen() === false;
  })());
  t.ok("閉じたあとの ↓ は取らない", m2.key("ArrowDown").taken === false);
  let finishLoad;
  const delayed = mount({ load: () => new Promise(resolve => { finishLoad = resolve; }) });
  delayed.type("/");
  delayed.key("Escape");
  finishLoad(SKILLS);
  await delayed.settle();
  t.ok("読み込み中に閉じた候補を再表示しない", !delayed.slash.isOpen());

  // 読み込み中に / を消して打ち直す: 読み込み中の一覧を出し直し（取り直さない）、読み終わったら候補を描く
  let finishRetype;
  const retype = mount({ load: () => new Promise(resolve => { finishRetype = resolve; }) });
  retype.type("/");
  retype.type("");
  t.ok("読み込み中に / を消すと一覧は閉じる", !retype.slash.isOpen());
  retype.type("/");
  t.ok("読み込み中に / を打ち直すと見出しだけの一覧を出し直す（末尾の行は足さない）", retype.slash.isOpen() && retype.list.querySelector(".head") !== null && retype.list.querySelector(".none") === null);
  t.ok("打ち直しでは読み込みを重ねない", retype.calls.length === 1, retype.calls.join());
  finishRetype(SKILLS);
  await retype.settle();
  t.ok("読み終わったら、入力に / の語があれば候補を描く", retype.slash.isOpen() && retype.options().length === 4, String(retype.options().length));

  // 打ち直したあと、読み終わる前に / を消したら、読み終わっても開かない
  let finishGone;
  const gone = mount({ load: () => new Promise(resolve => { finishGone = resolve; }) });
  gone.type("/");
  gone.type("");
  gone.type("/");
  gone.type("");
  finishGone(SKILLS);
  await gone.settle();
  t.ok("読み終わったときに入力に / の語が無ければ開かない", !gone.slash.isOpen());

  // ---- 使い回しと取り直し
  let clock = 1000;
  const m3 = mount({ now: () => clock });
  m3.type("/");
  await m3.settle();
  m3.type("/v");
  m3.type("/");
  await m3.settle();
  t.ok("同じ作業ディレクトリの間は取り直さない", m3.calls.length === 1, m3.calls.join());
  clock += 61_000;
  m3.type("/v");
  await m3.settle();
  t.ok("古くなったら取り直す（編集中に足したスキルを拾う）", m3.calls.length === 2, m3.calls.join());

  // ---- 外れた（blur）あとの閉じる遅れ（120ms）。戻って開き直した一覧を、前の外れの閉じるが閉じない
  const mb = mount();
  mb.type("/");
  await mb.settle();
  mb.input.dispatchEvent({ type: "blur" });
  await vclock.advance(60);
  t.ok("外れて 120ms 経つ前は閉じない", mb.slash.isOpen() === true);
  mb.input.dispatchEvent({ type: "focus" });
  mb.type("/dai");
  await mb.settle();
  await vclock.advance(200);
  t.ok("外れてすぐ戻って打ち直したら、前の外れの閉じるで閉じない", mb.slash.isOpen() === true && mb.list.hidden === false);
  mb.input.dispatchEvent({ type: "blur" });
  await vclock.advance(130);
  t.ok("外れたままなら 120ms 後に閉じる", mb.slash.isOpen() === false);
  mb.type("/");
  await mb.settle();
  mb.input.dispatchEvent({ type: "blur" });
  mb.type("/d");
  await vclock.advance(200);
  t.ok("外れた後に打ち直した（focus の無い）ときも、前の外れの閉じるで閉じない", mb.slash.isOpen() === true);

  // ---- 取得できないとき
  const m4 =mount({ load: async () => { throw new Error("落ちた"); } });
  m4.type("/");
  await m4.settle();
  t.ok("取れなかったことを出して、閉じない", m4.list.querySelector(".none").textContent === "スキル一覧を取得できませんでした"
    && m4.slash.isOpen() === true);

  // ---- 編集欄（web/md-editor.mjs）: setRangeText を持つ欄では、行全体を書き換えずに token の範囲だけを置き換える
  const m5 = mount();
  const ranges = [];
  m5.input.setRangeText = (text, start, end, mode) => {
    ranges.push([text, start, end, mode]);
    m5.input.value = m5.input.value.slice(0, start) + text + m5.input.value.slice(end);
  };
  m5.type("先に **太字** を書いて /vi");
  await m5.settle();
  m5.key("Enter");
  t.ok("token の範囲だけを置き換える（setRangeText）・欄の値の全体は書き換えない",
    ranges.length === 1 && ranges[0][0] === "/visualize " && ranges[0][1] === 15 && ranges[0][2] === 18 && ranges[0][3] === "end" && m5.input.value === "先に **太字** を書いて /visualize ",
    JSON.stringify(ranges));

  // ---- 入力欄が 2 つあるとき（Chats とスレッド）、候補の id がぶつからない
  const chat = mount(), thread = mount({ idPrefix: "thSlash" });
  chat.type("/"); thread.type("/");
  await chat.settle();
  t.ok("候補の id は入力欄ごとの頭を持つ（既定は今の slash-option）",
    chat.options()[0].id === "slash-option-0" && thread.options()[0].id === "thSlash-0"
      && thread.input.getAttribute("aria-activedescendant") === "thSlash-0",
    `${chat.options()[0]?.id} ${thread.options()[0]?.id}`);

  // ---- 会話を持たない入力欄（チャンネルの流れ）: /compact を出さず、見出しと行頭を差し替えられる
  const feed = mount({ compact: false, headLabel: (key) => el("span", "sk-who", `見出し ${key}`), badge: (s) => (s.name === "visualize" ? el("span", "face", "顔") : null) });
  feed.type("/");
  await feed.settle();
  t.ok("compact:false では /compact の行も「Pleiad のコマンド」の組も出さない",
    feed.options().length === 3 && feed.options().every((o) => o.querySelector(".name").textContent !== "/compact")
    && !feed.list.children.some((c) => c.textContent === "Pleiad のコマンド"));
  t.ok("先頭の候補はスキル（Enter で /名前 を確定できる）", feed.options()[0].querySelector(".name").textContent.endsWith("/visualize"),
    feed.options()[0].querySelector(".name").textContent);
  t.ok("見出しは headLabel の部品（取れた候補の元の key を渡す）＋件数は右端に残る",
    feed.list.querySelector(".sk-who").textContent === "見出し D:/work" && feed.list.querySelector(".n").textContent === "3");
  t.ok("badge の部品を名前の前に足す（持たないスキルには足さない）", (() => {
    const named = feed.options().find((o) => o.querySelector(".name").textContent.includes("visualize"));
    const other = feed.options().find((o) => o.querySelector(".name").textContent.includes("code-review"));
    const kids = named.querySelector(".name").children;
    return kids[0].classList.contains("face") && kids[1].textContent === "/" && !other.querySelector(".face");
  })());
  feed.type("/visu");
  await feed.settle();
  t.ok("絞り込んでも見出しと顔は残り、件数は絞った数", feed.list.querySelector(".sk-who") && feed.options().length === 1 && feed.list.querySelector(".n").textContent === "1" && !!feed.options()[0].querySelector(".face"));
  feed.key("Enter");
  t.ok("確定は顔を含めず名前だけが入る", feed.input.value === "/visualize ", JSON.stringify(feed.input.value));
  const plainHead = mount();
  plainHead.type("/");
  await plainHead.settle();
  t.ok("headLabel を渡さなければ今までの「スキル」の見出し・顔も付かない", plainHead.list.querySelectorAll(".face").length === 0 && !plainHead.list.querySelector(".sk-who"));
  const strHead = mount({ compact: false, headLabel: () => "Owl のスキル" });
  strHead.type("/");
  await strHead.settle();
  t.ok("headLabel が文字列なら見出しの文字にする", strHead.list.querySelector(".lead").textContent === "Owl のスキル");
  let keyNow = "a";
  // 引き先の印（cwd の欄に入れる文字列）が変わったら取り直す（同じ印の間は使い回す）
  const keyed = mount({ compact: false, cwd: () => keyNow, load: async (k) => [{ name: `skill-${k}`, description: "", hint: "", from: "" }] });
  keyed.type("/");
  await keyed.settle();
  keyed.type("/s");
  await keyed.settle();
  t.ok("同じ印の間は取り直さない", keyed.calls.join() === "a", keyed.calls.join());
  keyNow = "b";
  keyed.type("/s");
  await keyed.settle();
  t.ok("印が変わると取り直し、新しい印の候補を出す", keyed.calls.join() === "a,b" && keyed.slash.isOpen() && keyed.options().some((o) => o.querySelector(".name").textContent.includes("skill-b")),
    keyed.calls.join());

  // ---- エージェント（backend）が変わったら取り直す
  let backendNow = "claude";
  const byAgent = mount({ compact: false, cwd: "D:/work", backend: () => backendNow, load: async (c, b) => [{ name: `${b}-only`, description: c, hint: "", from: "" }] });
  byAgent.type("/");
  await byAgent.settle();
  t.ok("backend を渡して候補を取りに行く", byAgent.calls.join() === "D:/work|claude" && byAgent.options().some((o) => o.querySelector(".name").textContent.includes("claude-only")), byAgent.calls.join());
  backendNow = "codex";
  byAgent.type("/c");
  await byAgent.settle();
  t.ok("backend が変わると取り直し、新しいエージェントの候補を出す", byAgent.calls.join() === "D:/work|claude,D:/work|codex" && byAgent.options().some((o) => o.querySelector(".name").textContent.includes("codex-only")), byAgent.calls.join());

  // ---- 読めたものから順に出す（progressive）。イテレーターが返す { from, skills, read, total, done } で描く
  const sk = (n) => ({ name: n, description: `${n} の説明`, hint: "", from: "プロジェクト" });
  // 手で進められる流れ。push した分だけ順に届く（done を渡すと閉じる）
  const stream = () => {
    const queue = []; let wake = null, closed = false;
    return {
      push(chunk) { queue.push(chunk); if (chunk.done) closed = true; wake?.(); },
      iter: { async *[Symbol.asyncIterator]() {
        for (;;) {
          if (queue.length) { yield queue.shift(); continue; }
          if (closed) return;
          await new Promise((r) => { wake = r; });
          wake = null;
        }
      } },
    };
  };
  // 手で進める時計を ms 進める（実時間は待たない）。印の出る・消える、読み上げの間引きの前後は、ここで決まる
  const wait = (ms) => vclock.advance(ms);
  const TIMING = { showAfter: 5, fade: 5, barHold: 10, okHold: 20 };
  const names = (mm) => mm.options().map((o) => o.querySelector(".name").textContent);
  const headN = (mm) => mm.list.querySelector(".head")?.querySelector(".n")?.textContent;

  const f1 = stream();
  const pg = mount({ compact: false, timing: TIMING, raw: () => f1.iter });
  pg.type("/");
  await pg.settle();
  t.ok("最初の 1 件が届くまでは見出しだけ（末尾に「読み込み中」の行も「一致なし」も足さない）",
    pg.slash.isOpen() && pg.list.querySelector(".none") === null && pg.options().length === 0
    && pg.list.children[pg.list.children.length - 1].classList.contains("head"));
  f1.push({ from: 0, skills: [sk("alpha"), sk("beta")], read: 2, total: 4, done: false });
  await wait(15);
  t.ok("届いた分から出す", names(pg).join() === "/alpha,/beta", names(pg).join());
  t.ok("見出しの件数は出ている行の数", headN(pg) === "2", headN(pg));
  t.ok("読み込み中は見出しに弧だけを載せ、見出しを留める",
    pg.list.querySelector(".head").classList.contains("sk-pin")
    && pg.list.querySelector(".head")?.querySelector(".sk-mk") !== null
    && pg.list.querySelector(".head")?.querySelector(".sk-w") === null);
  t.ok("棒は読んだ割合（SKILL.md の数）", pg.list.querySelector(".sk-prog")?.style.getPropertyValue("--p") === "0.5",
    String(pg.list.querySelector(".sk-prog")?.style.getPropertyValue("--p")));
  t.ok("棒は一覧の最初の行（見出しの上）", pg.list.children[0].classList.contains("sk-prog"));
  const alphaRow = pg.options()[0];
  pg.key("ArrowDown");
  t.ok("↓ で 2 つ目を指す", pg.options()[1].classList.contains("on"));
  f1.push({ from: 2, skills: [sk("gamma"), sk("delta")], read: 3, total: 4, done: false });
  await wait(5);
  t.ok("続きは探した順に末尾へ足す", names(pg).join() === "/alpha,/beta,/gamma,/delta", names(pg).join());
  t.ok("出ている行は作り直さない", pg.options()[0] === alphaRow);
  t.ok("届いても指している行は同じ（名前で保つ）", pg.options()[1].classList.contains("on") && !pg.options()[0].classList.contains("on"));
  t.ok("件数も増える", headN(pg) === "4", headN(pg));
  t.ok("読み込み中に「一致するスキルがありません」を出さない", pg.list.querySelector(".none") === null);

  f1.push({ from: 4, skills: [], read: 4, total: 4, done: true });
  await wait(2);
  t.ok("揃うと弧が ✓ に変わり、棒は満ちる",
    pg.list.querySelector(".head")?.querySelector(".sk-ok") !== null && pg.list.querySelector(".sk-prog")?.style.getPropertyValue("--p") === "1",
    pg.list.querySelector(".head")?.querySelector(".sk-st")?.children.map((c) => c.className).join("|"));
  await wait(60);
  t.ok("揃ってしばらくすると印も棒も外れ、見出しの留めも解ける",
    pg.list.querySelector(".sk-prog") === null && pg.list.querySelector(".head")?.querySelector(".sk-st").children.length === 0
    && !pg.list.querySelector(".head").classList.contains("sk-pin"));
  t.ok("揃っても行は増えず（末尾の行が畳まれることもなく）最後は候補の行", names(pg).length === 4
    && pg.list.children[pg.list.children.length - 1].classList.contains("it") && headN(pg) === "4");
  t.ok("取りに行くのは 1 回", pg.calls.length === 1, pg.calls.join());

  // 打った語で絞っている間: 0 件のまま読み込み中なら一致なしを出さず、揃って 0 件のときだけ出す
  const f2 = stream();
  const none = mount({ compact: false, timing: TIMING, raw: () => f2.iter });
  none.type("/zz");
  f2.push({ from: 0, skills: [sk("alpha")], read: 1, total: 3, done: false });
  await wait(15);
  t.ok("一致が無くても読み込み中は「一致するスキルがありません」を出さず、見出しと棒を出す",
    none.list.querySelector(".none") === null && none.list.querySelector(".head")?.querySelector(".sk-mk") !== null && none.list.querySelector(".sk-prog") !== null);
  f2.push({ from: 1, skills: [sk("beta")], read: 3, total: 3, done: true });
  await wait(2);
  t.ok("揃って 0 件になったら「一致するスキルがありません」", none.list.querySelector(".none")?.textContent === "一致するスキルがありません");

  // 見えている一覧は、いつも「読めた分を、打った語で絞って並べた」ものと同じ（filterSkills の結果）。届くたびに突き合わせる
  const rowsOf = (mm) => names(mm).map((n) => n.replace(/^\//, ""));
  const expectOf = (got, term) => filterSkills(got, term).map((s) => s.name);
  // 語があるとき: 後から届いたよい一致は上に入ってよい。指している行は名前で保つ
  const f3 = stream();
  const flt = mount({ compact: false, timing: TIMING, raw: () => f3.iter });
  flt.type("/re");
  const arrived3 = [];
  const chunk3a = [sk("daily-report"), sk("review")];
  arrived3.push(...chunk3a);
  f3.push({ from: 0, skills: chunk3a, read: 2, total: 4, done: false });
  await wait(15);
  t.ok("最初に届いた分は打った語の順位で並べる（前方一致が先）", rowsOf(flt).join() === expectOf(arrived3, "re").join() && names(flt).join() === "/review,/daily-report", names(flt).join());
  flt.key("ArrowDown");
  const pointed = () => flt.options().find((o) => o.classList.contains("on"))?.querySelector(".name").textContent;
  t.ok("↓ で 2 つ目（daily-report）を指す", pointed() === "/daily-report", pointed());
  const chunk3b = [sk("redo"), sk("zzz-report")];
  arrived3.push(...chunk3b);
  f3.push({ from: 2, skills: chunk3b, read: 4, total: 4, done: false });
  await wait(5);
  t.ok("後から届いた分も、見えている一覧は読めた分を絞って並べたものと同じ（よい一致は上に入る）",
    rowsOf(flt).join() === expectOf(arrived3, "re").join(), `${rowsOf(flt).join()} vs ${expectOf(arrived3, "re").join()}`);
  t.ok("並びが変わっても、指している行は名前で保つ", pointed() === "/daily-report", pointed());
  flt.type("/red");
  t.ok("次に打つと、その語で絞り直す", rowsOf(flt).join() === expectOf(arrived3, "red").join() && rowsOf(flt).join() === "redo", rowsOf(flt).join());
  f3.push({ from: 4, skills: [], read: 4, total: 4, done: true });
  await wait(2);

  // 語が空のとき: 届いた分は末尾に足すだけで、行は動かない。届くたびに filterSkills と同じ
  const f3e = stream();
  const emp = mount({ compact: false, timing: TIMING, raw: () => f3e.iter });
  emp.type("/");
  const got3e = [];
  let moved = false, prevRows = [], prevEls = [];
  const chunks3e = [[sk("m1"), sk("c1")], [sk("a1")], [sk("z1"), sk("b1")]];
  let at3e = 0;
  for (const [i, c] of chunks3e.entries()) {
    got3e.push(...c);
    f3e.push({ from: at3e, skills: c, read: i + 1, total: 3, done: false });
    at3e += c.length;
    await wait(8);
    const cur = rowsOf(emp);
    if (prevRows.some((n, k) => cur[k] !== n)) moved = true;
    if (prevEls.some((e, k) => emp.options()[k] !== e)) moved = true;
    t.ok(`語が空: ${i + 1} 回目の到着で、見えている一覧は読めた分と同じ`, cur.join() === expectOf(got3e, "").join(), `${cur.join()} vs ${expectOf(got3e, "").join()}`);
    prevRows = cur; prevEls = emp.options();
  }
  t.ok("語が空のとき、出ている行は動かず作り直さない（末尾に足すだけ）", !moved);
  f3e.push({ from: 5, skills: [], read: 3, total: 3, done: true });
  await wait(2);

  // 読み込みが組み直されて（from が 0）届いたら、持っている分を置き換える。指している行は名前で保つ
  const f4 = stream();
  const rep = mount({ compact: false, timing: TIMING, raw: () => f4.iter });
  rep.type("/");
  f4.push({ from: 0, skills: [sk("a1"), sk("b1"), sk("c1")], read: 3, total: 5, done: false });
  await wait(15);
  rep.key("ArrowDown");
  f4.push({ from: 0, skills: [sk("z0"), sk("a1"), sk("b1"), sk("c1")], read: 4, total: 5, done: false });
  await wait(5);
  const onRow = rep.options().find((o) => o.classList.contains("on"));
  t.ok("置き換えても指している行は名前で保つ", names(rep).join() === "/z0,/a1,/b1,/c1" && onRow?.querySelector(".name").textContent === "/b1",
    `${names(rep).join()} on=${onRow?.querySelector(".name").textContent}`);
  f4.push({ from: 4, skills: [], read: 5, total: 5, done: true });
  await wait(2);

  // 60 秒を過ぎて開き直した: 古い一覧をすぐ出し、裏で読み直す。語は出さず（弧と棒だけ）、揃ったら差し替える
  let clk = 1000;
  const f5 = stream();
  let first5 = true;
  const re5 = mount({ compact: false, timing: TIMING, now: () => clk, raw: () => { if (first5) { first5 = false; return Promise.resolve([sk("old1"), sk("old2")]); } return f5.iter; } });
  re5.type("/");
  await re5.settle();
  t.ok("最初の読み込みは配列でも出せる", names(re5).join() === "/old1,/old2", names(re5).join());
  re5.type("");
  clk += 61_000;
  re5.type("/");
  t.ok("開き直しは古い一覧をすぐ出す", names(re5).join() === "/old1,/old2", names(re5).join());
  await wait(15);
  t.ok("開き直しの裏の読み直しは弧と棒だけで、語は出さない",
    re5.list.querySelector(".head")?.querySelector(".sk-mk") !== null && re5.list.querySelector(".head")?.querySelector(".sk-w") === null && re5.list.querySelector(".sk-prog") !== null);
  f5.push({ from: 0, skills: [sk("new1")], read: 1, total: 2, done: false });
  await wait(5);
  t.ok("読み直しの途中は古い一覧のまま", names(re5).join() === "/old1,/old2", names(re5).join());
  f5.push({ from: 1, skills: [sk("new2")], read: 2, total: 2, done: true });
  await wait(5);
  t.ok("揃ったら新しい一覧に差し替える", names(re5).join() === "/new1,/new2", names(re5).join());

  // S7: 読み込み中は一覧に aria-busy、見えない role="status" に「読み込み中」と読めた件数（間引き）を出す
  {
    const fs7 = stream();
    // 試験用の DOM には兄弟を持てる親が無いので、list.after / remove を差して見えない場所の出入りを見る
    const input7 = el("textarea"); input7.value = "";
    input7.setSelectionRange = (a, b) => { input7.selectionStart = a; input7.selectionEnd = b; };
    const list7 = el("ul", "clist"); list7.hidden = true;
    const placed = [];
    list7.after = (node) => { placed.push(node); node.remove = () => { placed.length = 0; }; };
    const slash7 = setupSlashSkills({ input: input7, list: list7, hint: el("div"), timing: { ...TIMING, announce: 30 }, clock: vclock, compact: false, load: () => fs7.iter });
    const a11y = { list: list7, slash: slash7, get nextSibling() { return placed[0]; } };
    input7.value = "/"; input7.setSelectionRange(1, 1); input7.dispatchEvent({ type: "input" });
    await wait(15);
    const sp = a11y.nextSibling;
    t.ok("読み込み中の一覧に aria-busy=true", a11y.list.getAttribute("aria-busy") === "true", String(a11y.list.getAttribute("aria-busy")));
    t.ok("見えない読み上げの場所（role=status）が一覧のすぐ後ろにある", sp?.getAttribute("role") === "status", String(sp?.getAttribute?.("role")));
    t.ok("読み込み中を読み上げる", sp?.textContent === "スキルを読み込み中です", sp?.textContent);
    fs7.push({ from: 0, skills: [sk("p1"), sk("p2")], read: 2, total: 5, done: false });
    fs7.push({ from: 2, skills: [sk("p3")], read: 3, total: 5, done: false });
    await wait(10);
    t.ok("届くたびには読み上げない（間引く）", sp.textContent === "スキルを読み込み中です", sp.textContent);
    await wait(40);
    t.ok("間引いた後に読めた件数を 1 回読み上げる", sp.textContent === "3 件のスキルを読み込みました", sp.textContent);
    fs7.push({ from: 3, skills: [sk("p4")], read: 5, total: 5, done: true });
    await wait(5);
    t.ok("揃ったら件数を読み上げ、aria-busy を外す", sp.textContent === "4 件のスキルを読み込みました" && a11y.list.getAttribute("aria-busy") === "false", `${sp.textContent} busy=${a11y.list.getAttribute("aria-busy")}`);
    a11y.slash.destroy();
    t.ok("destroy で読み上げの場所を外す", a11y.nextSibling !== sp);
  }

  // S1/S2: 画面が替わる・閉じる・壊れるときの、受け取る側の振る舞い（要らない探索の続きを呼ばせない）
  {
    const live = [];   // load が受け取った current と、その流れ
    const mk = () => { const s = stream(); return s; };
    let cwdNow = "D:/one";
    const streams = [];
    const sw = mount({ compact: false, timing: TIMING, cwd: () => cwdNow,
      raw: (key, backend) => { const s = mk(); streams.push(s); return s.iter; } });
    // load の第 3 引数（current）を取るため、setup に直接つなぐ
    const cur = [];
    const input = el("textarea"); input.value = "";
    input.setSelectionRange = (a, b) => { input.selectionStart = a; input.selectionEnd = b; };
    const list2 = el("ul", "clist"); list2.hidden = true;
    const s2 = setupSlashSkills({ input, list: list2, hint: el("div"), cwd: () => cwdNow, timing: TIMING, clock: vclock, compact: false,
      load: (key, b, opt) => { const s = stream(); cur.push({ key, opt, s }); return s.iter; } });
    input.value = "/"; input.setSelectionRange(1, 1); input.dispatchEvent({ type: "input" });
    await wait(10);
    t.ok("load は current を受け取り、読み込み中は true", cur.length === 1 && cur[0].opt.current() === true);
    cur[0].s.push({ from: 0, skills: [sk("o1")], read: 1, total: 3, done: false });
    await wait(10);
    // 作業ディレクトリが替わった（読み込み中）
    cwdNow = "D:/two";
    input.value = "/o"; input.setSelectionRange(2, 2); input.dispatchEvent({ type: "input" });
    await wait(10);
    t.ok("作業ディレクトリが替わったら、前の読み込みの current は false になり、新しい側が読み込みを始める",
      cur.length === 2 && cur[0].opt.current() === false && cur[1].opt.current() === true && cur[1].key === "D:/two", `${cur.length}`);
    cur[1].s.push({ from: 0, skills: [sk("t1")], read: 1, total: 2, done: false });
    cur[0].s.push({ from: 1, skills: [sk("stale")], read: 2, total: 3, done: false });   // 古い側から届いても、新しい側の一覧に混ざらない
    await wait(10);
    t.ok("古い側から届いた分は新しい一覧に混ざらない", list2.children.filter((c) => c.classList.contains("it")).map((c) => c.querySelector(".name").textContent).join() === "", list2.children.length > 0 ? "" : "closed");
    // 閉じても読み込みは続く（開き直したときに合流する）。destroy では止まる
    s2.close();
    t.ok("閉じるだけでは読み込みは止めない（開き直したとき続きから）", cur[1].opt.current() === true);
    s2.destroy();
    t.ok("destroy したら current は false（続きを呼ばせない）", cur[1].opt.current() === false);
    cur[1].s.push({ from: 1, skills: [sk("t2")], read: 2, total: 2, done: true });
    await wait(10);
    t.ok("destroy 後に届いても描かない", list2.hidden === true && list2.children.length === 0);
    streams.length = 0; live.length = 0; void sw;
  }

  // 読む先（ホスト）が替われば、同じ作業ディレクトリでも読み直す（WSL の会話はそのホストのスキル）
  {
    let at = "";
    const calls = [];
    const input = el("textarea"); input.value = "";
    input.setSelectionRange = (a, b) => { input.selectionStart = a; input.selectionEnd = b; };
    const list3 = el("ul", "clist"); list3.hidden = true;
    const s3 = setupSlashSkills({ input, list: list3, hint: el("div"), cwd: () => "/home/u/proj", scope: () => at, timing: TIMING, clock: vclock, compact: false,
      load: (cwd) => { calls.push({ cwd, at }); return Promise.resolve([sk(`k${calls.length}`)]); } });
    input.value = "/"; input.setSelectionRange(1, 1); input.dispatchEvent({ type: "input" });
    await wait(10);
    s3.close();
    input.value = "/"; input.setSelectionRange(1, 1); input.dispatchEvent({ type: "input" });
    await wait(10);
    t.ok("同じ読む先なら、取ってすぐは使い回す", calls.length === 1, `${calls.length}`);
    s3.close();
    at = "wsl-host";
    input.value = "/"; input.setSelectionRange(1, 1); input.dispatchEvent({ type: "input" });
    await wait(10);
    t.ok("読む先が替われば、同じ作業ディレクトリでも読み直す", calls.length === 2 && calls[1].at === "wsl-host", `${calls.length}`);
    s3.destroy();
  }

  // 読み込みが途中で失敗: 届いた分は残し、失敗を伝える
  const bad = mount({ compact: false, timing: TIMING, raw: () => ({ async *[Symbol.asyncIterator]() { yield { from: 0, skills: [sk("kept")], read: 1, total: 2, done: false }; throw new Error("x"); } }) });
  bad.type("/");
  await wait(15);
  t.ok("途中で失敗しても届いた分は残し、失敗を伝える", names(bad).join() === "/kept" && bad.list.querySelector(".none") !== null
    && bad.list.querySelector(".none").textContent !== "一致するスキルがありません");
}
