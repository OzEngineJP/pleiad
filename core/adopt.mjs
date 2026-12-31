// 走っているターンの付け直し（無停止の更新 2b-4。docs/specs/host.md）。
// サーバーの adoptTurn とバックエンドの adoptTurn が使う、付け直す元（source）の形と、記録の再生の道。
// サーバーは起動のたびに、保持役の子の一覧から自分の分（札とターンの印を持つ子）を拾う。
//
// 付け直す元（source）は、保持役の子 1 つ分の見え方（core/holder/protocol.mjs の「子の状態」と replay・attach・ack）:
//   state      … { id, alive, exitCode, signal, error, label（札）, seq, first, acked, marks: { name: seq }, truncated }
//   attachable … 続きを受けられるか（保持役の子なら生死によらず真）
//   replay(from, to) … 記録の [seq, line] の配列
//   replayPages(from, to) … 同じものをページごとに返す非同期の列（任意。replayLines が使う。長いターンの記録を全部メモリに載せない）
//   attach(from)     … from 以降の { seq, line } を順に、最後に { exit: { code, signal, error } } を返す非同期の列
//   ack(seq)         … アプリのループで処理し終えた最後の行
import { holderLink } from './holder/link.mjs';
import { REPLAY_PAGE_BYTES } from './holder/protocol.mjs';

/** ターンの始まりの印の名前（保持役の mark。再生はここから） */
export const ADOPT_TURN_MARK = 'turn';

/**
 * 付け直せなかった子を止めるとき、止まった（exit）のを待つ上限 ms（holderSource の abandon）。保持役の木ごとの kill は Windows でも数百 ms で返る。
 * 見届けられなければ記録は残し、保持役の keepMs（core/process.mjs の KEEP_MS）が後で止める
 */
export const ABANDON_WAIT_MS = 3000;

/** 記録の欠けを探るとき、保持役の答えを待つ上限 ms（recordIntact）。空の範囲の読み直しは行を返さないので、保持役が動いていればすぐ返る */
export const RECORD_PROBE_MS = 2000;

/**
 * 付け直しに要る記録（印から後）が欠けていないか（更新の前の知らせ・更新の門。docs/specs/host.md）。
 * 空の範囲 [mark, mark - 1] を読み直し、答えの truncated（印が記録の先頭より前）で見る。行は返らないので軽く、
 * 古い保持役（spool の無い版）も同じ答えを返す。欠けていれば false、欠けていなければ true、印が分からない・答えが無い・時間切れは null
 */
export async function recordIntact(client, id, mark, { timeoutMs = RECORD_PROBE_MS } = {}) {
  if (!client || !Number.isInteger(mark) || mark < 1) return null;
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); timer.unref?.(); });
  try {
    const answer = await Promise.race([client.replay(String(id), mark, mark - 1).catch(() => null), late]);
    if (!answer || typeof answer.truncated !== 'boolean') return null;
    return !answer.truncated;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 記録の [from, to] の [seq, line] を 1 行ずつ返す非同期の列。元が replayPages を持てばページごとに読み（記録の全部をメモリに載せない）、
 * 無ければ replay(from, to) の配列を使う（試験の偽物・展開した元）。欠けていれば投げる
 */
export async function* replayLines(source, from, to) {
  if (typeof source.replayPages === 'function') {
    for await (const page of source.replayPages(from, to)) yield* page;
    return;
  }
  yield* await source.replay(from, to);
}

/**
 * 保持役の子 1 つ分の元（core/holder/client.mjs の HolderClient を包む）。state は保持役の子の状態（welcome.children の 1 件か、自分で起こした子の見込み）。
 * 生きた子も続きを受けられる。attach(from) は out・exit をキューへ溜めて順に返す（attach の答えの直後の行を取りこぼさないよう、出来事の購読は
 * ここで先に始める）。spawned: true は、自分が spawn した子（spawn で最初から親に付いている。attach を送り直さない）。
 * 付け直す側の取り分は write（子の stdin へ。承認の答え・途中送信）・release（終わった子の記録を捨てる。終わりの記録を処理し終えた後）・dispose（購読をやめる）・abandon（付け直せなかった子を止めて手を離す）。
 * redelivered: true は、保持役が付け直しで渡し直す控え（attach の from より前の mcp_message・elicitation。core/holder/holder.mjs）も
 * { seq, line, redelivered: true } で列に入れる（Claude の付け直しは SDK へ流し直す。2c）。attach の答え（子の状態と pendingRequests）は attachedState に残す
 */
export function holderSource(client, state, { spawned = false, redelivered = false } = {}) {
  const id = String(state.id);
  const queue = [];
  let wake = null, stopped = false, abandoning = null;
  // attach の前の write は保持役が捨てる（subscribe していない親は子に触れない）。attach の後に順に送る（付け直す側が最初に出す中断など）
  let attached = spawned;
  const early = [];
  const poke = () => { const w = wake; wake = null; w?.(); };
  const onOut = frame => {
    if (frame.id !== id || (frame.redelivered && !redelivered)) return;
    queue.push(frame.redelivered ? { seq: frame.seq, line: frame.line, redelivered: true } : { seq: frame.seq, line: frame.line });
    poke();
  };
  const onExit = frame => { if (frame.id === id) { queue.push({ exit: { code: frame.code ?? null, signal: frame.signal ?? null, error: frame.error ?? null } }); poke(); } };
  const onDisconnect = reason => { queue.push({ lost: String(reason ?? 'closed') }); poke(); };
  client.on('out', onOut);
  client.on('exit', onExit);
  client.on('disconnect', onDisconnect);
  const source = {
    id,
    client,
    state: { ...state, acked: Number.isInteger(state.acked) ? state.acked : 0, marks: state.marks ?? {} },
    attachable: true,
    acked: Number.isInteger(state.acked) ? state.acked : 0,
    /** 記録の [from, to] をページ（REPLAY_PAGE_BYTES）ごとに [seq, line] の配列で返す非同期の列。欠けていれば投げる */
    async *replayPages(from, to) {
      for (let next = from; next <= to;) {
        const { lines, truncated } = await client.replay(id, next, to, { maxBytes: REPLAY_PAGE_BYTES });
        if (truncated) throw Object.assign(new Error('adopt: the record was truncated'), { code: 'RECORD_TRUNCATED' });
        if (!lines.length) return;
        yield lines.map(({ seq, line }) => [seq, line]);
        next = lines[lines.length - 1].seq + 1;
      }
    },
    /** 記録の [from, to] の [seq, line] の配列（全部を集める。行ごとに処理できる側は replayLines を使う） */
    async replay(from, to) {
      const all = [];
      for await (const page of source.replayPages(from, to)) for (const item of page) all.push(item);
      return all;
    },
    attachedState: null,
    /** attach の答えまで先に済ませる（付け直す側が、答えの pendingRequests を見てから記録を読み直すため）。attach(from) はこの後なら送り直さない */
    async open(from) {
      if (!spawned && !source.attachedState) source.attachedState = await client.attach(id, { from });
      attached = true;
      for (const data of early.splice(0)) client.write(id, data);
      return source.attachedState;
    },
    async *attach(from) {
      await source.open(from);
      for (;;) {
        while (!stopped && !queue.length) await new Promise(resolve => { wake = resolve; });
        if (stopped) return;
        const item = queue.shift();
        if (item.lost) throw new Error(`adopt: the holder connection was lost (${item.lost})`);
        if (item.exit) { yield item; return; }
        if (item.redelivered) { yield item; continue; }      // 控えの渡し直し（通番は from より前。from は進めない）
        if (item.seq < from) continue;                       // 自分で起こした子の最初の記録と、attach の送り直しの重なり
        from = item.seq + 1;
        yield item;
      }
    },
    ack(seq) { if (seq > source.acked) { source.acked = seq; client.ack(id, seq); } },
    write(data) { if (attached) return client.write(id, data); early.push(data); return true; },
    release() { return client.release(id); },
    /** 読みの列を終わらせる（手を離す・止める側。core/context-mcp-held.mjs の close） */
    stop() { stopped = true; poke(); },
    dispose() { client.off('out', onOut); client.off('exit', onExit); client.off('disconnect', onDisconnect); },
    /**
     * 付け直せなかった子を止めて手を離す（持ち主のいない CLI を残さない。server の restoreAdoptedTurns・adoptTurn の失敗）。
     * 木ごと止め、止まったのを見たら記録を捨てる（core/holder/client.mjs の stopChild。付けていなければ今の通番の次から付ける）。
     * 最後に読みの列を終わらせ、購読をやめる。何度呼んでも 1 回だけ動く。戻りは止まったのを見届けたか（投げない）
     */
    abandon({ waitMs = ABANDON_WAIT_MS } = {}) {
      abandoning ??= client.stopChild(id, { waitMs, from: (source.state.seq ?? 0) + 1 })
        .catch(() => false)
        .then(exited => { source.stop(); source.dispose(); return exited; });
      return abandoning;
    },
  };
  return source;
}

/**
 * 起動で付け直す、保持役の子の元（無停止の更新 2b-5）。居る保持役にだけつなぐ（起こさない）。付け直せるのは、札（label）と
 * ターンの印を持つ子だけ。居なければ空。控えの渡し直しも列に入れる（Claude の付け直しが SDK へ流す。2c）
 */
export async function readHolderSources({ dataDir, root, appVersion = '', log = () => {}, observeChildren = () => {} } = {}) {
  let client;
  try { client = await holderLink({ dataDir, root, appVersion, launch: false, log }); }
  catch (error) { if (error?.code === 'HOLDER_NONE') return []; throw error; }
  const children = client.welcome?.children ?? [];
  observeChildren(client, children);
  const sources = [];
  for (const child of children) {
    // 1 つの子が複数のターンを運ぶバックエンド（Codex の共有の app-server）は、子の札の種類（label.k）で登録した口が、ターンごとの元に分ける
    const expand = typeof child.label?.k === 'string' ? childExpanders.get(child.label.k) : null;
    // i18n-ignore: サーバーのログ
    if (expand) sources.push(...await expand({ client, child, log }).catch(error => { log(`  付け直す元を読めない（${child.id}）: ${error?.message ?? error}`); return []; }));
    else if (child.label && Number.isInteger(child.marks?.[ADOPT_TURN_MARK])) sources.push(holderSource(client, child, { redelivered: true }));
  }
  return sources;
}

/**
 * 子の札の種類（label.k）ごとの、子 → ターンごとの元の展開（Codex の共有の app-server。core/backends/codex-held.mjs が登録する）。
 * expand({ client, child, log }) は、付け直す元（restoreTurn が読む state・attachable・dispose を持つもの）の配列を返す
 */
const childExpanders = new Map();
export const registerChildExpander = (kind, expand) => { childExpanders.set(kind, expand); };

/** 重なって届いた出来事を見分ける鍵（uuid・ツールの id を持つものだけ） */
function eventKey(event) {
  if (event?.type === 'text.end' && event.uuid) return `text:${event.uuid}`;
  if ((event?.type === 'tool.start' || event?.type === 'tool.result') && event.id) return `${event.type}:${event.id}`;
  return null;
}

/**
 * 記録を印から流す（バックエンドの adoptTurn が呼ぶ）。normalize(line) は記録の 1 行を今の正規化の出来事の配列にする。
 * - 印から ack までは emit(event, { replay: true })（画面へ出さず、実行中のスナップショットとメモリの状態だけを作る。server の makeEmit）
 * - ack より後ろは普通に emit し、出来事を流し終えた行で ack する
 * - uuid・ツールの id で冪等（重なって届いた発言の終わり・ツールの始まりと結果は 1 回だけ。終わった発言の text.delta も捨てる）
 * 戻り値は { exit, replayed, live, acked }。exit は子の終わり（記録に exit が無いまま列が尽きたら null）
 */
export async function replayRecord({ source, normalize, emit }) {
  const from = source.state.marks?.[ADOPT_TURN_MARK];
  if (!Number.isInteger(from)) throw new Error('adopt: the record has no turn mark');
  // 印より前の ack は前のターンのもの。このターンの再生は印から
  const acked = Math.max(from - 1, source.state.acked ?? 0);
  const seen = new Set();
  let replayed = 0, live = 0, last = acked;
  const pass = async (line, replay) => {
    for (const event of normalize(line) ?? []) {
      const key = eventKey(event);
      if (key && seen.has(key)) continue;
      if (event?.type === 'text.delta' && event.uuid && seen.has(`text:${event.uuid}`)) continue;
      if (key) seen.add(key);
      await emit(event, replay ? { replay: true } : undefined);
    }
  };
  // 再生は中断（signal）でも止めない: 止め始めていたターンの付け直し（T7）でも、実行中のスナップショットは印から全部作る
  if (acked >= from) for await (const [, line] of replayLines(source, from, acked)) {
    await pass(line, true);
    replayed++;
  }
  for await (const item of source.attach(acked + 1)) {
    if (item.exit) return { exit: item.exit, replayed, live, acked: last };
    if (item.redelivered) continue;
    await pass(item.line, false);
    source.ack(item.seq);
    last = item.seq;
    live++;
  }
  return { exit: null, replayed, live, acked: last };
}
