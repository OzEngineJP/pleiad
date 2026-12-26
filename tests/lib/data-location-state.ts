import type { DataLocationState, LeftData, PreviousData } from '../../web/ui/data-location/model';

type Patch<T> = { [K in keyof T]?: T[K] };
export type StatePatch = Omit<Patch<DataLocationState>, 'current' | 'account'> & {
  current?: Patch<DataLocationState['current']>; account?: Patch<DataLocationState['account']>;
};

const EMPTY = { sessions: 0, channels: 0, bots: 0, pages: 0 };

/** データのある PC 1 台。ログインも契約もしていない */
export function dataLocationState({ current, account, ...patch }: StatePatch = {}): DataLocationState {
  return {
    device: 'pc', workspace: 'personal', server: null, pc: { kind: 'this-pc', name: '' }, left: [], split: null, ask: null, restore: null,
    move: null, services: [], previous: null, dismissed: [], ...patch,
    current: {
      kind: 'this-pc', name: '', contents: { sessions: 128, channels: 4, bots: 6, pages: 24 }, services: [], link: 'ok',
      activeBots: 0, cloudSessions: 0, otherHostSessions: 0, ...current,
    },
    account: { login: 'none', loggingIn: false, plan: 'none', paymentFailed: false, endsAt: null, readableUntil: null, team: '', ...account },
  };
}

export const leftData = (id: string, kind: LeftData['kind'], patch: Patch<LeftData> = {}): LeftData =>
  ({ id, kind, name: '', contents: { ...EMPTY, sessions: 18, pages: 3 }, services: [], online: true, stoppedBots: 0, ...patch });

export const previousData = (kind: PreviousData['kind'], patch: Patch<PreviousData> = {}): PreviousData =>
  ({ kind, name: '', contents: { sessions: 128, channels: 4, bots: 6, pages: 24 }, services: [], whole: true, ...patch });
