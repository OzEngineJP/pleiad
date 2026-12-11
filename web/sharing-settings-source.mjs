// 設定 › ホストと端末 › 共有（画面は web/ui/frame/settings/SharingSettings.tsx）。
//
// PC（共有ホスト）の同意と、組織ワークスペースごとに使ってよい作業フォルダー・秘密情報（B1-8。core/remote/shared-host-policy.mjs）。
// 同意が、メンバーをこの PC に入れるかの唯一の関所（同意が無い PC はメンバーを受け入れず、Plus へ capabilities.sharedHost も送らない）。
// 中身はサーバーが持つ（sharedHostPolicy・sharedHostPolicySet。ホストの画面だけ: HOST_ONLY_COMMANDS・HUMAN_ONLY）。
// ここは最後に読んだ中身を持ち、画面は subscribe / getSnapshot で読む。組織のクラウドでは項目ごと出さない（visible）。

/**
 * @typedef {{ id: string, name: string, folders: string[], secrets: string[] }} SharingWorkspace
 * @typedef {{ cloud: boolean, consented: boolean, consentAt: string | null, workspacesError: string | null, workspaces: SharingWorkspace[] }} SharingView
 * @typedef {{ request: (command: string, args?: Record<string, unknown>) => Promise<any>,
 *   recentFolders?: () => string[], chooseFolder?: () => Promise<string | null> }} SharingSettingsOptions
 */

/** @param {SharingSettingsOptions} options */
export function createSharingSettings({ request, recentFolders = () => [], chooseFolder }) {
  /** @type {{ view: SharingView | null, error: string }} */
  let state = { view: null, error: '' };
  const listeners = new Set();
  const set = (patch) => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };
  let loading = null;
  function refresh() {
    loading ??= request('sharedHostPolicy').then(
      view => { set({ view, error: '' }); return view; },
      err => { set({ error: String(err?.message ?? err) }); return null; },
    ).finally(() => { loading = null; });
    return loading;
  }
  async function save(args) {
    const view = await request('sharedHostPolicySet', args);
    set({ view, error: '' });
    return view;
  }
  return {
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot: () => state,
    /** 設定の一覧に出すか: PC だけ（組織のクラウドは同意も絞りも無い） */
    visible: () => Boolean(state.view && !state.view.cloud),
    refresh,
    setConsent: (consent) => save({ consent: Boolean(consent) }),
    /** @param {string} tenantId @param {{ folders: string[], secrets: string[] }} value */
    setWorkspace: (tenantId, value) => save({ tenantId, folders: value.folders, secrets: value.secrets }),
    /** 秘密情報と変数の一覧（設定 › 秘密情報と変数 と同じ口） */
    listSecrets: () => request('invoke', { op: 'secrets.list', args: {} }),
    recentFolders,
    chooseFolder,
  };
}
