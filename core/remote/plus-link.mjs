// Pleiad Plus の公式の中継への「つながり（link）」の provider と、つなぎに来た端末の受け入れ。
// connector.mjs の setPlusProvider() に渡す形（docs/specs/remote-relay.md）。自分の中継（own）の振る舞いは変えない。
//
// provider が決めること:
//   ready()    「ほかの端末からの操作を許可する」・ログイン中・account.status === 'plus'・plus.connect・
//              この PC の登録が registered、の全部がそろったときだけ true。
//              そろっていても 4401 'account' で止まっている間は { error: account }（中継へ張りに行かない）
//   url(path)  /v1/auth/config の urls.relay を行き先にする
//   headers()  { 'x-pleiad-host': hostId, 'x-pleiad-ticket': <中継の券 role:host> }。券は制御の接続を張るたびに api から取り
//              （core/plus/tickets.mjs）、accept（headers({ accept: true })）は今の制御の接続と同じ券を使う。
//              覚えるのは制御の接続が開いた試みの券だけ（onOpen）。取ったが使わなかった券は accept に使わない。
//              券の口が無い前の版の api なら { 'x-pleiad-account': <ID トークン> }（張るたびに取る）。
//              券が取れないとき（断られた種類ごとに、中継の切断の理由と同じに決める）:
//                403 host_removed・404（この PC が台帳に無い）→ error 'host'（中継の 4401 'host'。onHostLost で登録を確かめ直す）
//                426 → error 'update'（4401 'update required'）
//                403 account_disabled・not_plus → error 'account'（4401 'account'。下の止まりと同じく張り直さない）
//                503（Plus が止まっている）→ 'unavailable' を出して今の backoff で待つ（4401 'plus unavailable'）
//                ほか → 今の backoff で張り直す
//   owns(d)    via:'plus' で、plusUid が今のアカウントの uid の端末か、共有ホストのメンバーの端末（shared:true・hostUid が今のアカウント）だけ。
//              共有ホストの受け入れ（メンバーの券・自動の許可・台数の別枠）は core/remote/shared-host.mjs
//   allowPairing  false（公式の中継はペアリングを受けない。ホストも受けない）
//   onClose()  4401 'account' → 止まる（error 'account'。張り直さない）。4429 'account limit' → 'limit'。
//              4401 'plus unavailable'（Plus が止まっている）→ 'unavailable' を出して今の backoff で待つ。
//              4401 'host' → この PC の登録が外れた（error 'host'）。onHostLost で登録を確かめ直す（登録し直すと張り直す）。
//              4401 'update required' → error 'update'（券の無い接続を中継が受けない）。
//              ほかの 4401（券の 'ticket' を含む）→ 券か ID トークンを取り直して 1 回だけ張り直す（また 4401 なら 'auth'）。
//              1013 → 今の backoff で張り直す。ほか → 今と同じ
//
// 4401 'account'（と券の 403 account_disabled・not_plus）の止まりを解く（update() で。解いたあとは refreshPlus が張り直す）:
//   張る条件がいったん崩れた（account が plus でなくなった・plus.connect か enabled を切った・ログアウト・登録）、
//   ほかのアカウントになった、または止まったあとに GET /v1/account を読めて plus のまま（accountReadAt が進んだ）。
//   止まっている間に session の知らせや設定の書き換えで見直しが来ても、これらが無ければ張りに行かない
//
// 受け入れ（onIncomingAdmit）: 中継が deviceId の無い端末を incoming {admit:true} で知らせたとき。
//   Noise IK の応答側でハンドシェイクし、メッセージ 1 の plus を verifyAdmission で確かめる（今のアカウントのものでなければ
//   窓を出さずに断る）。既定の確かめは受け入れの券 plus.ticket（aud:"pleiad-host"）: 署名（<api>/.well-known/pleiad-keys）・
//   期限・hostId が自分・devicePub が Noise の相手の静的鍵・uid が今のアカウント・jti が初めて。どれかが違えば 'account'、
//   公開鍵が取れなければ 'unavailable'。券を出す api（admission が数）なのに ID トークン（plus.idToken）だけなら 'update_required'。
//   前の版の api の間だけ ID トークンを確かめる。同じアカウントであることは承認の代わりにしない。端末はメッセージ 2 のあと 1 通だけ送る:
//     { type: 'admit' }  裏でのつなぎ直し。PC の画面か許可済みの端末で許可した鍵なら中継用トークンを出し直す。
//                        許可していない鍵は { denied, reason: 'approval' }（窓は出さない）
//     { type: 'pair' }   人が選んだつなぎ。許可済みの鍵なら同じく通す。無ければ { waiting } を返して、
//                        PC の画面の承認の窓（QR と同じ窓・同じ確認コード）へ回す。許可で approved、拒否で denied 'rejected'
//   取り消した鍵は 'revoked'、拒否してから 1 時間は 'rejected'。同じアカウントからの申し込みを 1 時間に 3 回断ると、
//   PC の画面で「再開する」を押すか 1 時間たつまで、許可していない鍵の pair も窓を出さずに 'rejected'（鍵を作り直しても数える）。
//   台数（limits.devicesPerHost）と 1 時間 20 件の上限の中だけ。
//   共有ホストのメンバーのブラウザーは、hello の plus.actorProof に「使った人の証」（aud pleiad-actor）も載せる。
//   uid・ワークスペース・hostId が受け入れの券と合えば onActorProof へ渡す（モデルの券で使った人として数えるため。受け入れの可否は変えない）。
//   onActorProof が返した札（ref）は、その接続の scope の actorProof.ref（列挙されない欄）に今の証として持つ。つないだまま取り直した証は
//   refreshActorProof で同じ確かめをして札を差し替える（core/remote/actor-proof-link.mjs）。送った時点の札がターンに結び付く（shared-host.mjs の actorOf）。
//   ID トークンと券はログにも状態にも残さない。
import WebSocket from 'ws';
import { Handshake, prologueFor, confirmationCode } from './noise.mjs';
import { relayWsUrl, cleanLabel } from './pairing.mjs';
import { createJtiStore, TicketError } from '../plus/tickets.mjs';
import { browserTicketExtras } from './browser-workspace.mjs';
import { BROWSER_HALT_REASON } from './browser-halt.mjs';
import { SHARED_DEVICES_PER_HOST, SHARED_HOST_CAPABILITIES_ON, sharedBrowserTicket, cloudSharedTicket, plusDeviceBelongsTo } from './shared-host.mjs';
import { t } from '../i18n.mjs';

const HOST_CLOSE = { BAD_REQUEST: 4400, UNAUTHORIZED: 4401 };

function parseJson(buf) {
  try { const v = JSON.parse(Buffer.from(buf).toString('utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  catch { return {}; }
}

function closeWs(ws, code, reason = '') {
  if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) return;
  try { ws.close(code, reason); } catch { ws.terminate(); return; }
  setTimeout(() => { if (ws.readyState !== WebSocket.CLOSED) ws.terminate(); }, 2000).unref();
}

/** 確かめに落ちた理由（端末へ返す denied の reason）。 */
export class AdmissionError extends Error {
  constructor(reason, message = reason) { super(message); this.reason = reason; }
}

/**
 * @param {object} o
 * @param {object} o.session    createPlusSession（snapshot()・getIdToken()）
 * @param {object} o.verifier   createIdTokenVerifier（verify(idToken) → { uid }。前の版の api の間だけ使う）
 * @param {object} [o.issuer]   createTicketIssuer（issue({ purpose, keyPair, hostId }) → { relay } | null）。無ければ ID トークンで張る
 * @param {object} [o.ticketVerifier]  createTicketVerifier（受け入れの券の確かめ）
 * @param {object} o.remote     createRemoteHost（store・revoke・status。張り直しの制御は refreshPlus で外から行う）
 * @param {(o: { hello, remoteStatic: Buffer, hostId: string, uid: string|null }) => Promise<{ uid: string }>} [o.verifyAdmission]
 *        メッセージ 1 の plus を確かめる。通らなければ AdmissionError（reason は端末へ返す）を投げる。
 *        既定は ID トークンを verifier で確かめ、uid が今のアカウントと同じこと。受け入れの券の確かめはここに差し込む
 * @param {(device) => void} [o.onAdmitted]  端末を登録したあと（台帳への PATCH deviceCount のきっかけ）
 * @param {(line: string) => void} [o.log]
 * @param {Function} [o.now]
 * @param {number} [o.admitLimit]      1 時間の申し込みの上限（既定 20）
 * @param {number} [o.admitWindowMs]   上限を数える窓（既定 1 時間）
 * @param {boolean | (() => boolean)} [o.sharedHost]  共有ホストの受け入れと宣言（既定は false＝メンバーを入れない）。
 *        サーバーは同意（設定 › 共有。core/remote/shared-host-policy.mjs）かクラウドかを返す関数を渡す。関数なら毎回読む
 * @param {Record<string, boolean> | (() => Record<string, boolean>)} [o.capabilities]  host の券に載せる共有ホストの宣言（既定は sharedHost に連動）
 * @param {(tenantId: string) => boolean | Promise<boolean>} [o.checkSharedWorkspace]  外されたワークスペースのメンバーの券を断る検査（任意）
 * @param {{ tenantId: string, generation: number } | null} [o.cloud]  組織のクラウドのホストの自分の身元（PLEIAD_CLOUD_TENANT_ID・PLEIAD_CLOUD_GENERATION）。
 *        渡すとスマホの券を組織と世代で確かめ、sharedHost が効いているときはメンバーの券をクラウドの共有の券（cloudSharedTicket）だけにする
 * @param {(o: { uid: string, tenantId: string, token: string, exp: number }) => string|null} [o.onActorProof]
 *        メンバーのブラウザーの「使った人の証」を確かめた後に渡す（core/plus/actor-proofs.mjs に覚え、札を返す）
 */
export function createPlusLink({ session, verifier, issuer = null, ticketVerifier = null, remote, verifyAdmission = null, browserOrigin = 'https://app.pleiad.dev', onAdmitted = () => {}, onHostLost = () => {}, log = () => {},
  now = Date.now, admitLimit = 20, admitWindowMs = 60 * 60_000, sharedHost = false, capabilities = null, checkSharedWorkspace = null, cloud = null,
  onActorProof = null } = {}) {
  const sharedOn = () => Boolean(typeof sharedHost === 'function' ? sharedHost() : sharedHost);
  const capabilitiesNow = () => (typeof capabilities === 'function' ? capabilities()
    : capabilities ?? (sharedOn() ? SHARED_HOST_CAPABILITIES_ON : Object.freeze({})));
  const origin = URL.canParse(browserOrigin) ? new URL(browserOrigin) : null;
  const allowedBrowserOrigin = origin?.origin === browserOrigin && (
    origin.protocol === 'https:' || (origin.protocol === 'http:' &&
      (['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname) || origin.hostname.endsWith('.localhost')))
  ) ? browserOrigin : null;
  // 張る条件と判定の材料。update() で外（server の同期の手）から写す
  const st = {
    enabled: false, signedIn: false, uid: null, accountStatus: null, accountReadAt: 0,
    connect: false, hostState: null, limits: null, relayUrl: null, admission: null,
  };
  let held = null;             // 4401 'account' で止まっている間 { uid, readAt }（止まったときの uid と accountReadAt）
  let forceToken = false;      // ほかの 4401 のあと、次に張るときは ID トークンを取り直す
  let controlAuth = null;      // 今の制御の接続のヘッダー { hostId, headers }（accept が同じものを使う。開いた試みのものだけを onOpen で覚える）
  const jtis = createJtiStore({ now });
  let authRetried = false;     // その取り直しをもう使ったか
  const requestTimes = [];     // 直近の承認の窓への申し込みの時刻（上限を数える）
  let admitChain = Promise.resolve();   // 窓なしの許可（台数の確認から端末の記録まで）を 1 件ずつ通す列

  /** 窓なしの許可は、台数を数えてから端末を記録するまでを 1 件ずつにする。同時に来た 2 台が、どちらも空きありと見て上限を超えないように。 */
  function admitSerially(fn) {
    const run = admitChain.then(fn, fn);
    admitChain = run.catch(() => {});
    return run;
  }

  const wanted = () => Boolean(
    st.enabled && st.signedIn && st.accountStatus === 'plus' && st.connect && st.hostState === 'registered'
  );
  const accountError = () => ({ code: 'account', message: t('remote.plus.closed.account') });
  const hostError = () => ({ code: 'host', message: t('remote.plus.closed.host') });
  const updateError = () => ({ code: 'update', message: t('remote.plus.closed.update') });
  const unavailableError = () => ({ code: 'unavailable', message: t('remote.plus.closed.unavailable') });
  /** アカウントで断られた。止まったときの uid と accountReadAt を覚え、update() で解けるまで張りに行かない */
  const hold = () => { held = { uid: st.uid, readAt: st.accountReadAt ?? 0 }; return { error: accountError() }; };
  const hostLost = () => { try { onHostLost(); } catch {} return { error: hostError() }; };

  /**
   * 券が取れなかったときの扱い（中継の切断の理由と同じに決める）。
   * { error } は張り直さずに error で止まる、{ retry } はその誤りを出して今の backoff で待つ、null は今の backoff で張り直す
   */
  function issueRefusal(e) {
    if ((e?.status === 403 && e.code === 'host_removed') || (e?.status === 404 && !e.unsupported)) return hostLost();
    if (e?.status === 426) return { error: updateError() };
    if (e?.status === 403 && (e.code === 'account_disabled' || e.code === 'not_plus')) return hold();
    if (e?.status === 503) return { retry: unavailableError() };
    return null;
  }
  const ready = () => {
    if (!wanted()) return false;
    return held ? { error: accountError() } : true;
  };

  /**
   * メンバーのブラウザーが hello で渡した「使った人の証」（plus.actorProof。aud pleiad-actor）を確かめて覚える（onActorProof）。
   * 証はモデルの券でその人を使った人として数えるためだけのもの。無い・合わない証は覚えないだけで、受け入れは断らない
   * （証を出さない前の版の Plus でも今までどおりつながる。そのターンのモデルの券は Plus が actor_proof_required で断る）。
   */
  async function keepActorProof(token, { uid, tenantId, hostId }) {
    if (!onActorProof || token === undefined) return null;
    let a = null;
    if (typeof token === 'string' && token) {
      try { a = await ticketVerifier.verify(token, { aud: 'pleiad-actor' }); } catch { a = null; }
    }
    if (!a || a.uid !== uid || typeof a.tenantId !== 'string' || typeof tenantId !== 'string' || a.tenantId.toLowerCase() !== tenantId.toLowerCase() ||
      a.hostId !== hostId || !Number.isFinite(a.exp) || a.exp <= Math.floor(now() / 1000)) {
      log('plus admit: actor proof ignored');
      return null;
    }
    let ref = null;
    try { ref = onActorProof({ uid, tenantId, token, exp: a.exp }); } catch { ref = null; }
    return typeof ref === 'string' && ref ? ref : null;
  }

  /**
   * つないだままのメンバーのブラウザーが取り直した証（core/remote/actor-proof-link.mjs が受ける）。hello の証と同じ確かめを、
   * その接続の scope（uid・ワークスペース・hostId）に照らして行い、通れば接続の今の証の札を差し替える。通らなければ前の札のまま false
   */
  async function refreshActorProof(scope, token) {
    const holder = scope?.actorProof;
    if (scope?.owner !== false || !holder || typeof token !== 'string' || !token) return false;
    const ref = await keepActorProof(token, { uid: scope.uid, tenantId: scope.tenantId, hostId: scope.hostId });
    if (!ref) return false;
    holder.ref = ref;
    return true;
  }

  /** 既定の確かめ: 受け入れの券（前の版の api の間は ID トークン）の uid が今のアカウントと同じこと。 */
  async function verifyHello({ hello, remoteStatic, hostId }) {
    const ticket = hello.plus?.ticket;
    if (typeof ticket === 'string' && ticket) {
      if (!ticketVerifier) throw new AdmissionError('account');
      let p;
      try { p = await ticketVerifier.verify(ticket, { aud: 'pleiad-host' }); }
      catch (e) { throw new AdmissionError(e instanceof TicketError && e.reason === 'unavailable' ? 'unavailable' : 'account'); }
      // 別の uid の券は、共有ホストが効いている（同意した PC・クラウド）ときに限り、メンバーの券（組織ワークスペースのブラウザーの券）だけ通す。
      // PC は PC の券、組織のクラウドのホスト（cloud あり）はその組織・今の世代のクラウドの共有の券だけ（shared-host.mjs）。
      // 同意の無い PC はホスト側でも非オーナーを account で断る（Plus の canUsePc と二重の守り）。ほかの別の uid は今までどおり断る
      const owner = Boolean(st.uid) && p.uid === st.uid;
      const member = sharedOn() && !owner && Boolean(st.uid) && (cloud ? cloudSharedTicket(p, cloud) : sharedBrowserTicket(p));
      // クラウドの共有の印（cloudShared）はメンバーの券だけのもの。オーナーの券・PC に来たものは断る
      if (p.hostId !== hostId || p.devicePub !== Buffer.from(remoteStatic).toString('base64url') || !(owner || member) ||
        (p.cloudShared !== undefined && !member)) {
        throw new AdmissionError('account');
      }
      const browser = p.deviceKind === 'browser';
      // 'phone' はスマホからクラウドのホストへつなぐ券。この確かめを知らない古いホストは未知の deviceKind として断るので、
      // 券を出す側が確認を足したつもりでも、古いホストでは確認なしに端末が結ばれない
      const phone = p.deviceKind === 'phone';
      const uuidOk = v => typeof v === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
      const genOk = v => Number.isInteger(v) && v >= 0;
      const phoneBadCloud = phone && (
        !Number.isInteger(p.iat) || !Number.isInteger(p.exp) || p.exp <= p.iat || p.exp - p.iat > 60 || p.exp <= Math.floor(now() / 1000) ||
        (p.tenantId !== undefined && !uuidOk(p.tenantId)) ||
        (p.cloudGeneration !== undefined && !genOk(p.cloudGeneration)) ||
        (cloud ? (
          !uuidOk(cloud.tenantId) || !uuidOk(p.tenantId) || p.tenantId.toLowerCase() !== cloud.tenantId.toLowerCase() ||
          !genOk(cloud.generation) || p.cloudGeneration !== cloud.generation
        ) : p.cloudGeneration !== undefined)
      );
      if ((p.deviceKind !== undefined && !browser && !phone) || browser !== (cleanLabel(hello.platform, 32) === 'browser') || phoneBadCloud || (browser &&
        (hello.platform !== 'browser' || !allowedBrowserOrigin || p.origin !== allowedBrowserOrigin || hello.plus.origin !== p.origin ||
          !Number.isInteger(p.iat) || !Number.isInteger(p.exp) || p.exp <= p.iat || p.exp - p.iat > 60 ||
          typeof p.tenantId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(p.tenantId) ||
          !['personal', 'organization'].includes(p.workspaceKind) ||
          !browserTicketExtras(p) ||
          p.exp <= Math.floor(now() / 1000)))) {
        throw new AdmissionError('account');
      }
      if (member && checkSharedWorkspace && !(await checkSharedWorkspace(p.tenantId))) {
        throw new AdmissionError('account');
      }
      let fresh;
      try { fresh = jtis.consume(p.jti, p.exp); } catch { throw new AdmissionError('unavailable'); }
      if (!fresh) throw new AdmissionError('account');
      const proofRef = member && browser ? await keepActorProof(hello.plus.actorProof, { uid: p.uid, tenantId: p.tenantId, hostId }) : null;
      const scope = browser ? {
        deviceKind: 'browser', origin: p.origin, hostId, uid: p.uid, devicePub: p.devicePub,
        tenantId: p.tenantId, workspaceKind: p.workspaceKind,
        // The host widens the access only after checking its own cloud identity (browserAccess in browser-workspace.mjs).
        ...browserTicketExtras(p),
        // メンバー（ホストのアカウントと別の uid）の接続は、常に会話の範囲（browserAccess が owner:false を見る）
        ...(member ? { owner: false } : {}),
      } : null;
      // メンバーの接続の今の証の札（列挙しない。scope を写す所・記録へは出ない）。凍らせた scope の中で、札だけ取り直しで差し替える
      if (scope && member) Object.defineProperty(scope, 'actorProof', { value: { ref: proofRef }, enumerable: false });
      return { uid: p.uid, scope: scope ? Object.freeze(scope) : null, phone, cloudConfirmed: p.cloudConfirmed === true, ...(member ? { hostUid: st.uid } : {}) };
    }
    if (cleanLabel(hello.platform, 32) === 'browser') throw new AdmissionError('account');
    if (st.admission != null) throw new AdmissionError('update_required');
    let v;
    try { v = await verifier.verify(hello.plus?.idToken); } catch { throw new AdmissionError('account'); }
    if (!v?.uid || v.uid !== st.uid) throw new AdmissionError('account');
    return { uid: v.uid };
  }

  /** 承認の窓へ回してよいか。台数（同じ鍵は数えない）と 1 時間の申し込みの数。 */
  async function checkRequest({ publicKey, shared = false }) {
    const key = publicKey.toString('base64url');
    const devices = await remote.store.devices();
    // 共有ホストのメンバーの端末は、オーナー自身の台数（devicesPerHost）には数えず、別の上限で数える
    const rest = devices.filter(d => d.via === 'plus' && d.publicKey !== key && (d.shared === true) === shared);
    const limit = shared ? SHARED_DEVICES_PER_HOST : st.limits?.devicesPerHost;
    if (limit == null) return 'unavailable';        // limits を一度も読めていない
    if (rest.length >= limit) return 'devices';
    const since = now() - admitWindowMs;
    while (requestTimes.length && requestTimes[0] <= since) requestTimes.shift();
    if (requestTimes.length >= admitLimit) return 'rate';
    return null;
  }

  async function onIncomingAdmit(ctx) {
    const { ws, timer } = ctx;
    // 1. Plus のつながりが今オフ → 平文のまま 4401 'plus off'（ハンドシェイクに応じない）
    if (ready() !== true) {
      const close = () => { clearTimeout(timer); closeWs(ws, HOST_CLOSE.UNAUTHORIZED, 'plus off'); };
      if (ws.readyState === WebSocket.OPEN) close(); else ws.once('open', close);
      return;
    }
    ws.once('message', (data, isBinary) => {
      onHello(ctx, data, isBinary).catch(e => { log(`plus admit: ${e.message}`); closeWs(ws, HOST_CLOSE.UNAUTHORIZED, 'admit'); });
    });
  }

  async function onHello(ctx, data, isBinary) {
    const { ws, timer, identity, hostName } = ctx;
    if (!isBinary) return closeWs(ws, HOST_CLOSE.BAD_REQUEST, 'binary expected');
    let hs, hello;
    try {
      hs = new Handshake({ pattern: 'IK', initiator: false, prologue: prologueFor(identity.hostId), staticKey: identity });
      hello = parseJson(hs.readMessage(Buffer.from(data)));
    } catch { return closeWs(ws, HOST_CLOSE.UNAUTHORIZED, 'handshake'); }
    ws.send(hs.writeMessage());
    const code = confirmationCode(hs.handshakeHash);
    const transport = hs.split();
    const publicKey = Buffer.from(hs.remoteStatic);
    const send = obj => { if (ws.readyState === WebSocket.OPEN) ws.send(transport.encrypt(Buffer.from(JSON.stringify(obj), 'utf8'))); };
    const refuse = reason => { clearTimeout(timer); send({ type: 'denied', reason }); closeWs(ws, 1000); };
    // 端末はメッセージ 2 のあとすぐ { type: 'admit' | 'pair' } を送る。確かめの await の間に届いても取りこぼさないよう先に受けておく
    let nextResolve;
    const next = new Promise(res => { nextResolve = res; });
    const receiveNext = (data2, binary) => {
      ws.off('close', endNext);
      nextResolve(binary ? data2 : null);
    };
    const endNext = () => {
      ws.off('message', receiveNext);
      nextResolve(null);
    };
    ws.once('message', receiveNext);
    ws.once('close', endNext);

    // 2. メッセージ 1 の plus を確かめる（別のアカウントのものは窓を出さずに断る）
    let uid, scope, phone, cloudConfirmed, hostUid;
    try {
      const verify = cleanLabel(hello.platform, 32) === 'browser' ? verifyHello : (verifyAdmission ?? verifyHello);
      ({ uid, scope, phone, cloudConfirmed, hostUid } = await verify({ hello, remoteStatic: publicKey, hostId: identity.hostId, uid: st.uid }));
    } catch (e) {
      if (!(e instanceof AdmissionError)) log(`plus admit: ${e.message}`);
      return refuse(e instanceof AdmissionError ? e.reason : 'account');
    }
    // 3. 取り消した鍵・拒否してから 1 時間たっていない鍵
    if (ctx.isRevoked(publicKey)) return refuse('revoked');
    if (ctx.deniedRecently(publicKey)) return refuse('rejected');

    const label = {
      name: cleanLabel(hello.name) || t('remote.unnamedDevice'),
      platform: cleanLabel(hello.platform, 32) || 'unknown',
      app: cleanLabel(hello.app, 32) || null,
    };
    let msg;
    try { msg = parseJson(transport.decrypt(Buffer.from(await next))); } catch { msg = null; }
    if (msg?.type !== 'admit' && msg?.type !== 'pair') { clearTimeout(timer); return closeWs(ws, HOST_CLOSE.UNAUTHORIZED, 'admit'); }
    if (scope) {
      const { browserHalt } = ctx;
      if (await browserHalt.check()) return refuse(BROWSER_HALT_REASON);
      // メンバー（owner:false）は、確かめたときのホストのアカウントが今も同じであること。オーナーは uid が今のアカウントであること
      const member = scope.owner === false;
      const sameAccount = () => (member ? Boolean(hostUid) && hostUid === st.uid : uid === st.uid);
      if (ws.readyState !== WebSocket.OPEN || !sameAccount()) return refuse('account');
      const known = ctx.browserDevice(publicKey, uid);
      const start = device => ctx.startBrowser(device, transport, scope);
      if (known && (known.shared === true) === member) {
        clearTimeout(timer);
        send({ type: 'approved', deviceId: known.id, hostName });
        return start(known);
      }
      // 共有ホストのメンバーの券: Plus が会員と共有を確かめてあるので、承認の窓を出さずに台数と 1 時間の数の上限の中で許可する。
      // 記録は shared:true・hostUid で残し、オーナーが一覧で見て取り消せる。オーナーの自動承認の設定（autoApprove）とは別
      if (member) {
        const admitted = await admitSerially(async () => {
          const limited = await checkRequest({ publicKey, shared: true });
          if (limited) return { refused: limited };
          if (ws.readyState !== WebSocket.OPEN || !sameAccount() || ctx.isRevoked(publicKey)) return { refused: 'account' };
          requestTimes.push(now());
          return ctx.admitBrowser({ ...label, publicKey, plusUid: uid, shared: true, hostUid });
        });
        if (admitted.refused) return refuse(admitted.refused);
        const { device } = admitted;
        if (browserHalt.halted()) return refuse(BROWSER_HALT_REASON);
        clearTimeout(timer);
        send({ type: 'approved', deviceId: device.id, hostName });
        onAdmitted(device);
        return start(device);
      }
      // クラウドのホストには承認の窓を見る人がいない。券の確かめを通ったブラウザーは、台数と 1 時間の数の上限の中でその場で許可する
      if (ctx.autoApprove?.(uid)) {
        const admitted = await admitSerially(async () => {
          const limited = await checkRequest({ publicKey });
          if (limited) return { refused: limited };
          if (ws.readyState !== WebSocket.OPEN || uid !== st.uid || ctx.isRevoked(publicKey)) return { refused: 'account' };
          requestTimes.push(now());
          return ctx.admitBrowser({ ...label, publicKey, plusUid: uid });
        });
        if (admitted.refused) return refuse(admitted.refused);
        const { device } = admitted;
        if (browserHalt.halted()) return refuse(BROWSER_HALT_REASON);
        clearTimeout(timer);
        send({ type: 'approved', deviceId: device.id, hostName });
        onAdmitted(device);
        return start(device);
      }
      if (msg.type === 'admit') return refuse('approval');
      if (ctx.plusPaused?.(uid)) return refuse('rejected');
      const denied = await checkRequest({ publicKey });
      if (denied) return refuse(denied);
      if (ws.readyState !== WebSocket.OPEN || uid !== st.uid || ctx.isRevoked(publicKey)) return refuse('account');
      if (browserHalt.halted()) return refuse(BROWSER_HALT_REASON);
      requestTimes.push(now());
      clearTimeout(timer);
      send({ type: 'waiting' });
      return ctx.request({ ...label, publicKey, plusUid: uid, code, send, browser: true,
        onApproved(device) { start(device); onAdmitted(device); } });
    }

    // 4. 許可済みの鍵なら、窓を出さずに中継用トークンを出し直す
    const known = await ctx.admitKnown({ ...label, publicKey, plusUid: uid });
    if (known) {
      clearTimeout(timer);
      send({ type: 'approved', deviceId: known.device.id, token: known.token, hostName });
      closeWs(ws, 1000);
      onAdmitted(known.device);
      return;
    }
    // 5a. 自動承認の条件と接続の上限を確かめる。
    if (ctx.autoApprove?.(uid)) {
      // スマホの券は、新しい端末の確認（Plus が直近のログインを確かめて載せる cloudConfirmed）を通った鍵だけ新しく結ぶ。
      // 許可済みの鍵は上の admitKnown で通っているので、ここに来るのは知らない鍵だけ
      if (phone && !cloudConfirmed) return refuse('approval');
      const admitted = await admitSerially(async () => {
        const limited = await checkRequest({ publicKey });
        if (limited) return { refused: limited };
        requestTimes.push(now());
        return ctx.admit({ ...label, publicKey, plusUid: uid, approvedBy: 'host' });
      });
      if (admitted.refused) return refuse(admitted.refused);
      const { device, token } = admitted;
      clearTimeout(timer);
      send({ type: 'approved', deviceId: device.id, token, hostName });
      closeWs(ws, 1000);
      onAdmitted(device);
      return;
    }
    // 5. 許可していない鍵: 裏のつなぎ直しでは窓を出さない。人が選んだつなぎなら PC の画面の承認の窓へ
    if (msg.type === 'admit') return refuse('approval');
    if (ctx.plusPaused?.(uid)) return refuse('rejected');
    const denied = await checkRequest({ publicKey });
    if (denied) return refuse(denied);
    requestTimes.push(now());
    clearTimeout(timer);
    send({ type: 'waiting' });
    ctx.request({ ...label, publicKey, plusUid: uid, code, send, onApproved: onAdmitted });
  }

  const provider = {
    name: 'plus',
    ready,
    url: path => relayWsUrl(st.relayUrl, path),
    async headers({ accept = false } = {}) {
      const identity = await remote.store.peekIdentity();
      if (accept && controlAuth?.hostId === identity.hostId) return { ...controlAuth.headers };
      let out = null;
      if (issuer) {
        // 共有ホストの宣言（capabilities.sharedHost）は host の券に毎回載せる。載せないと Plus は非オーナーを通さない
        try { out = await issuer.issue({ purpose: 'host', keyPair: identity, hostId: identity.hostId, capabilities: capabilitiesNow() }); }
        catch (e) {
          const v = issueRefusal(e);
          const { status, code } = e ?? {};   // ログの理由用（connector.mjs）
          if (v?.error) throw Object.assign(new Error(v.error.message), { linkError: v.error, status, code });
          if (v?.retry) throw Object.assign(new Error(v.retry.message), { linkRetry: v.retry, status, code });
          throw e;
        }
      }
      let headers;
      if (out?.relay) headers = { 'x-pleiad-host': identity.hostId, 'x-pleiad-ticket': out.relay };
      else {
        const token = await session.getIdToken({ force: forceToken });
        forceToken = false;
        headers = { 'x-pleiad-host': identity.hostId, 'x-pleiad-account': token };
      }
      return { ...headers };
    },
    owns: d => Boolean(d && d.via === 'plus' && (d.plusUid === st.uid || plusDeviceBelongsTo(d, st.uid))),
    allowPairing: false,
    onIncomingAdmit: ctx => onIncomingAdmit(ctx),
    // 制御の接続が開いた試みのヘッダー。取ったが使わなかった券（捨てた試みの分）を accept に使わないよう、ここでだけ覚える
    onOpen(headers) { controlAuth = { hostId: headers['x-pleiad-host'], headers: { ...headers } }; },
    onClose(code, reason) {
      controlAuth = null;
      if (code === 4401 && reason === 'update required') return { error: updateError() };
      if (code === 4401 && reason === 'account') {
        const result = hold();
        void session.billingRefresh?.().catch(() => {});
        return result;
      }
      if (code === 4429 && reason === 'account limit') return { error: { code: 'limit', message: t('remote.plus.closed.limit') } };
      if (code === 4401 && reason === 'host') return hostLost();
      if (code === 4401 && reason === 'plus unavailable') return { retry: unavailableError() };
      if (code === 4401) {
        // 券（前の版の api なら ID トークン）を取り直して 1 回だけ張り直す。また 4401 なら 'auth'
        if (!authRetried) { authRetried = true; forceToken = true; return 'retry'; }
        return { error: { code: 'auth', message: t('remote.plus.closed.auth') } };
      }
      if (code !== 1013) authRetried = false;   // 1013 は今の backoff で張り直す。ほかも今と同じ
      return null;
    },
  };

  return {
    provider,
    refreshActorProof,
    /** 張る条件と判定の材料を写す（account・accountReadAt・ログイン・plus.connect・enabled・登録・limits・relay の URL・admission） */
    update(patch) {
      Object.assign(st, patch ?? {});
      if (held && (!wanted() || st.uid !== held.uid || (st.accountReadAt ?? 0) > held.readAt)) held = null;
    },
  };
}
