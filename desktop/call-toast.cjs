'use strict';

const { randomBytes } = require('node:crypto');
const { DeviceNotice, NotificationAction } = require('../core/call/contract.mjs');
const { t } = require('./i18n.cjs');

const RING_MS = 30_000;
const xml = text => text.toWellFormed().replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function toastXml({ title, body }, labels, links) {
  const buttons = ['decline', 'accept'].map(action =>
    `<action activationType="protocol" content="${xml(labels[action])}" arguments="${links[action]}"/>`);
  return '<toast scenario="incomingCall"><visual><binding template="ToastGeneric">'
    + `<text>${xml(title)}</text><text>${xml(body)}</text></binding></visual>`
    + `<actions>${buttons.join('')}</actions></toast>`;
}

function front(win) {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createCallToasts({ Notification, trust, frontMainWindow, markTray, platform = process.platform, now = Date.now }) {
  const live = new Map();
  const windows = platform === 'win32';

  function mark(win) {
    if (!windows) return;
    if (!win.isDestroyed()) win.flashFrame([...live.values()].some(item => item.win === win));
    markTray(live.size > 0);
  }

  // 本人宛てに届いた画面だけに返す。再読込やログアウトをまたいで照合値を残さない。
  function update(event, hostId, data, labels, uid = null) {
    const owner = trust.find(event, ['local', 'remote']);
    if (!owner || (owner.kind === 'remote' && hostId !== 'local' && owner.hostId !== hostId)) return;
    // リモート窓の制御部も、自分の接続先を local と呼ぶ。照合には登録済みの実際のホストを使う。
    const target = owner.kind === 'remote' ? owner.hostId : hostId;
    const parsed = DeviceNotice.safeParse(data);
    if (!parsed.success || !NotificationAction.shape.hostId.safeParse(hostId).success
      || (uid !== null && typeof uid !== 'string')) return;
    const { ringId, kind, fromName, label, expiresAt } = parsed.data;
    const key = JSON.stringify([target, ringId]);
    const contents = event.sender, frame = event.senderFrame;
    const previous = live.get(key);
    if (kind === 'callClose') {
      if (previous?.frame === frame && previous.uid === uid) previous.close();
      return;
    }
    const remaining = expiresAt - now();
    if (previous || remaining <= 0 || remaining > RING_MS) return;
    const win = owner.window;
    const valid = () => trust.find({ sender: contents, senderFrame: frame }, ['local', 'remote']) === owner;
    let notification;
    const timer = setTimeout(close, remaining);
    function close() {
      if (live.get(key)?.close !== close) return;
      live.delete(key);
      clearTimeout(timer);
      contents.removeListener('did-start-navigation', navigation);
      contents.removeListener('render-process-gone', close);
      contents.removeListener('destroyed', close);
      try { notification?.close(); } catch { /* 通知が既に破棄されていても印を戻す */ }
      mark(win);
    }
    function navigation(details) {
      if (details.isMainFrame && !details.isSameDocument) close();
    }
    contents.on('did-start-navigation', navigation);
    contents.once('render-process-gone', close);
    contents.once('destroyed', close);
    const links = {};
    if (windows) {
      for (const action of ['decline', 'accept']) {
        links[action] = `pleiad://call/${action}/${randomBytes(24).toString('hex')}`;
      }
    }
    live.set(key, { win, frame, links, close, valid, hostId, uid, ringId, expiresAt });
    mark(win);
    if (!Notification.isSupported()) return;
    const text = (value, fallback) => typeof value === 'string' && value.trim() ? value.slice(0, 200) : fallback;
    const options = {
      title: text(labels?.title, t('notifications.callTitle', { name: fromName }).slice(0, 200)),
      body: text(labels?.body, label ? t('notifications.callStarted', { place: label }).slice(0, 200)
        : t('notifications.callPlain')),
    };
    if (windows) options.toastXml = toastXml(options, {
      accept: text(labels?.accept, t('notifications.accept')),
      decline: text(labels?.decline, t('notifications.decline')),
    }, links);
    try {
      notification = new Notification(options);
      notification.on('click', () => {
        if (valid()) front(win);
      });
      notification.show();
    } catch { /* 通知が使えなくても前面のカードで応答できる */ }
  }

  function handle(argv) {
    const url = argv.find(arg => typeof arg === 'string' && /^pleiad:\/\/call(?:[/?#]|$)/i.test(arg));
    if (!url) return false;
    for (const item of live.values()) {
      const action = Object.keys(item.links).find(key => item.links[key] === url);
      if (!action) continue;
      item.close();
      if (!item.valid() || now() >= item.expiresAt) break;
      const { hostId, ringId } = item;
      try {
        item.frame.send('callNotification.action', NotificationAction.parse({ hostId, ringId, action }), item.uid);
      } catch { break; } // 照合直後に所有画面が閉じたときも復帰だけ
      front(item.win);
      return true;
    }
    frontMainWindow();
    return true;
  }
  return { update, handle };
}

module.exports = { createCallToasts };
