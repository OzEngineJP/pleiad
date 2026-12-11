// 使った人の証（actor proof）をターンと一緒に持つ・つないだままでも取り直す・切れたら止まった訳をスレッドに出す。
// 取り直しの時刻（期限の半分・最短 1 分・失敗は 5 分後）、ブラウザーから今の接続のまま渡す口（POST /_remote/actor-proof）、
// 券の払い先と送信予定が札を運ぶこと、止まった訳の文言（ja・en）、サーバーのつなぎ込み。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { refreshDelay, proofExpiry, keepActorProofFresh, sendActorProof, ACTOR_PROOF_PATH } from '../../web/remote/actor-proof-refresh.mjs';
import { serveActorProof } from '../../core/remote/actor-proof-link.mjs';
import { Channel } from '../../core/remote/channel.mjs';
import { turnBilling } from '../../core/plus/turn-billing.mjs';
import { buildSendRow } from '../../core/send-schedule.mjs';

export const name = 'actor-proof-turn';
export const title = '使った人の証: ターンに結び付ける・つないだまま取り直す・切れたら訳を出して止める';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const tick = () => new Promise(r => setImmediate(r));
const REF = 'ap_AAAAAAAAAAAAAAAAAAAAAA';

/** 署名は見ない（ブラウザーは期限だけ読む）ので、頭と署名は飾り */
function jws(payload) {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'EdDSA' })}.${b64(payload)}.c2ln`;
}

function pair() {
  let dc, hc;
  const deliver = target => bytes => { const b = Buffer.from(bytes); setImmediate(() => target().receive(b)); };
  dc = new Channel({ role: 'device', transport: null, send: deliver(() => hc), hello: { app: 'test', shell: 'desktop' }, pingIntervalMs: 0 });
  hc = new Channel({ role: 'host', transport: null, send: deliver(() => dc), hello: { app: 'test', hostName: 'h' }, pingIntervalMs: 0 });
  dc.start(); hc.start();
  return { dc, hc, close() { dc.close(); hc.close(); } };
}

/** 偽の時計とタイマー */
function clock(start = 1_700_000_000_000) {
  const c = { now: start, timers: [], cleared: [] };
  c.setTimer = (fn, ms) => { const h = { fn, ms }; c.timers.push(h); return h; };
  c.clearTimer = h => { c.cleared.push(h); };
  c.fire = async () => { const h = c.timers.shift(); c.now += h.ms; await h.fn(); };
  return c;
}

export default async function (t) {
  // ── 取り直しの時刻 ──
  {
    const now = 1_700_000_000_000;
    const exp = Math.floor(now / 1000) + 12 * 3600;
    const tok = jws({ exp });
    t.ok('期限を読む', proofExpiry(tok) === exp * 1000);
    t.ok('期限の半分で取り直す', refreshDelay(tok, now) === Math.floor((exp * 1000 - now) / 2));
    t.ok('残りが短くても最短 1 分', refreshDelay(jws({ exp: Math.floor(now / 1000) + 30 }), now) === 60_000);
    t.ok('期限を過ぎていても最短 1 分', refreshDelay(jws({ exp: Math.floor(now / 1000) - 30 }), now) === 60_000);
    t.ok('証が無い・壊れている・期限が無いときは取り直さない',
      [undefined, null, '', 42, 'x.y.z', 'abc', jws({ uid: 'u' }), jws({ exp: 'soon' })].every(v => refreshDelay(v, now) === null));
  }

  // ── つないだままの取り直し ──
  {
    const c = clock();
    const exp0 = Math.floor(c.now / 1000) + 12 * 3600;
    const sent = [];
    let answer = 204;
    const channel = {
      closed: false,
      openHttp(head) {
        sent.push(head);
        const handlers = {};
        const s = { on: (ev, fn) => { handlers[ev] = fn; return s; },
          end: async () => { await tick(); handlers.response?.({ status: answer }); handlers.end?.(); } };
        return s;
      },
    };
    let tickets = [];
    let requested = 0;
    const requestTickets = async () => { requested++; return tickets.shift(); };
    const stop = keepActorProofFresh({ channel, token: jws({ exp: exp0 }), requestTickets, now: () => c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
    t.ok('最初の取り直しは期限の半分', c.timers.length === 1 && c.timers[0].ms === 6 * 3600_000, c.timers.map(x => x.ms));

    const exp1 = Math.floor((c.now + 6 * 3600_000) / 1000) + 12 * 3600;
    const fresh1 = jws({ exp: exp1 });
    tickets = [{ actorProof: fresh1 }];
    await c.fire();
    t.ok('時刻が来たら券を取り直し、新しい証を同じ接続で渡す',
      requested === 1 && sent.length === 1 && sent[0].method === 'POST' && sent[0].path === ACTOR_PROOF_PATH && sent[0].actorProof === fresh1);
    t.ok('渡せたら新しい証の期限の半分で次を決める', c.timers.length === 1 && c.timers[0].ms === Math.floor((exp1 * 1000 - c.now) / 2), c.timers[0]?.ms);

    answer = 403;
    tickets = [{ actorProof: jws({ exp: exp1 + 3600 }) }];
    await c.fire();
    t.ok('ホストが断ったら 5 分後に取り直す', c.timers.length === 1 && c.timers[0].ms === 5 * 60_000, c.timers[0]?.ms);

    answer = 204;
    tickets = [{}];
    const before = sent.length;
    await c.fire();
    t.ok('券に証が無ければ渡さず 5 分後', sent.length === before && c.timers[0]?.ms === 5 * 60_000);

    const failing = async () => { throw new Error('offline'); };
    const c2 = clock();
    keepActorProofFresh({ channel, token: jws({ exp: Math.floor(c2.now / 1000) + 3600 }), requestTickets: failing, now: () => c2.now, setTimer: c2.setTimer, clearTimer: c2.clearTimer });
    await c2.fire();
    t.ok('券が取れなくても 5 分後に取り直す', c2.timers.length === 1 && c2.timers[0].ms === 5 * 60_000);

    const pending = c.timers[0];
    stop();
    t.ok('止めるとタイマーを消す', c.cleared.includes(pending));
    await pending.fn();
    t.ok('止めた後に古いタイマーが走っても何もしない', c.timers.length === 1 && c.timers[0] === pending && requested === 3);

    const c3 = clock();
    const none = keepActorProofFresh({ channel, token: undefined, requestTickets, now: () => c3.now, setTimer: c3.setTimer, clearTimer: c3.clearTimer });
    t.ok('証の無い受け入れ（持ち主・古い Plus）では何もしない', c3.timers.length === 0 && typeof none === 'function');

    const c4 = clock();
    const closing = { ...channel, closed: false };
    keepActorProofFresh({ channel: closing, token: jws({ exp: Math.floor(c4.now / 1000) + 3600 }), requestTickets, now: () => c4.now, setTimer: c4.setTimer, clearTimer: c4.clearTimer });
    closing.closed = true;
    const r0 = requested;
    await c4.fire();
    t.ok('接続が閉じたら取り直さない', requested === r0 && c4.timers.length === 0);
  }

  // ── 今の接続のままホストへ渡す口（本物のチャンネル） ──
  {
    async function attempt(token, refresh) {
      const p = pair();
      const seen = [];
      p.hc.on('stream', s => { if (s.kind === 'http') { seen.push(s.request); void serveActorProof(s, { owner: false }, refresh); } });
      const ok = await sendActorProof(p.dc, token);
      p.close();
      return { ok, seen };
    }
    const calls = [];
    const good = await attempt('tok.en.sig', (scope, token) => { calls.push({ scope, token }); return true; });
    t.ok('通れば 204 で受けたと分かる', good.ok === true);
    t.ok('頭の actorProof がホストの要求に届く', good.seen[0]?.actorProof === 'tok.en.sig' && good.seen[0]?.path === ACTOR_PROOF_PATH && good.seen[0]?.method === 'POST');
    t.ok('受け口は接続の範囲と証を確かめに渡す', calls.length === 1 && calls[0].scope.owner === false && calls[0].token === 'tok.en.sig');
    t.ok('確かめが通らなければ 403', (await attempt('tok.en.sig', () => false)).ok === false);
    t.ok('確かめが例外でも 403', (await attempt('tok.en.sig', () => { throw new Error('x'); })).ok === false);
    t.ok('真に似た値（1・"true"）は通さない', (await attempt('tok.en.sig', () => 1)).ok === false && (await attempt('tok.en.sig', () => 'true')).ok === false);
    let asked = 0;
    t.ok('証が空なら確かめずに 403', (await attempt('', () => { asked++; return true; })).ok === false && asked === 0);
    t.ok('長すぎる証は確かめずに 403', (await attempt('a'.repeat(8193), () => { asked++; return true; })).ok === false && asked === 0);
    const closed = { openHttp() { throw new Error('closed'); } };
    t.ok('流れが開けなければ失敗', await sendActorProof(closed, 'x') === false);
  }

  // ── 券の払い先・送信予定が札を運ぶ ──
  {
    t.ok('使った人と一緒なら札を運ぶ', turnBilling({ workspaceId: 'w', actorUid: 'm', actorProofRef: REF }).actorProofRef === REF);
    t.ok('使った人が無ければ札も運ばない', !('actorProofRef' in turnBilling({ workspaceId: 'w', actorProofRef: REF })));
    t.ok('札の形でない値（証そのもの・空）は運ばない',
      ['eyJ.x.y', '', 42, 'ap_short'].every(v => !('actorProofRef' in turnBilling({ workspaceId: 'w', actorUid: 'm', actorProofRef: v }))));
    const now = 1_700_000_000_000;
    const base = { sessionId: 's', messageId: 'msg-00000001', prompt: 'hi', at: now + 60_000 };
    const row = buildSendRow({ ...base, actorUid: 'm', actorWorkspace: 'W', actorProofRef: REF }, now);
    t.ok('送信予定は予約した時点の札を持つ', row.args.actorProofRef === REF && row.args.actorUid === 'm' && row.args.actorWorkspace === 'w');
    t.ok('使った人の無い送信予定は札を持たない', !('actorProofRef' in buildSendRow({ ...base, actorProofRef: REF }, now).args));
    t.ok('送信予定も札の形でない値は持たない', !('actorProofRef' in buildSendRow({ ...base, actorUid: 'm', actorWorkspace: 'w', actorProofRef: 'eyJ.x.y' }, now).args));
  }

  // ── 止まった訳の文言 ──
  for (const lang of ['ja', 'en']) {
    const turn = JSON.parse(read(`web/locales/${lang}/server.json`)).turn ?? {};
    t.ok(`${lang}: 名前つきの文言に {{name}}`, typeof turn.actorProofStopped === 'string' && turn.actorProofStopped.includes('{{name}}'));
    t.ok(`${lang}: 名前の分からないときの文言`, typeof turn.actorProofStoppedUnnamed === 'string' && turn.actorProofStoppedUnnamed.length > 0 && !turn.actorProofStoppedUnnamed.includes('{{'));
  }

  // ── つなぎ込み（前の作りに戻すと落ちる） ──
  {
    const server = read('core/server.mjs');
    t.ok('証が切れて止まったターンは訳の文言に差し替える', /ACTOR_PROOF_STOP_CODES\.has\(event\.code\)\)\s*event = \{ \.\.\.event, error: actorProofStopText\(turn\.actorName\) \}/.test(server));
    t.ok('止まった訳には中身・ID を載せない（名前だけ）', /function actorProofStopText\(name\)/.test(server));
    t.ok('端末から来た札は捨てる（サーバーだけが結び付ける）', /actorProofRef: _ar, \.\.\.turnArgs/.test(server));
    t.ok('接続口に取り直しの受け口を渡す', /actorProof: \(scope, token\) => plusLink\.refreshActorProof\(scope, token\)/.test(server));
    t.ok('ターンの始めに証が引けないときだけ名前を先に読む', /turn\.actor && backend\.id === PLUS_BACKEND_ID && !actorProofs\.resolve\(turn\.actor\.proofRef/.test(server));
    t.ok('pleiad-agent は止まった訳の印を返す', /code: stopCode/.test(read('core/backends/pleiad-agent.mjs')));
    const connector = read('core/remote/connector.mjs');
    t.ok('接続口は取り直しの道を転送せず受ける', /pathname === ACTOR_PROOF_PATH\)/.test(connector) && /serveActorProof\(s, scope, actorProof\)/.test(connector));
    t.ok('接続口はメンバー以外・POST 以外を断る', /scope\?\.owner !== false \|\| !actorProof \|\| s\.kind !== 'http' \|\| s\.request\.method !== 'POST'/.test(connector));
    t.ok('ブラウザーはつないだ後に取り直しを始める', /keepActorProofFresh\(\{ channel: ready, token: tickets\.actorProof, requestTickets: \(\) => requestTickets\(true\) \}\)/.test(read('web/remote/browser-worker.mjs')));
    t.ok('取り直しの失敗で今の接続を落とさない', /!retry && !refresh && connection\.remote === remote/.test(read('web/plus-host-transport.mjs')));
    const ops = read('core/ops/channels.mjs');
    t.ok('チャンネルの投稿・反応は人の札を運ぶ', (ops.match(/author\.kind === 'human' && typeof ctx\.actorProofRef === 'string'/g) ?? []).length >= 2);
  }
}
