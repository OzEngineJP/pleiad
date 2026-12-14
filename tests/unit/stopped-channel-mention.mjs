import { withChannel } from '../lib/channels-page.mjs';
import { createStoppedCloudAccess } from '../../web/stopped-cloud-read.mjs';
// 止まっている組織のクラウドのチャンネルで、入力欄の @ の候補（人と bot）が実行中と同じに出るか。
// 止まっている間は Plus の stopped-read（lists・people）だけを読む。形は pleiad-plus の stopped-read に合わせる:
//   lists のチャンネルの行は members（bot の id）を持ち、bots は組織のメンバーにも返る（plain 付き）。people は実行中の channels.people の形。
// 古い Plus（people を知らない・members の無い行・bots の無い lists）でも画面が落ちず、今までどおりに動く。

export const name = 'stopped-channel-mention';
export const title = '止まったクラウドのチャンネルの @ の候補（人と bot が実行中と同じに出る・古い Plus でも落ちない）';

const HOST = 'org-host';
const ROW = { id: 'c1', kind: 'channel', name: 'テスト', workspaceId: 'w1' };
const BOTS = [
  { id: 'owl', name: 'Owl', icon: 'O', color: '#123456', backend: 'claude', plain: false, createdAt: 1 },
  { id: 'fox', name: 'Fox', icon: 'F', color: '#654321', backend: 'codex', plain: false, createdAt: 2 },
  { id: 'plain', name: 'Plain', backend: 'claude', plain: true, createdAt: 3 },
];
const PEOPLE = [{ uid: 'owner', name: '持ち主', addedBy: null, addedAt: 0 }, { uid: 'me', name: '自分', addedBy: 'owner', addedAt: 5 }];
const CANDIDATES = [{ uid: 'suzuki', name: '鈴木' }];
const fail404 = () => Object.assign(new Error('not found'), { status: 404 });

/** @ の候補の（id と名前）の並びを、入力欄の部品から取る */
async function candidatesOf(services, channel = {}) {
  let rows = null;
  await withChannel(async ({ composers, feed }) => {
    // 人は channels.get の後の非同期で読む。読み終わるまで待つ
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    rows = composers[0].options.candidates().map((c) => `${c.id}:${c.name}`);
    feed.hide();
  }, { channel: { ...ROW, ...channel }, services });
  return rows;
}

export default async function (t) {
  // 実行中のホスト（命令は channels.get・bots.list・channels.people）
  const live = {
    async invoke(op) { return this.invokeOn(HOST, op); },
    async invokeOn(hostId, op, args) {
      if (op === 'channels.get') return { ...ROW, hostId: HOST, members: ['owl', 'fox'] };
      if (op === 'bots.list') return { bots: BOTS };
      if (op === 'channels.people') {
        return { enabled: true, people: PEOPLE, candidates: CANDIDATES, canRemove: true, ownerUid: 'owner', viewerUid: 'me', ...(args ? {} : {}) };
      }
      return {};
    },
  };
  const liveRows = await candidatesOf(live);

  // 止まっているホスト（Plus の stopped-read だけ。形は #271）
  const stopped = (lists, people) => {
    const reads = [];
    const access = createStoppedCloudAccess({ read: async (hostId, kind, params) => {
      reads.push(kind);
      if (kind === 'lists') return { state: 'ready', sessions: [], ...lists };
      if (kind === 'people') return typeof people === 'function' ? people() : people;
      throw fail404();
    } });
    const run = async (op, args) => {
      // 履歴は @ の候補と関係しない（withChannel がスレッドを開くための空の読み）
      if (op === 'channels.read') return { posts: [], summaries: {}, threads: [{ threadId: 'P', sessions: {} }] };
      const got = await access.request(HOST, op, args ?? {});
      return op === 'channels.get' && got ? { ...got, hostId: HOST } : got;
    };
    return { reads, services: { invoke: (op, args) => run(op, args), invokeOn: (hostId, op, args) => run(op, args) } };
  };
  const READY_PEOPLE = { state: 'ready', enabled: true, people: PEOPLE, candidates: CANDIDATES, canRemove: false, viewerUid: 'me' };

  {
    const s = stopped({ channels: [{ ...ROW, members: ['owl', 'fox'] }], bots: BOTS }, READY_PEOPLE);
    const rows = await candidatesOf(s.services);
    t.ok('実行中の候補に人（持ち主・自分）と bot（Owl・Fox）がいる', liveRows.some((r) => r.endsWith(':持ち主')) && liveRows.some((r) => r.endsWith(':自分')) && liveRows.some((r) => r.endsWith(':Owl')) && liveRows.some((r) => r.endsWith(':Fox')));
    t.ok('止まっている間の @ の候補は、実行中と同じ人と bot', rows.join('|') === liveRows.join('|'));
    t.ok('止まっている間は lists と people だけを読む', s.reads.every((k) => k === 'lists' || k === 'people') && s.reads.includes('people'));
  }
  {
    // members が付かない行（古い Plus）: メンバーがいないチャンネルは、いる bot の全員（plain 以外）を出す
    const s = stopped({ channels: [ROW], bots: BOTS }, READY_PEOPLE);
    const rows = await candidatesOf(s.services);
    t.ok('members の無い行でも bot が候補に出る（組み込みの plain は出ない）', rows.some((r) => r.endsWith(':Owl')) && rows.some((r) => r.endsWith(':Fox')) && !rows.some((r) => r.endsWith(':Plain')));
  }
  {
    // people を知らない古い Plus（404）: 画面が落ちず、人の候補だけ無い（今までの形）
    const s = stopped({ channels: [{ ...ROW, members: ['owl', 'fox'] }], bots: BOTS }, () => { throw fail404(); });
    const rows = await candidatesOf(s.services);
    t.ok('古い Plus（people が 404）でも bot の候補は出る', rows.some((r) => r.endsWith(':Owl')) && rows.some((r) => r.endsWith(':Fox')));
    t.ok('古い Plus（people が 404）では人の候補は無い', !rows.some((r) => r.endsWith(':持ち主')));
  }
  {
    // 見る権限の無いチャンネル（not_found）や個人のチャンネル（enabled: false）は人を出さない
    const off = stopped({ channels: [{ ...ROW, members: ['owl'] }], bots: BOTS }, { state: 'ready', reason: 'not_found' });
    t.ok('people が not_found でも落ちず人は出ない', !(await candidatesOf(off.services)).some((r) => r.endsWith(':持ち主')));
    const personal = stopped({ channels: [{ ...ROW, members: ['owl'] }], bots: BOTS }, { state: 'ready', enabled: false, people: [], candidates: [], canRemove: false, viewerUid: null });
    t.ok('people が enabled: false なら人は出ない', !(await candidatesOf(personal.services)).some((r) => r.endsWith(':持ち主')));
  }
  {
    // 持ち主でない人が見る古い Plus: bots が [] で members も人も無い。それでも枠そのものは消えない（あなた の 1 行）。
    // 枠が出ない原因はこの経路にはない（候補が 0 件になるのは、チャンネルを読めていないときだけ）
    const s = stopped({ channels: [ROW], bots: [] }, () => { throw fail404(); });
    const rows = await candidatesOf(s.services);
    t.ok('bots も人も空の古い Plus でも @ の枠は出る（あなたの 1 行）', rows.length === 1 && rows[0].startsWith('you:'));
    // 持ち主（bots が返る）のとき、bots.list の送り先は止まっている組織のホストで、lists の bots がそのまま候補になる
    const owner = stopped({ channels: [ROW], bots: BOTS }, () => { throw fail404(); });
    const ownerRows = await candidatesOf(owner.services);
    t.ok('持ち主なら members が無くても bot が候補に出る（枠は出る）', ownerRows.some((r) => r.endsWith(':Owl')) && ownerRows.some((r) => r.endsWith(':Fox')));
  }
  {
    // lists に bots が無い（古い Plus）: bots.list が bots-unavailable で、bot の候補は出ない。画面は落ちない
    const s = stopped({ channels: [{ ...ROW, members: ['owl'] }] }, READY_PEOPLE);
    const rows = await candidatesOf(s.services);
    t.ok('lists に bots が無い古い Plus では bot の候補が出ない（人は出る）', !rows.some((r) => r.endsWith(':Owl')) && rows.some((r) => r.endsWith(':持ち主')));
  }
}
