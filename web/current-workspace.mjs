// 画面が今選んでいるワークスペース（会話の workspaceId と同じ形。個人は null）。
// workspace-pages の切り替えが読めたときに写し、脇の読み元と状態の好みが使う。
let current = null;
let ready = false;
// 切り替えを持たない画面だと画面が明示したか。既定は「まだ登録されていない」＝待つ（起動の順で、脇の一覧は切り替えの登録より先に読みを始める）。
// scope を持つ埋め込みなど、待つ一覧が無い画面だけが declareNoWorkspaceSwitcher() で送ってよいと印を付ける。
let noSwitcher = false;
const listeners = new Set();
// 登録された切り替え（enterWorkspace が選び直すのに使う）と、開いた先のために今切り替えている行の id
let switcher = null;
let entering = null;

function read(workspaces) {
  const state = workspaces?.getState?.();
  const item = state?.items?.find((x) => x?.id === state.current);
  return isPersonalKind(item?.kind) ? null : storedWorkspace(state?.current);
}

/** workspace-pages の切り替えを登録する。client ごとに 1 回呼ばれる。戻り値で登録を外せる */
import { isPersonalKind, storedWorkspace, tenantWorkspace } from './workspace-key.mjs';

export function watchCurrentWorkspace(workspaces) {
  noSwitcher = false;
  switcher = workspaces ?? null;
  const update = () => {
    // 一覧を読み終えるまで（loading）は「個人」と決めつけない。答えられなかった（unavailable）ときも、
    // 個人か組織か分からないので ready にしない（workspaceClaim は {} のまま、ほかのホストへは送らない）。
    // Plus に届かずローカルへ落ちた（fallback: 'unreachable'）答えも同じ。サインイン無し・契約無しの offline のローカルは個人でよい
    const state = workspaces?.getState?.();
    const nextReady = state?.status === 'ready' && state?.fallback !== 'unreachable';
    const next = nextReady ? read(workspaces) : null;
    // current が null から null のままでも、ready になったことは知らせる（一覧の読みをやり直すため）
    const changed = next !== current || nextReady !== ready;
    ready = nextReady;
    current = next;
    if (!changed) return;
    for (const listener of [...listeners]) listener(current);
  };
  update();
  const off = workspaces?.subscribe?.(update) ?? (() => {});
  return () => {
    off();
    if (switcher === workspaces) switcher = null;
  };
}

const sameWorkspace = (a, b) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

/** 別の窓で切り替えた直後は、通知が示す行き先と一覧の選択がそろってから先頭を開く。 */
export async function workspaceSelected(id) {
  const workspaces = switcher;
  if (!id || !workspaces || noSwitcher) return true;
  if (!sameWorkspace(workspaces.getState().current, id)) await workspaces.refresh();
  return switcher === workspaces && ready && sameWorkspace(workspaces.getState().current, id);
}

/** 切り替えの知らせ（pleiad:workspace-switched）が、開いた先のために enterWorkspace が始めたものか。受け手は既定の画面を開かない（開いた先を開くのは呼んだ側） */
export function enteringWorkspace(workspaceId) {
  return entering !== null && typeof workspaceId === 'string' && sameWorkspace(workspaceId, entering);
}

/**
 * 開こうとしている bot・チャンネル・スレッドのワークスペース（組織の workspaceId。個人は null）へ、画面の選択を合わせる。
 * サーバーは人の書き込みでも、選んでいる所の外の bot・チャンネル・ルーティン・記憶なら断る（core/server.mjs の
 * refuseOutsideHumanWrite）。通知や一覧から別の所のスレッドを開いたまま返信・リアクション・既読にできるよう、開く前に切り替える。
 * 戻り値: 開いてよいか。切り替えを持たない画面・まだ読めない選択は、分からないので今までどおり開く（true）。
 * 選べる一覧に無い所（もう入っていない組織）と、切り替えに失敗したときは false
 */
export async function enterWorkspace(workspaceId) {
  const wanted = storedWorkspace(workspaceId);
  if (noSwitcher || !switcher) return true;
  const workspaces = switcher;
  if (!ready) {
    try { await workspaces.ready?.(); } catch { /* 読めなければ下で今までどおり開く */ }
  }
  if (switcher !== workspaces || !ready) return true;
  if (sameWorkspace(current, wanted)) return true;
  const item = workspaces.getState?.()?.items?.find((x) => (wanted
    ? !isPersonalKind(x?.kind) && sameWorkspace(x?.id, wanted)
    : isPersonalKind(x?.kind)));
  if (!item) return false;
  entering = item.id;
  try {
    await workspaces.select(item.id);
  } finally {
    if (entering === item.id) entering = null;
  }
  const after = workspaces.getState?.();
  return after?.current === item.id && !after?.failed;
}

/** 今のワークスペース（個人は null。まだ読めていないときも null） */
export function currentWorkspaceId() {
  return current;
}

/** 今のワークスペースの表示名（個人・まだ読めていないときは ''） */
export function currentWorkspaceName() {
  if (!current) return '';
  const item = switcher?.getState?.()?.items?.find((x) => sameWorkspace(x?.id, current));
  return typeof item?.name === 'string' ? item.name : '';
}

/**
 * 会話の作成や状態の操作に添える宛先。ブラウザー版の会話は窓の所属を使い、本人の個人は null にする。
 * scope の無い PC 同士の接続は、受け側が今選んでいるワークスペースではなく、この値に従う（core/remote/browser-workspace.mjs の resolveStatusWorkspace）。
 * 切り替えがまだ読めていないときは添えない（受け側は、画面なら選択に、端末なら個人に従う）。
 */
export function workspaceClaim(plusHost) {
  if (plusHost) {
    const tenant = plusHost.status?.tenant;
    return tenant?.id ? { workspaceId: storedWorkspace(tenantWorkspace(tenant)) } : {};
  }
  return ready ? { workspaceId: current } : {};
}

/**
 * 状態の同期先を決められるか。切り替えが ready になるまでは false（登録前も含む）。
 * 切り替えを持たない画面は declareNoWorkspaceSwitcher() を先に呼ぶ
 */
export function currentWorkspaceReady() {
  return noSwitcher || ready;
}

/** この画面はワークスペースの切り替えを持たない（scope を持つ埋め込みなど）。待つ一覧が無いので、登録前でも送ってよい */
export function declareNoWorkspaceSwitcher() {
  noSwitcher = true;
}

/** 選択が読めるまで待つ（最長 ms）。読めたら true、時間切れは false */
export function workspaceReadyWithin(ms) {
  if (currentWorkspaceReady()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const off = onCurrentWorkspace(() => {
      if (!currentWorkspaceReady()) return;
      clearTimeout(timer); off(); resolve(true);
    });
    const timer = setTimeout(() => { off(); resolve(false); }, ms);
  });
}

export function onCurrentWorkspace(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Plus のホストの行が、そのワークスペースで使えるか。組織では、その組織へ共有している行だけ（workspaces の無い行は分からないので送らない。古い Plus 向けの分岐は持たない）。個人は自分のホストの一覧なので全部残す */
export function hostInWorkspace(target, workspaceId) {
  if (!workspaceId) return true;
  if (!Array.isArray(target?.workspaces)) return false;
  const wanted = workspaceId.toLowerCase();
  return target.workspaces.some((w) => typeof w?.tenantId === 'string' && w.tenantId.toLowerCase() === wanted
    && (w.shared === true || target?.kind === 'cloud'));
}
