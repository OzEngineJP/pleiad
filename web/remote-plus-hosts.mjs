// Plus のブラウザーの 設定 › リモート（docs/design-system.md「PC の窓」）。
// ブラウザーには「この PC へ」の切り替えも中継サーバーも無い。Pleiad Plus の PC の一覧と「PC を追加」だけを出す。
//   一覧の行を押すと、その PC の窓を開く（web/plus-host-windows.mjs の openHost）。脇の「リモート ›」の一覧と同じ行
//   「PC を追加」は、Pleiad を入れてこのアカウントでログインする案内を、見出しの下に開く（ブラウザーから PC を設定する手段は無い）
// デスクトップの設定（web/ui/frame/settings/RemoteSettings.tsx）は触らない。remote-settings-source.mjs が、ブラウザーのときだけここへ渡す。
import { t as translate } from './i18n.mjs';
import { el } from './dom.mjs';
import { deviceIcon, groupHead, iconButton, installPcBody, listRow, paintInto } from './remote-parts.mjs';
import { hostSub } from './plus-host-rows.mjs';

/**
 * @param {object} o
 * @param {{ hosts: any[], subscribeHosts: (listener: (hosts: any[]) => void) => () => void, refreshHosts: () => Promise<void> }} o.plusHost
 * @param {() => { openHost: (hostId: string) => boolean } | null | undefined} o.windows  PC の窓の管理（始まるのが遅いので、使うときに取る）
 */
export function createRemotePlusHosts({ plusHost, windows, t = translate }) {
  let root = null, disposed = false, adding = false;
  let unsubscribe = null;

  const pcs = () => plusHost.hosts.filter(host => host.kind === 'pc');

  function build() {
    const group = el('section', 'rm-group');
    group.dataset.fk = 'plusHosts';
    const add = iconButton('plus', t('settings.remote.addHost'), () => { adding = !adding; paint(); }, 'btn btn-quiet');
    add.dataset.fk = 'add';
    add.setAttribute('aria-expanded', String(adding));
    group.append(groupHead(t('settings.remote.groups.plus'), add));
    if (adding) {
      const guide = el('div', 'rm-pc-guide');
      guide.dataset.fk = 'guide';
      guide.append(installPcBody(), el('p', 'rm-weak', t('settings.remote.plusHosts.addHint')));
      group.append(guide);
    }
    const list = pcs();
    if (!list.length) group.append(el('p', 'rm-weak', t('settings.remote.groups.plusEmpty')));
    for (const host of list) {
      group.append(listRow({
        icon: deviceIcon({ name: host.name }),
        name: host.name || host.id,
        sub: hostSub(host, t),
        key: `host-${host.id}`,
        onclick: () => { windows()?.openHost(host.id); },
      }));
    }
    return [group];
  }

  function paint() {
    if (!root || disposed) return;
    const sig = JSON.stringify([adding, pcs().map(host => [host.id, host.name, host.status, host.approved === true, host.updateRequired === true])]);
    paintInto(root, sig, build);
  }

  return {
    event() {},
    refresh: () => plusHost.refreshHosts(),
    prepare: () => Promise.resolve(null),
    status: undefined,
    setReviewMode() {},
    setHostScreen() {},
    /** @param {HTMLElement} panel */
    attach(panel) {
      if (disposed) return () => {};
      root = panel;
      delete panel.dataset.sig;
      unsubscribe?.();
      unsubscribe = plusHost.subscribeHosts(paint);
      paint();
      void plusHost.refreshHosts();
      return () => {
        if (root !== panel) return;
        root = null;
        unsubscribe?.();
        unsubscribe = null;
      };
    },
    dispose() {
      disposed = true;
      unsubscribe?.();
      unsubscribe = null;
      root = null;
    },
  };
}
