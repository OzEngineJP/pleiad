// 返答の本文は 1 コマに 1 回だけ描き直す（web/live-turn.mjs の appendText・flushStream）。
// デルタごとに Markdown を最初から作り直し、会話全体のレイアウトを強制すると、スマホの CPU では
// デルタの間隔に追いつかず、数秒〜十数秒コマが出なかった（issue #37）。時間ではなく、変換と筋の貼り直しの回数で見る。
// rAF は手で進める。流れが終わる所（text.end・ツール・発言を閉じる）と会話の切り替えでは、貯めた分を取りこぼさず、別の会話へ描かない。
import { withReactHistory } from '../lib/history-react.mjs';
import { liveTurnProbe } from '../lib/live-turn-probe.mjs';

export const name = "stream-frames";
export const title = "text.delta は 1 コマに 1 回だけ描く。流れの終わりでは描き切り、会話を切り替えたら別の会話へ描かない";

export default withReactHistory(async function (t) {
  const probes = [];
  const screen = (options) => {
    const probe = liveTurnProbe(options);
    probes.push(probe);
    probe.deltas = texts => { for (const text of texts) probe.live.appendText(text); };
    return probe;
  };
  try {
    // 1. 同じコマの中のデルタ 100 回で、Markdown の変換は 1 回、筋の貼り直しは 1 回以下
    {
      const s = screen();
      s.deltas(Array.from({ length: 100 }, (_, i) => `${i},`));
      const body = s.live.streamEl;
      t.ok("コマが来るまで、デルタは変換しない", s.counts.conversions === 0 && body.innerHTML === "");
      t.ok("デルタは本文の正本（dataset.raw）へ貯める", body.dataset.raw === Array.from({ length: 100 }, (_, i) => `${i},`).join(""));
      t.ok("100 デルタで積む rAF は 1 つ", s.frames.length === 1, `${s.frames.length}`);
      const layoutsBefore = s.counts.layouts;
      s.frame();
      t.ok("コマが来ると、Markdown の変換は 1 回、筋の貼り直しはその描画で 1 回以下", s.counts.conversions === 1 && s.counts.layouts - layoutsBefore <= 1, `変換 ${s.counts.conversions} 回、貼り直し ${s.counts.layouts - layoutsBefore} 回`);
      t.ok("コマで描いた本文に最後の文字まで入っている", body.innerHTML === `<p>${body.dataset.raw}</p>` && body.innerHTML.includes("99,"));
      t.ok("稼働表示の更新は最初の 1 回だけ（文言が変わったときだけ）", s.counts.shows === 1, `${s.counts.shows} 回`);
      s.deltas(["a", "b", "c"]);
      s.frame();
      t.ok("次のコマも 1 回にまとまり、続きまで描かれる", s.counts.conversions === 2 && body.innerHTML.endsWith("abc</p>"));
      s.frame();
      t.ok("デルタが無ければ、コマが来ても描かない", s.counts.conversions === 2);
    }

    // 2. 稼働表示の文言が変わったら更新する（考え中 → 書いている）
    {
      const s = screen();
      s.deltas(["x"]);
      s.live.activity.text = "thinking";
      s.deltas(["y"]);
      t.ok("稼働表示の文言が変わったときは更新する", s.counts.shows === 2 && s.live.activity.text !== "thinking");
      s.live.activity.el = null;
      s.deltas(["z"]);
      t.ok("稼働表示の行が外れたときも出し直す", s.counts.shows === 3);
    }

    // 3. text.end などで流れが終わるときは、コマを待たずに最後の文字まで同期で描く
    {
      const s = screen();
      s.deltas(["あ", "い", "う"]);
      const body = s.live.streamEl;
      s.live.endStream();
      t.ok("endStream は貯めた分を同期で最後の文字まで描き切る", body.innerHTML === "<p>あいう</p>" && s.counts.conversions === 1);
      t.ok("描き切った後、本文の要素の参照は外れる", s.live.streamEl === null);
      s.frame();
      t.ok("描き切った後にコマが来ても、二重には描かない", s.counts.conversions === 1);
      s.deltas(["え"]);
      t.ok("次の本文は新しい要素へ貯まる（前の要素は書き換えない）", s.live.streamEl !== body && body.innerHTML === "<p>あいう</p>");
      s.live.closeTurnEl();
      t.ok("closeTurnEl（ツール・中断・ターン終了の前）も貯めた分を描き切る", s.live.streamEl === null && s.counts.conversions === 2);
    }

    // 3b. 描き終えた後でも、流れの終わりでは最後のブロックを確定させる。コマの描き方は確定させない
    {
      const s = screen();
      s.deltas(["あ", "い"]);
      s.frame();
      t.ok("コマで描くときは、流れの終わりではない（確定させない）", s.counts.conversions === 1 && s.counts.finals === 0);
      s.live.endStream();
      t.ok("貯めた分が無くても、endStream は確定させて 1 回描き直す", s.counts.conversions === 2 && s.counts.finals === 1 && s.live.streamEl === null);
      s.live.endStream();
      t.ok("本文が無いときの endStream は何も描かない", s.counts.conversions === 2);
      s.deltas(["う"]);
      s.live.closeTurnEl();
      t.ok("closeTurnEl（発言を閉じる）も確定させて描く", s.counts.finals === 2 && s.live.streamEl === null);
      s.deltas(["え"]);
      s.live.flushStream();
      t.ok("flushStream を引数なしで呼んでも（履歴の再生の後）確定させない", s.counts.finals === 2);
    }

    // 4. 会話を切り替えたら、前の会話の文字を新しい会話へ描かない
    {
      const s = screen();
      s.deltas(["古い会話の文字"]);
      const old = s.live.streamEl;
      old.remove();                              // 筋ごと捨てられた（thread.replaceChildren）
      s.live.resetLiveTurn();
      s.frame();
      t.ok("切り替えの前に描かれなかった分は、捨てた本文に描かない", s.counts.conversions === 0 && old.innerHTML === "");
      t.ok("切り替えは積んでいたコマを取り消す", s.frames.every(f => !f));
      s.deltas(["新しい会話の文字"]);
      s.frame();
      const fresh = s.live.streamEl;
      t.ok("新しい会話の本文には、新しい会話の文字だけが描かれる", fresh !== old && fresh.innerHTML === "<p>新しい会話の文字</p>" && old.innerHTML === "");
    }
    {
      // 要素だけ外れても（枝の切り替えで行が剥がれる）、筋の貼り直しも末尾への追従もしない
      const s = screen();
      s.deltas(["外れる"]);
      const gone = s.live.streamEl;
      gone.remove();
      const before = s.log.scrollTop;
      const layoutsBefore = s.counts.layouts;
      s.frame();
      t.ok("外れた本文では、筋を貼り直さず、末尾へも飛ばない", s.counts.layouts === layoutsBefore && s.log.scrollTop === before);
    }

    // 5. 末尾を見ているときだけ末尾へ追う
    {
      const s = screen({ bottom: true });
      s.deltas(["a"]);
      s.frame();
      t.ok("末尾を見ていれば、描いた後に末尾へ追う", s.log.scrollTop === s.log.scrollHeight);
      const r = screen({ bottom: false });
      r.deltas(["a"]);
      r.frame();
      t.ok("読み返しているときは、勝手に末尾へ飛ばさない", r.log.scrollTop === 0);
      r.deltas(["b"]);
      r.live.endStream();
      t.ok("描き切るときも、読み返している位置は動かさない", r.log.scrollTop === 0);
    }

    // 6. 中断を頼んだ後は、稼働表示が「中断している」のままなので、デルタごとには更新し直さない
    {
      const s = screen({ stopping: () => true });
      s.deltas(["a", "b", "c", "d"]);
      t.ok("中断している間、稼働表示はデルタごとに更新し直さない", s.counts.shows === 1, `${s.counts.shows} 回`);
    }
  } finally {
    for (const probe of probes.splice(0).reverse()) probe.dispose();
  }
});
