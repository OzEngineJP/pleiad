import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { WorkspaceClient } from '../workspace-pages/workspace-client';
import { readDismissed, rememberDismissed, settleDismissed, type BannerLevel, type StorageUsage } from './banner-model';

export interface StorageUsageState {
  usage?: StorageUsage;
  /** 使用量を読んだワークスペース。閉じた段の覚えの持ち主（読めないときは空） */
  tenantId: string;
  /** この端末でこのワークスペースについて閉じた最後の段（0 は閉じていない） */
  dismissed: number;
}

export interface StorageUsageStore {
  getSnapshot(): StorageUsageState;
  subscribe(listener: () => void): () => void;
  /** 使用量を読み直す。force でないときは、読んでいる最中の読み込みに相乗りする（開く・戻るのたびに重ねて読まない） */
  refresh(options?: { force?: boolean }): Promise<void>;
  /** ワークスペースが変わった。前のワークスペースの使用量は捨てる */
  clear(): void;
  /** 帯の × を押した。段を覚え、段が上がるまで出さない */
  dismiss(level: BannerLevel): void;
}

type Memory = Parameters<typeof readDismissed>[1];
const empty: StorageUsageState = { tenantId: '', dismissed: 0 };
const stores = new WeakMap<WorkspaceClient, StorageUsageStore>();

/**
 * ワークスペースの保存容量の使用量を、画面で 1 つだけ持つ入れ物（client ごと）。ページの画面とチャットの上の帯が、同じものを読む。
 * 読むのは `storageUsage`（使用量だけ。重い一覧は読まない）。読めなかったら帯は出さない（誤りは出さない）。
 */
export function createStorageUsageStore(client: WorkspaceClient, memory?: Memory): StorageUsageStore {
  let state = empty;
  let serial = 0;
  let inflight: Promise<void> | undefined;
  // 覚えを入れる場所（localStorage）が使えない端末でも、この画面を開いている間は閉じたままにする
  const session = new Map<string, number>();
  const listeners = new Set<() => void>();
  const set = (next: StorageUsageState) => { state = next; for (const listener of [...listeners]) listener(); };
  const dismissedOf = (tenantId: string) => Math.max(session.get(tenantId) ?? 0, readDismissed(tenantId, memory));

  async function load() {
    const mine = ++serial;
    try {
      const usage = await client.request<StorageUsage>('storageUsage', {});
      if (mine !== serial) return;
      const tenantId = client.workspaces?.getState().current ?? '';
      if (usage.warningPercent < 80) { session.delete(tenantId); settleDismissed(tenantId, usage, memory); }
      set({ usage, tenantId, dismissed: dismissedOf(tenantId) });
    } catch {
      // 読めない（ローカルの保存先・ログアウト・通信の失敗・ワークスペースが変わった）ときは、帯を出さない
      if (mine === serial) set(empty);
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    refresh({ force = false } = {}) {
      if (force || !inflight) {
        const run = load().finally(() => { if (inflight === run) inflight = undefined; });
        inflight = run;
      }
      return inflight!;
    },
    clear() { serial += 1; inflight = undefined; if (state !== empty) set(empty); },
    dismiss(level) {
      if (level === 100 || !state.usage) return;
      session.set(state.tenantId, level);
      rememberDismissed(state.tenantId, level, memory);
      set({ ...state, dismissed: level });
    },
  };
}

export function storageUsageFor(client: WorkspaceClient): StorageUsageStore {
  let store = stores.get(client);
  if (!store) stores.set(client, store = createStorageUsageStore(client));
  return store;
}

/** 添付を足した・消したあとなど、画面の外からも使用量を読み直す。読めなくても何も出さない */
export function refreshStorageUsage(client: WorkspaceClient | undefined) {
  if (client) void storageUsageFor(client).refresh({ force: true });
}

const noSubscription = () => () => {};
const noState = () => empty;

/**
 * 帯が使う使用量。開いたときと、ワークスペースが変わったときに読む。enabled が false の間は読まない（ログインしていない画面など）。
 */
export function useStorageUsage(client: WorkspaceClient | undefined, enabled = true) {
  const store = useMemo(() => client && storageUsageFor(client), [client]);
  const state = useSyncExternalStore(store?.subscribe ?? noSubscription, store?.getSnapshot ?? noState);
  useEffect(() => {
    if (!client || !store || !enabled) return;
    void store.refresh();
    return client.workspaces?.scope.subscribe(() => { store.clear(); void store.refresh({ force: true }); });
  }, [client, store, enabled]);
  return { ...state, store };
}
