import { createContext, useContext, useSyncExternalStore } from 'react';
import { settingContext, shows, subscribeSettingContext } from '../../setting-shows.mjs';

export const SelectedHostKind = createContext<'pc' | 'cloud' | undefined>(undefined);

/** 今の画面とホストの種類で出すかを引く関数（判定と名前は web/setting-shows.mjs）。ホストの種類が分かる・変わると描き直す */
export function useShows() {
  const at = useSyncExternalStore(subscribeSettingContext, settingContext);
  const host = useContext(SelectedHostKind);
  return (name: string) => shows(name, host ? { ...at, host, remote: true } : at);
}
