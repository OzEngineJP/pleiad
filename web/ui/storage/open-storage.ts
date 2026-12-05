import { t } from '../../i18n.mjs';
import { openExternalLink } from '../../link-open.mjs';
import type { FrameState } from '../frame/types';

/** Plus のストレージの画面。開く道が登録されていない（Plus の設定を開く口が無い）ときの代わりの行き先 */
export const STORAGE_PAGE_URL = 'https://app.pleiad.dev/settings/storage';
const ORGANIZATION_PAGE_URL = 'https://app.pleiad.dev/settings/organization';

type FrameStore = { getState(): { frame: Pick<FrameState, 'plusSections'> } };

type Section = 'storage' | 'organization';

/** 設定の Plus の画面を、いま見ているワークスペース（tenantId）で直に開く。開く道が無ければ代わりの行き先を外部リンクで開き、それも開けなければ notify に出す */
function createSectionOpener(store: FrameStore, notify: ((text: string) => void) | undefined, section: Section, fallbackUrl: string) {
  return (tenantId?: string) => {
    const failed = () => notify?.(t('app.frame.plusSettingUnavailable'));
    const open = store.getState().frame.plusSections;
    if (!open) {
      if (!openExternalLink(fallbackUrl)) failed();
      return;
    }
    // tenantId が分からない（空）ときは渡さない。ホストが権限のあるワークスペースから選ぶ
    void Promise.resolve(open(section, section === 'organization' ? 'organization' : undefined, tenantId || undefined)).catch(failed);
  };
}

/**
 * 「ストレージを管理」: 設定の「ストレージ」行と同じ Plus の画面を、いま見ているワークスペース（tenantId）で開く。
 * 設定を開いて項目を選ぶ形ではなく、Plus の画面を直に開く（Pleiad の設定の中に、ストレージの画面は持たない）。
 * 開けなかったら notify に「開けませんでした」を出す（帯は残る）。
 */
export const createStorageOpener = (store: FrameStore, notify?: (text: string) => void) => createSectionOpener(store, notify, 'storage', STORAGE_PAGE_URL);

/** ワークスペースの設定（共有ポリシーなど、ワークスペース全体に効くもの）を開く。ページの共有ダイアログから管理者が行く先 */
export const createWorkspaceSettingsOpener = (store: FrameStore, notify?: (text: string) => void) => createSectionOpener(store, notify, 'organization', ORGANIZATION_PAGE_URL);
