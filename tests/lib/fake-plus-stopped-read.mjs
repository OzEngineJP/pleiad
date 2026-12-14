// 偽の Plus に「止まっているクラウドのホストの読み取り」の口（stopped-read）を足す。
//   GET /v1/tenants/<tenant>/cloud-host[/shared/<hostId>]/stopped/(lists|chat|channel|people)   （PC 版。手元のサーバーが中継する）
//   GET /session/cloud-host/<tenant>[/shared/<hostId>]/stopped/(lists|chat|channel|people)      （ブラウザー版）
// 答えは作り物の定数ではなく、立てた本物のクラウドのホスト（試験が持つ ws のクライアント）の今のデータから組む。
// 本物の Plus は、止まっている間に R2 のバックアップから同じ形を返す。形の突き合わせは Plus 側の試験（pleiad-plus）が持つ。
// stopped() が false の間（ホストが起きている間）は、本物と同じく読ませず 409 { state: 'running' } を返す。
// 起こすと答えが変わる、ホストが復元中・復元失敗（restoring / restore_failed）の形は state.stoppedRead.override で試験が差し替える。
const KINDS = ['lists', 'chat', 'channel', 'people'];
const kinds = KINDS.join('|');
const PATH = new RegExp(`^(?:/v1/tenants/[^/]+/cloud-host|/session/cloud-host/[^/]+)(?:/shared/[^/]+)?/stopped/(${kinds})$`);

/**
 * @param {{ route: Function, state: object }} plus startFakePlus の結果
 * @param {object} options
 * @param {() => { cmd: Function }|null} options.cloud 読み元のクラウドのホストの ws のクライアント。null なら 404
 * @param {() => boolean} [options.stopped] 止まっている間だけ true（既定は常に true）
 * @param {string} [options.viewerUid] people の viewerUid（見ている人。既定はクラウドの PLEIAD_CLOUD_UID の user-1）
 */
export function installFakePlusStoppedRead(plus, { cloud, stopped = () => true, viewerUid = 'user-1' }) {
  const control = {
    calls: [],       // { kind, query, shared }（shared: 持ち主でない人の共有の経路）
    override: null,  // (kind) => 本文 | undefined: 返すと、その本文を 200 で返す（restoring など）
  };
  plus.state.stoppedRead = control;
  const invoke = (client, op, args = {}) => client.cmd('invoke', { op, args });
  const build = {
    async lists(client) {
      const [channels, sessions, bots] = await Promise.all([
        invoke(client, 'channels.list'), client.cmd('listSessions', {}), invoke(client, 'bots.list'),
      ]);
      return { channels: channels.channels ?? [], sessions: Array.isArray(sessions) ? sessions : sessions?.sessions ?? [], bots: bots.bots ?? [] };
    },
    async chat(client, query) {
      const limit = Number(query.get('limit')) || 50;
      const loaded = await client.cmd('loadSession', { sessionId: query.get('sessionId'), tail: limit });
      return { messages: loaded.messages ?? [], total: loaded.total ?? loaded.messages?.length ?? 0 };
    },
    async channel(client, query) {
      const args = { channelId: query.get('channelId') };
      if (query.get('threadId')) args.threadId = query.get('threadId');
      if (query.get('limit')) args.limit = Number(query.get('limit'));
      if (query.get('before')) args.before = Number(query.get('before'));
      return invoke(client, 'channels.read', args);
    },
    async people(client, query) {
      const people = await invoke(client, 'channels.people', { channelId: query.get('channelId') });
      return { enabled: people.enabled === true, people: people.people ?? [], candidates: people.candidates ?? [], viewerUid };
    },
  };
  plus.route('GET', PATH, async (req, res, url) => {
    const kind = PATH.exec(url.pathname)[1];
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!/^Bearer .+/.test(req.headers.authorization ?? '') && !(req.headers.cookie ?? '').includes(plus.state.session?.cookie ?? '\0')) {
      return send(401, { error: { code: 'unauthenticated', message: 'sign in' } });
    }
    control.calls.push({ kind, query: url.search, shared: url.pathname.includes('/shared/') });
    const replaced = control.override?.(kind);
    if (replaced !== undefined) return send(200, replaced);
    if (!stopped()) return send(409, { state: 'running' });
    const client = cloud();
    if (!client) return send(404, { error: { code: 'not_found', message: 'cloud host' } });
    return send(200, { state: 'ready', ...await build[kind](client, url.searchParams) });
  });
  return control;
}
