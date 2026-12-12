// スマホで使うための画面の手直し（docs/specs/remote-relay.md）のうち、DOM の無い Node で見られるもの。
//  - randomId: crypto.randomUUID の無い（secure context でない）環境でも UUID v4 の形を返す
//  - 長押し: ドラッグできないものは指を止めたら置いた位置で contextmenu を起こす。ドラッグできる行は、動かさずに離したときだけ開く
//  - 「…」のボタン: 押すとボタンの左下でメニューを開き、行の押下へは伝えない
import { randomId, moreButton } from "../../web/dom.mjs";
import { setupLongPress } from "../../web/long-press.mjs";

export const name = "mobile-web";
export const title = "スマホの画面: UUID の代わり・長押し・「…」";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function fakeDoc() {
  const on = {};
  return {
    addEventListener: (type, fn, capture) => { (on[type] ??= []).push({ fn, capture: Boolean(capture) }); },
    // 捕獲 → 受け手 → 泡の順に配る（stopImmediatePropagation で止まる）
    fire(type, e, target) {
      let stopped = false;
      const ev = { type, isTrusted: true, defaultPrevented: false, target, preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() { stopped = true; }, ...e };
      for (const l of (on[type] ?? []).filter((l) => l.capture)) { if (stopped) break; l.fn(ev); }
      if (!stopped) target?.handle?.(ev);
      for (const l of (on[type] ?? []).filter((l) => !l.capture)) { if (stopped) break; l.fn(ev); }
      return { ev, stopped };
    },
  };
}

function fakeTarget({ skip = false, handles = true, draggable = false } = {}) {
  const got = [];
  const classes = new Set();
  const node = {
    got, isConnected: true,
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
    },
    closest: (selector) => {
      if (selector === '[draggable="true"]') return draggable ? node : null;
      return skip ? {} : null;
    },
    handle(ev) { got.push(ev.type); if (handles && ev.type === "contextmenu") ev.preventDefault(); },
    dispatchEvent(ev) { got.push(`${ev.type}@${ev.clientX},${ev.clientY}`); if (handles) ev.preventDefault(); return !ev.defaultPrevented; },
  };
  return node;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function (t) {
  // ---------------------------------------------------------------- randomId
  t.ok("randomUUID があればそれを使う", randomId({ randomUUID: () => "from-crypto" }) === "from-crypto");
  const filled = randomId({ getRandomValues: (b) => { b.fill(0xff); return b; } });
  t.ok("randomUUID が無ければ getRandomValues で v4 の形", UUID.test(filled) && filled.startsWith("ffffffff-ffff-4fff-bfff-"), filled);
  t.ok("randomUUID が投げても（secure context でない）代わりを返す", UUID.test(randomId({ randomUUID: () => { throw new Error("insecure"); }, getRandomValues: (b) => b })));
  t.ok("crypto が無くても形は保つ", UUID.test(randomId(null)));
  t.ok("毎回違う", new Set(Array.from({ length: 50 }, () => randomId())).size === 50);

  // ---------------------------------------------------------------- 長押し
  const hadMouseEvent = "MouseEvent" in globalThis;
  const saved = globalThis.MouseEvent;
  globalThis.MouseEvent = class { constructor(type, o) { Object.assign(this, o, { type, defaultPrevented: false }); } preventDefault() { this.defaultPrevented = true; } };
  try {
    {
      const doc = fakeDoc(), target = fakeTarget();
      setupLongPress({ doc, delay: 20 });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 30, clientY: 40 }, target);
      await sleep(40);
      t.ok("指を止めると置いた位置で contextmenu", target.got.includes("contextmenu@30,40"), target.got.join(" "));
      doc.fire("pointerup", {}, target);
      const os = doc.fire("contextmenu", {}, target);
      t.ok("開いたあとに OS が出す contextmenu は捨てる", os.stopped && os.ev.defaultPrevented);
      const click = doc.fire("click", {}, target);
      t.ok("指を離したあとの click（開いたメニューの上）を捨てる", click.stopped && click.ev.defaultPrevented);
      const next = doc.fire("click", {}, target);
      t.ok("次の click は通す", !next.stopped);
    }
    {
      const doc = fakeDoc(), target = fakeTarget({ draggable: true });
      setupLongPress({ doc, delay: 20 });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 30, clientY: 40 }, target);
      await sleep(40);
      t.ok("ドラッグできる行: 押している間は開かずに合図を付ける", !target.got.some((g) => g.startsWith("contextmenu")) && target.classList.contains("lp-ready"), target.got.join(" "));
      doc.fire("pointerup", {}, target);
      t.ok("ドラッグできる行: 動かさずに離すと置いた位置で開き、合図を外す", target.got.includes("contextmenu@30,40") && !target.classList.contains("lp-ready"), target.got.join(" "));
      const click = doc.fire("click", {}, target);
      t.ok("ドラッグできる行: 開いたあとの click を捨てる", click.stopped && click.ev.defaultPrevented);
      t.ok("ドラッグできる行: 次の click は通す", !doc.fire("click", {}, target).stopped);
    }
    {
      const doc = fakeDoc(), target = fakeTarget({ draggable: true });
      setupLongPress({ doc, delay: 20 });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 0, clientY: 0 }, target);
      await sleep(5);
      doc.fire("pointerup", {}, target);
      await sleep(30);
      t.ok("ドラッグできる行: 短く押して離すときは開かない", !target.got.some((g) => g.startsWith("contextmenu")));
      t.ok("ドラッグできる行: 短い押下の click は通す", !doc.fire("click", {}, target).stopped);
    }
    {
      const doc = fakeDoc(), target = fakeTarget({ draggable: true });
      setupLongPress({ doc, delay: 20 });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 0, clientY: 0 }, target);
      await sleep(30);
      doc.fire("pointermove", { clientX: 0, clientY: 30 }, target);
      doc.fire("pointerup", {}, target);
      t.ok("ドラッグできる行: 合図のあと動かしたら開かず、合図を外す", !target.got.some((g) => g.startsWith("contextmenu")) && !target.classList.contains("lp-ready"), target.got.join(" "));
    }
    {
      const doc = fakeDoc(), target = fakeTarget({ draggable: true });
      setupLongPress({ doc, delay: 20 });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 0, clientY: 0 }, target);
      doc.fire("pointermove", { clientX: 0, clientY: 30 }, target);
      await sleep(40);
      doc.fire("pointerup", {}, target);
      t.ok("ドラッグできる行: 合図の前に動かしていたら開かない", !target.got.some((g) => g.startsWith("contextmenu")));
    }
    {
      const doc = fakeDoc(), target = fakeTarget({ draggable: true });
      setupLongPress({ doc, delay: 20 });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 0, clientY: 0 }, target);
      await sleep(30);
      doc.fire("pointercancel", {}, target);
      t.ok("ドラッグできる行: pointercancel なら開かず、合図を外す", !target.got.some((g) => g.startsWith("contextmenu")) && !target.classList.contains("lp-ready"));
    }
    {
      const doc = fakeDoc(), target = fakeTarget({ draggable: true });
      setupLongPress({ doc, delay: 20 });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 0, clientY: 0 }, target);
      await sleep(30);
      doc.fire("dragstart", { clientX: 0, clientY: 30 }, target);
      doc.fire("pointerup", {}, target);
      t.ok("ドラッグできる行: 動きを伴う dragstart なら開かず、合図を外す", !target.got.some((g) => g.startsWith("contextmenu@")) && !target.classList.contains("lp-ready"), target.got.join(" "));
    }
    {
      const doc = fakeDoc(), target = fakeTarget({ draggable: true });
      setupLongPress({ doc, delay: 20 });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 5, clientY: 5 }, target);
      await sleep(30);
      doc.fire("dragstart", { clientX: 5, clientY: 5 }, target);   // Android は長押しの時点で出す
      t.ok("ドラッグできる行: 動いていない dragstart では合図を消さない", target.classList.contains("lp-ready"));
      doc.fire("pointerup", {}, target);
      t.ok("ドラッグできる行: 動いていない dragstart のあと離しても開く", target.got.includes("contextmenu@5,5"), target.got.join(" "));
    }
    {
      const doc = fakeDoc(), target = fakeTarget({ draggable: true });
      setupLongPress({ doc, delay: 20 });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 5, clientY: 5 }, target);
      await sleep(5);
      const os = doc.fire("contextmenu", {}, target);   // Android・Windows のタッチ: OS が押している間に出す
      await sleep(30);
      t.ok("ドラッグできる行: OS の contextmenu はその場で開かず先送りする", os.stopped && os.ev.defaultPrevented && !target.got.some((g) => g === "contextmenu" || g.startsWith("contextmenu@")));
      t.ok("ドラッグできる行: OS の contextmenu のあとも delay で合図を付ける", target.classList.contains("lp-ready"), target.got.join(" "));
      doc.fire("pointerup", {}, target);
      const menus = target.got.filter((g) => g === "contextmenu" || g.startsWith("contextmenu@"));
      t.ok("ドラッグできる行: OS の分と重ねず、離したときに 1 回だけ開く", menus.join() === "contextmenu@5,5", target.got.join(" "));
    }
    {
      const doc = fakeDoc(), target = fakeTarget();
      setupLongPress({ doc, delay: 20 });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 0, clientY: 0 }, target);
      doc.fire("pointermove", { clientX: 0, clientY: 30 }, target);
      await sleep(40);
      t.ok("動かした（スクロール）なら起こさない", !target.got.some((g) => g.startsWith("contextmenu@")));
    }
    {
      const doc = fakeDoc(), target = fakeTarget();
      setupLongPress({ doc, delay: 20 });
      doc.fire("pointerdown", { pointerType: "mouse", clientX: 0, clientY: 0 }, target);
      await sleep(40);
      const skipDoc = fakeDoc(), field = fakeTarget({ skip: true });
      setupLongPress({ doc: skipDoc, delay: 20 });
      skipDoc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 0, clientY: 0 }, field);
      await sleep(40);
      t.ok("マウス・入力欄・「…」では起こさない", ![...target.got, ...field.got].some((g) => g.startsWith("contextmenu")));
    }
    {
      const doc = fakeDoc(), target = fakeTarget();
      setupLongPress({ doc, delay: 30 });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 5, clientY: 5 }, target);
      await sleep(5);
      const os = doc.fire("contextmenu", {}, target);   // Android: OS が先に出す
      await sleep(50);
      t.ok("OS が先に出したら（Android）そちらを通し、こちらは起こさない", !os.stopped && target.got.filter((g) => g.startsWith("contextmenu")).join() === "contextmenu");
      doc.fire("pointerup", {}, target);
      t.ok("OS の長押しでメニューが開いたときも後の click を捨てる", doc.fire("click", {}, target).stopped);
    }
    {
      const doc = fakeDoc(), target = fakeTarget({ handles: false });
      setupLongPress({ doc, delay: 20 });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 1, clientY: 1 }, target);
      await sleep(40);
      doc.fire("pointerup", {}, target);
      t.ok("受け手が無い場所（本文）では click を奪わない", !doc.fire("click", {}, target).stopped);
    }

    // ---- スクロールの指と分ける（押している間の見た目の合図・指と中身のずれ・惰性のスクロール）
    const hints = (target) => target.got.filter((g) => g.startsWith("longpress-hint@") || g.startsWith("longpress-hint-end@")).map((g) => g.split("@")[0]).join(",");
    const menus = (target) => target.got.filter((g) => g.startsWith("contextmenu@")).length;
    // 待ち時間は本物より短く、ただし CI の揺れ（数十 ms）で順が入れ替わらない幅を取る
    const opts = { delay: 160, hintDelay: 40, settle: 60 };
    {
      const doc = fakeDoc(), target = fakeTarget();
      setupLongPress({ doc, ...opts });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 50, clientY: 50 }, target);
      doc.fire("pointerup", {}, target);
      await sleep(200);
      t.ok("短く触れただけ（hintDelay より前に離す）なら見た目の合図を出さない", hints(target) === "" && menus(target) === 0, target.got.join(" "));
    }
    {
      const doc = fakeDoc(), target = fakeTarget();
      setupLongPress({ doc, ...opts });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 50, clientY: 50 }, target);
      doc.fire("pointermove", { pointerType: "touch", clientX: 50, clientY: 58 }, target);
      doc.fire("pointermove", { pointerType: "touch", clientX: 50, clientY: 80 }, target);   // 縦にスクロールし始めた
      doc.fire("pointercancel", { pointerType: "touch" }, target);
      await sleep(200);
      t.ok("スクロールの指（縦に動かす）では合図もメニューも出さない", hints(target) === "" && menus(target) === 0, target.got.join(" "));
    }
    {
      const doc = fakeDoc(), target = fakeTarget();
      setupLongPress({ doc, ...opts });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 50, clientY: 50 }, target);
      await sleep(80);
      t.ok("指を止めると hintDelay で見た目の合図を出す", hints(target) === "longpress-hint", target.got.join(" "));
      doc.fire("pointermove", { pointerType: "touch", clientX: 50, clientY: 75 }, target);
      await sleep(150);
      t.ok("合図の後に動かしたら（スクロール）合図を終え、メニューは出さない", hints(target) === "longpress-hint,longpress-hint-end" && menus(target) === 0, target.got.join(" "));
    }
    {
      // ゆっくり動かす指: slop の中でも、半分（5px）の円を出たらそこから hintDelay を測り直す
      const doc = fakeDoc(), target = fakeTarget();
      setupLongPress({ doc, delay: 600, hintDelay: 150 });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 50, clientY: 50 }, target);
      await sleep(100);
      doc.fire("pointermove", { pointerType: "touch", clientX: 50, clientY: 57 }, target);   // 7px（slop の中・円の外）
      await sleep(100);
      t.ok("ゆっくり動いて 5px の円を出た指には、元の hintDelay で合図を出さない", hints(target) === "", target.got.join(" "));
      await sleep(150);
      t.ok("動いた先で hintDelay とどまれば合図を出す", hints(target) === "longpress-hint", target.got.join(" "));
      doc.fire("pointerup", {}, target);
    }
    {
      const doc = fakeDoc(), target = fakeTarget();
      setupLongPress({ doc, ...opts });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 50, clientY: 50 }, target);
      doc.fire("pointermove", { pointerType: "touch", clientX: 53, clientY: 54 }, target);   // 手ぶれ（5px）
      doc.fire("touchmove", { touches: [{ clientX: 47, clientY: 56 }] }, target);
      await sleep(240);
      t.ok("数 px の手ぶれでは取り消さず、delay で置いた位置に開き合図を終える", menus(target) === 1 && target.got.includes("contextmenu@50,50") && hints(target) === "longpress-hint,longpress-hint-end", target.got.join(" "));
    }
    {
      const doc = fakeDoc(), target = fakeTarget();
      setupLongPress({ doc, ...opts });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 50, clientY: 50 }, target);
      doc.fire("touchmove", { touches: [{ clientX: 50, clientY: 70 }] }, target);   // pointermove が来ない環境でも touchmove の距離で
      await sleep(200);
      t.ok("touchmove の距離が slop を越えたら取り消す", menus(target) === 0 && hints(target) === "", target.got.join(" "));
      const doc2 = fakeDoc(), target2 = fakeTarget();
      setupLongPress({ doc: doc2, ...opts });
      doc2.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 50, clientY: 50 }, target2);
      doc2.fire("touchmove", { touches: [{ clientX: 50, clientY: 50 }, { clientX: 120, clientY: 90 }] }, target2);
      await sleep(200);
      t.ok("2 本目の指（拡大）なら取り消す", menus(target2) === 0, target2.got.join(" "));
    }
    {
      const doc = fakeDoc(), target = fakeTarget();
      const scroller = { scrollLeft: 0, scrollTop: 100, parentElement: null };
      target.parentElement = scroller;
      setupLongPress({ doc, ...opts });
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 50, clientY: 50 }, target);
      scroller.scrollTop = 104;
      doc.fire("scroll", {}, scroller);
      await sleep(80);
      t.ok("中身が slop 以内しか動かない scroll では取り消さない", hints(target) === "longpress-hint", target.got.join(" "));
      scroller.scrollTop = 130;
      doc.fire("scroll", {}, scroller);
      await sleep(150);
      t.ok("押した要素の祖先が slop を越えてスクロールしたら、合図を終えメニューを出さない", menus(target) === 0 && hints(target) === "longpress-hint,longpress-hint-end", target.got.join(" "));
    }
    {
      const doc = fakeDoc(), target = fakeTarget();
      setupLongPress({ doc, ...opts });
      // はじいてスクロール（ブラウザーが指を取る）→ 指を離した後も惰性で scroll が続く → その間に指を置いて止める
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 50, clientY: 300 }, target);
      doc.fire("pointercancel", { pointerType: "touch" }, target);
      doc.fire("scroll", {}, {});
      await sleep(10);
      doc.fire("scroll", {}, {});
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 50, clientY: 200 }, target);
      await sleep(240);
      t.ok("惰性のスクロールを止めた指は、そのまま置いても長押しにしない", hints(target) === "" && menus(target) === 0, target.got.join(" "));
      doc.fire("pointerup", {}, target);
      await sleep(100);   // 惰性が止まって settle より経った
      doc.fire("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 50, clientY: 200 }, target);
      await sleep(240);
      t.ok("スクロールが止まった後に置いた指は、いつも通り長押しになる", menus(target) === 1 && hints(target) === "longpress-hint,longpress-hint-end", target.got.join(" "));
    }
  } finally {
    if (hadMouseEvent) globalThis.MouseEvent = saved; else delete globalThis.MouseEvent;
  }

  // ---------------------------------------------------------------- 「…」
  {
    const opened = [];
    const b = moreButton("row-more", "「題」の操作", (x, y) => opened.push([x, y]));
    b.getBoundingClientRect = () => ({ left: 100, bottom: 50, right: 130, top: 20 });
    let stopped = 0;
    b.onclick({ stopPropagation: () => { stopped++; }, preventDefault() {} });
    t.ok("「…」: 押すとボタンの左下で開き、行へは伝えない", opened.length === 1 && opened[0][0] === 100 && opened[0][1] === 54 && stopped === 1);
    t.ok("「…」: 名前と、メニューを開くことを読み上げる", b.attrs["aria-label"] === "「題」の操作" && b.attrs["aria-haspopup"] === "menu" && b.className.includes("more-btn"));
  }
}
