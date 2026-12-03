// The Node protocol tests drive the tab controller without mounting React.
import { t } from '../../web/i18n.mjs';

export function mountAddressLocation(element, initial) {
  const update = ({ location }) => { element.textContent = location.label; };
  update(initial);
  return { update, dispose() {} };
}

export function mountBrowserPageStatus({ bar, page, reload }) {
  const update = document.createElement('button'); update.className = 'bu-page-update'; update.hidden = true;
  update.onclick = reload; bar.append(update);
  const loading = document.createElement('div'); loading.className = 'bu-page-sk'; loading.hidden = true;
  const failed = document.createElement('p'); failed.className = 'bu-page-failed'; failed.hidden = true;
  page.append(loading, failed);
  return {
    updatePending(pending) { update.hidden = !pending; },
    updatePlane(state) {
      loading.hidden = !state.loading;
      failed.hidden = !state.failed;
      failed.textContent = state.failed ? t('pages:errors.read-failed') : '';
    },
    dispose() {},
  };
}
export function createBrowserTabPresentation() {
  return {
    render(entries) {
      for (const { el, props } of entries) {
        const pick = document.createElement('button');
        pick.className = 'bu-tab-pick';
        pick.textContent = props.name;
        pick.setAttribute('aria-selected', String(props.selected));
        pick.onclick = props.onPick;
        props.pickRef(pick);
        el.replaceChildren(pick);
      }
    },
    dispose() {},
  };
}

export function mountBrowserControlBadge(element, initial) {
  const pause = document.createElement('span'); pause.className = 'b2-pause';
  const label = document.createElement('span');
  const grow = document.createElement('span'); grow.className = 'b2-grow';
  const button = document.createElement('button'); button.className = 'b2-action';
  element.append(pause, label, grow, button);
  function update(props) {
    label.textContent = props.label;
    button.textContent = props.action;
    button.classList.toggle('nudge', props.nudged);
    button.disabled = props.busy;
    button.onclick = props.onPress;
  }
  update(initial);
  return { update, dispose() {} };
}

export function createFileTreePresentation() {
  return rows => {
    for (const { row, props } of rows) {
      const name = document.createElement('span');
      name.className = 'nm';
      name.textContent = props.name;
      row.append(name);
    }
  };
}

export function mountBrowserTreeFrame(root, actions) {
  const title = document.createElement('span');
  const close = document.createElement('button');
  const locate = document.createElement('button');
  const collapse = document.createElement('button');
  close.onclick = actions.close;
  locate.onclick = actions.locate;
  collapse.onclick = actions.collapse;
  const list = document.createElement('div'); list.className = 'tree bu-explorer-list';
  const failed = document.createElement('div'); failed.className = 'bu-explorer-failed'; failed.hidden = true;
  const message = document.createElement('p'); message.textContent = t('filePreview.treeLoadFailed');
  const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = t('filePreview.treeRetry'); retry.onclick = actions.retry;
  const resize = document.createElement('div');
  failed.append(message, retry);
  root.append(title, close, locate, collapse, list, failed, resize);
  return { title, close, locate, collapse, list, failed, retry, resize, dispose() {} };
}
