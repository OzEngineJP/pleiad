import { createStore } from 'zustand/vanilla';
import { keepOpen, type DataLocationActions, type DataLocationState, type OpenWindow } from './model';

interface Logout { running: number; unsent: number; answer(value: boolean): void }

/** つなぐ側が 1 つ作り、設定の節・隅の知らせ・窓の 3 つの部品に同じ物を渡す。最初の update までは読み込み中になる */
export function createDataLocation(actions: DataLocationActions, watchSettings?: () => () => void) {
  const store = createStore<{ state: DataLocationState | null; open: OpenWindow | null; logout: Logout | null }>(
    () => ({ state: null, open: null, logout: null }));
  const show = (open: OpenWindow | null) => store.setState({ open });
  return {
    actions, show, watchSettings,
    confirmLogout(running: number, unsent: number) {
      if (store.getState().state?.current.kind !== 'plus' || (!running && !unsent)) return;
      if (store.getState().logout) return Promise.resolve(false);
      return new Promise<boolean>(resolve => {
        store.setState({ logout: { running, unsent, answer(value) { store.setState({ logout: null }); resolve(value); } } });
      });
    },
    reset(keepChoice = false) {
      store.getState().logout?.answer(false);
      store.setState(({ open }) => ({ state: null, open: keepChoice && open?.type === 'choose' ? open : null }));
    },
    subscribe: store.subscribe,
    getSnapshot: store.getState,
    /** 状態が変わるたびに、全体を渡す */
    update: (state: DataLocationState) => store.setState(({ open }) => ({ state, open: keepOpen(state, open) })),
    /** ［まとめる］。まとめる先が Plus でログインが切れていれば、先にログインする（終わると ask で窓が出る） */
    merge() {
      const { state } = store.getState();
      if (state?.split === 'plus' && state.account.login !== 'in') actions.login({ ask: true });
      else show({ type: 'merge' });
    },
  };
}
export type DataLocation = ReturnType<typeof createDataLocation>;
