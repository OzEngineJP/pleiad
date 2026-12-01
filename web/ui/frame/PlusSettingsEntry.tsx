import { useEffect, useRef, useState, type ComponentType } from 'react';
import { validDisplayName } from '../../plus-profile.mjs';
import type { FrameSectionProps, SettingsEntry, Translate } from './types';

/**
 * Plus の設定の契約（web/plus-settings-contract.mjs）が返した項目。名前と並びは Plus が決め、本文は Plus のモジュール（mount）が描く。
 * 運営者の画面の中身は、この公開のリポジトリには無い（ここは受け取って枠に出すだけ）。
 */
export interface PlusSettingsContract {
  entries: ReadonlyArray<{ id: string; group: 'plus' | 'operator'; label: string; sub?: string; tenantId?: string }>;
  mount: (id: string, root: HTMLElement, context: PlusSettingsContext) => unknown;
}

/** 本文の mount が受け取るもの。 */
export interface PlusSettingsContext {
  /** GET /session の応答（account） */
  session: unknown;
  tenantId?: string;
  /** 項目を離れる（別の項目を開く・設定を閉じる）とき abort される */
  signal: AbortSignal;
  theme: 'light' | 'dark';
  /** 会話（設定の前の画面）へ戻る。「会話に戻る」と同じ */
  close: () => void;
  /** 本当に外へ出る行（Google アカウント管理・退会・請求の戻り先など）で使う。http(s) だけを開く */
  openExternal: (url: string) => void;
  /** Pleiad のログアウト（POST /session/logout → X-Pleiad-Return へ移る） */
  signOut: () => void;
  /** ワークスペースや名前が変わった通知（今は何もしない） */
  changed: () => void;
  /** 表示名を保存できたあとの通知。枠のアカウントの表示・コメントの作者名がすぐ変わる（GET /session は読み直さない）。1〜40 文字の文字列以外は捨てる */
  profileChanged: (profile: { displayName: string }) => void;
}

export interface PlusSettingsHandlers extends Pick<PlusSettingsContext, 'session' | 'close' | 'openExternal' | 'signOut' | 'changed'> {
  /** 今開いているワークスペース（無ければ未指定）。項目が tenantId を持たないときの既定 */
  tenantId?: string;
  theme: () => 'light' | 'dark';
  /** 検査を通った表示名（trim 済み）だけが届く。省くと profileChanged は何もしない */
  profileChanged?: (displayName: string) => void;
}

function PlusSettingsEntryBody({ contract, handlers, id, tenantId, translate: t }: {
  contract: PlusSettingsContract; handlers: PlusSettingsHandlers; id: string; tenantId?: string; translate: Translate;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const controller = new AbortController();
    let dispose: (() => void) | undefined;
    setFailed(false);
    const fail = (error: unknown) => {
      if (controller.signal.aborted) return;
      console.error(error);
      setFailed(true);
    };
    try {
      const result = contract.mount(id, element, {
        session: handlers.session, tenantId, signal: controller.signal, theme: handlers.theme(),
        close: handlers.close, openExternal: handlers.openExternal, signOut: handlers.signOut, changed: handlers.changed,
        profileChanged: profile => {
          const displayName = validDisplayName((profile as { displayName?: unknown } | null | undefined)?.displayName);
          if (displayName !== undefined) handlers.profileChanged?.(displayName);
        },
      });
      if (typeof result === 'function') dispose = result as () => void;
      else if (typeof (result as PromiseLike<unknown> | undefined)?.then === 'function') {
        // 描き終わる前に離れていたら、返ってきた後始末をその場で呼ぶ
        void Promise.resolve(result).then(late => {
          if (typeof late !== 'function') return;
          if (!controller.signal.aborted) dispose = late as () => void;
          else try { (late as () => void)(); } catch (error) { console.error(error); }
        }, fail);
      }
    } catch (error) {
      fail(error);
    }
    return () => {
      controller.abort();
      try { dispose?.(); } catch (error) { console.error(error); }
    };
  }, [contract, handlers, id, tenantId]);
  return <>
    {/* 項目・ワークスペースが変わったら、前の本文が残らないよう別の要素にする */}
    <div ref={root} key={`${id}:${tenantId ?? ''}`} className="plus-settings-entry" />
    {failed && <p role="alert">{t('app.frame.plusSettingUnavailable')}</p>}
  </>;
}

/** 契約の項目を、枠の設定の項目（登録用）に直す。本文は、開いたときに mount を呼ぶ 1 つの div。 */
export function plusSettingsEntries(contract: PlusSettingsContract, handlers: PlusSettingsHandlers, translate: Translate): SettingsEntry[] {
  return contract.entries.map(entry => {
    const Body: ComponentType<FrameSectionProps> = () => <PlusSettingsEntryBody contract={contract} handlers={handlers}
      id={entry.id} tenantId={entry.tenantId ?? handlers.tenantId} translate={translate} />;
    return {
      id: entry.id, label: entry.label, group: entry.group, requiresPlus: true, contract: true,
      ...(entry.sub && { sub: entry.sub }),
      loadBody: () => Promise.resolve(Body),
    };
  });
}
