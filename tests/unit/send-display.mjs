// 送った発言の表示（承認済み 2026-11-24）。
// 送った発言は押した瞬間に会話の中の吹き出しとして出て、下の 1 行（.outbox-status）に今の状態を 1 つだけ出す。
//   送信中（［取り消す］なし）／送信待ち（薄い面・会話の一番下・理由と［取り消す］）／保留・結果不明・送れなかった（［再送する］［取り消す］）
// ここでは、行の描き（React の UnsentMessage）と、会話の本文の面（web/conversation-view.mjs）が送信待ちの一覧（outbox）をどう吹き出しにするかを確かめる。
// 画面の組み立て（押した瞬間の吹き出し・入力欄を空にする・新しい会話）は tests/unit/composer-new-session.mjs、ブラウザーでは tests/browser/messages.cjs。
import { createConversationView } from "../../web/conversation-view.mjs";
import { createVoiceDelivery } from "../../web/voice/delivery.mjs";
import { createMessageRows } from "../../web/history/message-rows.mjs";
import { whenText } from "../../web/client-format.mjs";
import { act as reactAct } from "react";
import { mock } from "node:test";
import { historyBodies, withReactHistory } from "../lib/history-react.mjs";
import { t as tr } from "../../web/i18n.mjs";

export const name = "send-display";
export const title = "送った発言の表示: 吹き出しの下の 1 行（送信中・送信待ち・保留・結果不明・送れなかった）と、送信待ちの吹き出しの並び";

function userMsg(text) {
  const m = document.createElement("div"); m.className = "m user";
  const body = document.createElement("div"); body.className = "body";
  body.textContent = text;
  m.append(body);
  return m;
}

function makeView(extra = {}) {
  const thread = document.createElement("div"); thread.className = "thread";
  const log = document.createElement("div"), frame = document.createElement("div");
  document.querySelector("main").append(thread);
  const calls = [];
  const hooks = {
    userMsg, historyBodies: historyBodies(), isBusy: () => false, isLoadingSession: () => false, currentSession: () => "s1", backendVocab: () => null,
    outbox: () => [], paintOutbox: () => { calls.push("paint"); }, markSentBy() {},
    messageAction: async (id, action) => { calls.push(`${action}:${id}`); },
    ...extra,
  };
  const view = createConversationView({ sessionId: null, log, thread, frame, role: "main", hooks });
  return { view, thread, calls };
}

const buttons = status => [...status.querySelectorAll("button")];
async function click(button) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try { await reactAct(async () => button.click()); }
  finally { delete globalThis.IS_REACT_ACT_ENVIRONMENT; }
}
const labels = status => buttons(status).map(b => b.textContent);
const order = thread => [...thread.children].map(w => w.dataset.messageId);
const statusOf = row => row.querySelector(".outbox-status");
const item = (id, status, extra = {}) => ({ id, status, args: { prompt: `本文 ${id}` }, at: "2026-11-24T00:00:00Z", ...extra });

export default withReactHistory(async t => {
    const [retry, cancel, edit] = [tr("outbox.retry"), tr("outbox.cancel"), tr("schedule.rowEdit")];
    t.ok("（前提）3 つの操作の語は互いに違う", new Set([retry, cancel, edit]).size === 3, `${retry}/${cancel}/${edit}`);

    // ---------------------------------------------------------------- 吹き出しの下の 1 行（paintUnsent）
    {
      const line = (kind, options) => {
        const status = document.createElement("div");
        historyBodies().unsentMessage(status, { kind, ...options });
        return status;
      };
      const act = { retry: async () => {}, cancel: async () => {}, edit: async () => {} };
      const old = line("unknown", { act: { copy: async () => {}, cancel: act.cancel } });
      t.ok("印のない文にはコピーと取り消しだけを出す", labels(old).join() === [tr("chat.message.copy"), cancel].join()
        && !old.textContent.includes(tr("outbox.unknownHint")));

      const failed = line("failed", { error: "未接続", act });
      t.ok("送れなかった: 「✕ 送れませんでした · 理由」と［再送する］［取り消す］", failed.textContent.startsWith(tr("chat.delivery.failed")) && failed.textContent.includes(" · 未接続")
        && labels(failed).join() === [retry, cancel].join() && failed.classList.contains("outbox-status-failed"));
      t.ok("送れなかったの理由が空なら「 · 」を付けない", !line("failed", { act }).textContent.includes(" · "));
      const unknown = line("unknown", { act });
      t.ok("結果不明: 強い字の「送信結果を確認できません」と注意の一文、［再送する］［取り消す］", unknown.textContent.includes(tr("outbox.status.unknown")) && unknown.textContent.includes(tr("outbox.unknownHint"))
        && unknown.children[0].tagName === "B" && labels(unknown).join() === [retry, cancel].join());
      const paused = line("paused", { act });
      t.ok("保留: 「送信を保留中」と［再送する］［取り消す］", paused.textContent.includes(tr("outbox.status.paused")) && labels(paused).join() === [retry, cancel].join());

      const waits = [
        [{ reason: "turn" }, tr("outbox.waitTurn")], [{ reason: "turn", detail: "reserved" }, tr("outbox.waitReply")], [{ reason: "order" }, tr("outbox.waitOrder")],
        [{ reason: "preparing" }, tr("outbox.preparing")],
      ];
      for (const [waiting, text] of waits) {
        const s = line("queued", { waiting, act: { cancel: act.cancel } });
        t.ok(`送信待ち（${waiting.reason}${waiting.detail ? `・${waiting.detail}` : ""}）: 理由の文と［取り消す］だけ（再送は出さない）`, s.textContent.includes(text) && labels(s).join() === cancel);
      }
      t.ok("送信待ちで［編集］の動きがあれば［編集］［取り消す］の順（スレッド・子の入力欄）", labels(line("queued", { act })).join() === [edit, cancel].join());
      t.ok("待つ理由が無い送信待ち（受け付けたばかり）は「送信中」と読む", line("queued", { act: { cancel: act.cancel } }).textContent.includes(tr("chat.delivery.sending")));
      t.ok("動きを渡さなければボタンを出さない", buttons(line("failed", { error: "x" })).length === 0);

      // 押したら動きを呼ぶ。失敗したら行の最後に理由を出す。押している間は押せない
      let ran = 0;
      const ok = line("failed", { act: { retry: async () => { ran++; } } });
      await click(buttons(ok)[0]);
      t.ok("［再送する］を押すと動きを呼ぶ。終われば押せる", ran === 1 && buttons(ok)[0].disabled === false);
      const bad = line("failed", { act: { retry: async () => { throw new Error("まだ未接続です"); } } });
      await click(buttons(bad)[0]);
      t.ok("動きが失敗したら、行の最後に理由を出す", bad.children[bad.children.length - 1].textContent === "まだ未接続です" && bad.children[bad.children.length - 1].className === "hint err");
    }

    // ---------------------------------------------------------------- 送信中 → 渡った
    {
      const { view, thread } = makeView();
      const row = view.ensureMessageRow("m1", "こんにちは", "2026-11-24T00:00:00Z");
      view.markDelivery(row, "sending");
      view.clearDeliveryTimer(row);
      t.ok("送信中: 吹き出しの下に「送信中」だけ。［取り消す］は出さない", statusOf(row).textContent === tr("chat.delivery.sending") && buttons(statusOf(row)).length === 0 && statusOf(row).classList.contains("outbox-status-mark"));
      t.ok("送信中の吹き出しは普通の行（薄い面にせず、会話の一番下に固定もしない）", !row.classList.contains("notyet") && row.dataset.unsent === undefined && row.parentElement === thread);
      view.markDelivery(row, "sent");
      t.ok("渡ったら 1 行ごと消える", statusOf(row).textContent === "" && !statusOf(row).classList.contains("outbox-status-mark") && row.dataset.deliverySending === undefined);
      view.markDelivery(row, "sending"); view.clearDeliveryTimer(row);
      view.settleSending();
      t.ok("ターンが終わっても「送信中」のまま残った吹き出しは片付く（渡った合図が来なかったとき）", statusOf(row).textContent === "");
    }

    {
      const { view } = makeView();
      const row = view.ensureMessageRow("delayed", "本文", "2026-11-24T00:00:00Z");
      const status = statusOf(row);
      mock.timers.enable({ apis: ["setTimeout"] });
      try {
        view.markDelivery(row, "sending");
        mock.timers.tick(149);
        t.ok("送信直後は回転マークを出さない", !status.querySelector(".run"));
        mock.timers.tick(1);
        t.ok("送信が続くと回転マークを出す", status.querySelector(".run")?.title === tr("chat.delivery.sending"));
        view.markDelivery(row, "pending");
        mock.timers.tick(150);
        t.ok("配送確認待ちの文言と回転マークを出す", status.textContent === tr("chat.delivery.pending")
          && status.querySelector(".run")?.title === tr("chat.delivery.notYet"));
        view.markDelivery(row, "sending");
        view.markDelivery(row, "sent");
        mock.timers.tick(150);
        t.ok("配送確認後に回転マークが出ない", status.childNodes.length === 0);
      } finally { mock.timers.reset(); }
    }

    // ---------------------------------------------------------------- 送信待ち: 薄い面・会話の一番下・後から渡った発言はその手前
    {
      const { view, thread, calls } = makeView();
      const row = view.ensureMessageRow("q1", "あとで送る", "2026-11-24T00:00:00Z", null, null, true);
      view.paintUnsentRow(row, "queued", { waiting: { reason: "turn" }, act: { cancel: () => calls.push("act-cancel") } });
      t.ok("送信待ち: 一段薄い面（notyet）・印（unsent=queued）・理由の文・［取り消す］", row.classList.contains("notyet") && row.dataset.unsent === "queued"
        && statusOf(row).textContent.includes(tr("outbox.waitTurn")) && labels(statusOf(row)).join() === cancel);
      const later = view.ensureMessageRow("d1", "渡った発言", "2026-11-24T00:00:01Z");
      view.markDelivery(later, "sent");
      t.ok("あとから渡った発言は、送信待ちの吹き出しの手前に入る（送信待ちは会話の一番下のまま）", order(thread).join() === "d1,q1", order(thread).join());
      const second = view.ensureMessageRow("q2", "もう 1 つ", "2026-11-24T00:00:02Z", null, null, true);
      view.paintUnsentRow(second, "queued", { waiting: { reason: "order" }, act: { cancel: () => {} } });
      t.ok("送信待ちが複数あれば送った順に一番下へ並ぶ", order(thread).join() === "d1,q1,q2", order(thread).join());
      view.markDelivery(row, "sent");
      t.ok("渡ったら薄い面をやめ、渡った位置（送信待ちの手前）へ移り、行は消える", !row.classList.contains("notyet") && row.dataset.unsent === undefined && order(thread).join() === "d1,q1,q2"
        && statusOf(row).textContent === "");
      await click(buttons(statusOf(second))[0]);
      t.ok("［取り消す］を押すと動きを呼び、吹き出しを会話から下げる", order(thread).join() === "d1,q1" && !second.isConnected);
    }

    // ---------------------------------------------------------------- 送信待ちの一覧（outbox）から吹き出しを組む
    {
      const { view, thread, calls } = makeView();
      view.syncOutboxRows([
        item("a", "queued", { waiting: { reason: "turn" } }),
        item("b", "paused"),
        item("c", "unknown"),
        item("d", "failed", { error: "接続が切れました" }),
        item("e", "queued"),
      ]);
      const rowOf = id => [...thread.children].find(w => w.dataset.messageId === id);
      t.ok("送信待ち: 薄い面・理由の文・［取り消す］（吹き出しの本文は送った文）", rowOf("a").classList.contains("notyet") && statusOf(rowOf("a")).textContent.includes(tr("outbox.waitTurn"))
        && labels(statusOf(rowOf("a"))).join() === cancel && rowOf("a").querySelector(".body").textContent === "本文 a");
      t.ok("保留: 薄い面・［再送する］［取り消す］", rowOf("b").classList.contains("notyet") && statusOf(rowOf("b")).textContent.includes(tr("outbox.status.paused")) && labels(statusOf(rowOf("b"))).join() === [retry, cancel].join());
      t.ok("結果不明: 薄い面にはしない・「送信結果を確認できません」・［再送する］［取り消す］", !rowOf("c").classList.contains("notyet") && rowOf("c").dataset.unsent === "unknown"
        && statusOf(rowOf("c")).textContent.includes(tr("outbox.status.unknown")) && labels(statusOf(rowOf("c"))).join() === [retry, cancel].join());
      t.ok("送れなかった（サーバーが失敗にした）: 本文は吹き出しに残り、「✕ 送れませんでした · 理由」・［再送する］［取り消す］",
        rowOf("d").dataset.unsent === "failed" && statusOf(rowOf("d")).textContent.includes(` · 接続が切れました`) && labels(statusOf(rowOf("d"))).join() === [retry, cancel].join() && rowOf("d").querySelector(".body").textContent === "本文 d");
      t.ok("受け付けたばかり（待つ理由なし）は「送信中」の吹き出し（薄い面にせず・ボタンなし）", statusOf(rowOf("e")).textContent === tr("chat.delivery.sending") && !rowOf("e").classList.contains("notyet") && buttons(statusOf(rowOf("e"))).length === 0);
      t.ok("送信待ちと保留は、渡ったものより下（会話の一番下）に並ぶ", order(thread).slice(-2).join() === "a,b" && order(thread).slice(0, 3).join() === "c,d,e", order(thread).join());
      t.ok("一覧を反映したあと、入力欄まわりを描き直す（hooks.paintOutbox）", calls.includes("paint"));

      // 渡った・取り消した
      view.syncOutboxRows([item("a", "sending")]);
      t.ok("渡し始めた（sending）: 薄い面をやめて「送信中」へ戻る", !rowOf("a").classList.contains("notyet") && statusOf(rowOf("a")).textContent === tr("chat.delivery.sending"));
      view.syncOutboxRows([item("b", "cancelled")]);
      t.ok("取り消した（cancelled）: 吹き出しを会話から下げる", rowOf("b") === undefined);

      // 押したときの動き
      await click(buttons(statusOf(rowOf("c")))[0]);
      await click(buttons(statusOf(rowOf("c")))[1]);
      t.ok("［再送する］［取り消す］は messageAction に流れる。［取り消す］のあと吹き出しは下がる", calls.includes("retry:c") && calls.includes("cancel:c") && rowOf("c") === undefined, calls.join());
    }

    {
      const bodies = historyBodies();
      const clearDeliveryStatus = bodies.clearDeliveryStatus;
      const cleared = [];
      bodies.clearDeliveryStatus = target => { cleared.push(target); clearDeliveryStatus(target); };
      const voiceDelivery = createVoiceDelivery({ cancel: async () => {} });
      const { view, thread } = makeView({ historyBodies: bodies, voiceDelivery });
      const rowOf = id => [...thread.children].find(w => w.dataset.messageId === id);

      voiceDelivery.claim("v1");
      view.syncOutboxRows([item("v1", "queued", { waiting: { reason: "turn" } })]);
      const voiceRow = rowOf("v1");
      t.ok("声の送信待ちは、行ができる前の outbox 更新でも通常の React 送信待ちを描かず、最初から声の時計の一行にする", voiceRow.dataset.vcVoice === "1"
        && statusOf(voiceRow).classList.contains("vc-dl-queued") && statusOf(voiceRow).textContent.includes(tr("voice.delivery.queued"))
        && !statusOf(voiceRow).textContent.includes(tr("outbox.waitTurn")) && labels(statusOf(voiceRow)).join() === cancel);
      t.ok("声の送信待ちは、通常の送信待ちの末尾固定（notyet）にしない", !voiceRow.classList.contains("notyet") && voiceRow.dataset.unsent === undefined);

      const mixed = view.ensureMessageRow("v2", "React の行", "2026-11-24T00:00:03Z");
      view.paintUnsentRow(mixed, "queued", { waiting: { reason: "turn" }, act: { cancel: async () => {} } });
      voiceDelivery.adopt(mixed);
      cleared.length = 0;
      view.syncOutboxRows([item("v2", "queued", { waiting: { reason: "turn" } })]);
      t.ok("React の送信待ちが残った行を声の表示へ替えるときは、手で消す前に React の描画を外す", cleared.includes(statusOf(mixed))
        && statusOf(mixed).classList.contains("vc-dl-queued") && statusOf(mixed).textContent.includes(tr("voice.delivery.queued")));
      bodies.clearDeliveryStatus = clearDeliveryStatus;
    }

    // ---------------------------------------------------------------- 主と子の違い
    {
      // 主: AI 側の失敗の行は今の描き（markFailedMessage）に任せる。子: 理由と［再送する］［取り消す］だけ
      const seen = [];
      const main = makeView({ markFailedMessage: (row, it) => seen.push(`${it.id}:${row.dataset.messageId}`) });
      main.view.syncOutboxRows([item("f", "failed", { error: "x" })]);
      t.ok("主の失敗は markFailedMessage（直す入口まで描く今の経路）に渡す。吹き出しの本文は残る", seen.join() === "f:f" && main.thread.children[0].querySelector(".body").textContent === "本文 f");
      const child = makeView({ editQueued: async () => {} });
      child.view.syncOutboxRows([item("g", "queued", { waiting: { reason: "turn" } })]);
      t.ok("子の送信待ちは［編集］［取り消す］（編集は入力欄へ戻す）", labels(statusOf(child.thread.children[0])).join() === [edit, cancel].join());
      const plain = makeView();
      plain.view.syncOutboxRows([item("h", "queued", { waiting: { reason: "turn" } })]);
      t.ok("主の送信待ちには［編集］を出さない（［取り消す］だけ）", labels(statusOf(plain.thread.children[0])).join() === cancel);
    }

    // ---------------------------------------------------------------- 発言の見出しの時刻（今日は時:分、今日でなければ月日も）
    {
      mock.timers.enable({ apis: ["Date"], now: new Date(2026, 9, 3, 15, 0).getTime() });
      try {
        const today = new Date(2026, 9, 3, 9, 41).toISOString(), before = new Date(2026, 9, 2, 9, 41).toISOString();
        const shown = [];
        const rows = createMessageRows({ messageHeader: (_message, _who, time) => shown.push(time), setUuid() {}, historyBodies: historyBodies() });
        for (const at of [today, before]) rows.userMsg("本文", { at, markdown: false });
        t.ok("描くときの見出し: 今日は時:分、前の日は月日と時分", shown[0] === "09:41" && shown[1] === whenText(before) && /10\/2|10月2日/.test(shown[1]), shown.join(" / "));

        const withWhen = text => {
          const m = userMsg(text);
          const who = document.createElement("div"); who.className = "who";
          const when = document.createElement("span"); when.className = "when";
          who.append(when); m.prepend(who);
          return m;
        };
        const { view, thread } = makeView({ userMsg: withWhen, userRaw: row => row.querySelector(".body").textContent });
        view.apply({ type: "userMessage", messageId: "t1", text: "今日", at: today });
        view.apply({ type: "userMessage", messageId: "t2", text: "前の日", at: before });
        const written = [...thread.querySelectorAll(".who .when")].map(n => n.textContent);
        t.ok("会話の本文の面が書き直す見出し: 同じ書き方", written.join("|") === `09:41|${whenText(before)}`, written.join("|"));
      } finally { mock.timers.reset(); }
    }

    // ---------------------------------------------------------------- 会話を読み込んでいる間は吹き出しを足さない
    {
      const { view, thread, calls } = makeView({ isLoadingSession: () => true });
      view.syncOutboxRows([item("l", "queued", { waiting: { reason: "turn" } })]);
      t.ok("履歴を読み込んでいる間は吹き出しを足さず、入力欄まわりの描き直しだけ呼ぶ（読み終えたあとの描きが組む）", thread.children.length === 0 && calls.includes("paint"));
    }
});
