import { setSelfPerson } from '../parts/PersonFace';
import type { MountRoot } from '../entry';
import { CallScreen, type Dispatch, type StreamSource } from '../call';
import { SharePicker, type CallPicker } from '../channels/ChannelCall';
import type { View } from '../../call/contract';
import { connectCallDisplay } from '../../call/desktop-window.mjs';
import { setLanguage } from '../../i18n.mjs';

export function presentCallWindow(root: ReturnType<MountRoot>, bridge: unknown, html: HTMLElement) {
  let language: Promise<unknown> = Promise.resolve();
  const reset = connectCallDisplay(bridge,
    (view: View, dispatch: Dispatch, stream: StreamSource, picker: CallPicker | null) => {
      void language.then(() => root.render(<>
        <CallScreen view={view} dispatch={dispatch} stream={stream} frame="os" />
        <SharePicker picker={picker} />
      </>));
    },
    ({ lang, theme }: { lang: string; theme: string }) => {
      html.dataset.theme = theme;
      language = setLanguage(lang);
    }, setSelfPerson);
  window.addEventListener('pagehide', reset);
}
