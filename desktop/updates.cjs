const fs = require('node:fs/promises');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { t } = require('./i18n.cjs');
const { KINDS, releaseKind } = require('./release-channel.cjs');

// 裏の自動確認と利用者の操作が重なっただけなら、断らずに終わるのを待つ。長く占有しているときだけ update.busy にする
const UPDATE_BUSY_DRAIN_MS = 4000;
const UPDATE_BUSY_WAIT_SLICE_MS = 100;

/**
 * 設定が無いときの更新のチャンネル。入っている版の種類（α の版は α、β の版は β、正式な版は安定版）。
 * 前の版はこの値を知らないので、α を外した利用者の updates.json を前の版が読んでも（channel: 'alpha'）、前の版は自分の既定に戻る
 */
function defaultChannel(version) {
  const kind = releaseKind(version);
  return kind ?? (String(version).includes('-') ? 'beta' : 'stable');
}

/**
 * Microsoft Store の版か。Store 用の設定（electron-builder.store.cjs）が package.json に pleiadStore: true を焼き込む。
 * MSIX のパッケージとして動いていれば Electron の process.windowsStore も立つ（docs/microsoft-store.md）
 */
function isStoreBuild({ pkg, windowsStore }) { return pkg?.pleiadStore === true || windowsStore === true; }
/**
 * electron-updater で自動更新するか。release 設定の配布版（pleiadRelease と更新フィードの app-update.yml）だけ。
 * Store の版は Store が更新するので、フィードがあっても使わない（MSIX の入れ先は読み取り専用で、electron-updater では更新できない）
 */
function updaterEnabled({ packaged, pkg, windowsStore, feed }) {
  return Boolean(packaged && !isStoreBuild({ pkg, windowsStore }) && pkg?.pleiadRelease === true && feed);
}

// 更新の自動の確認とダウンロードは設定ではない（いつもオン）。以前の版が updates.json に書いた autoCheck / autoDownload は読まずに、
// 書き直すときもそのまま残す（前の版へ戻したとき、その値で動く）。state の autoCheck / autoDownload は前の版の画面が読むので、いつも true で載せる。
// No Electron dependency: the state machine is tested with a fake updater.
class Updates extends EventEmitter {
  /**
   * bridge: mac の橋（desktop/mac-bridge.cjs の createMacBridge。{ check(prepared, { allowPrerelease }), download(offer, onProgress) }）。
   * 配布先に pleiad-mac.yml があって、別の製品 id の版が出ているときだけ、electron-updater の代わりにこれが確認・取得を受け持つ。
   * 確認・取得は自動（常にオン）で、入れ替えは「再起動して更新」。無ければ、今までどおり
   */
  constructor({ updater, version, file, enabled, install, prepareCheck = async () => {}, store = false, bridge = null }) {
    super();
    enabled = enabled && !store;
    Object.assign(this, { updater, version, file, enabled, install, prepareCheck, bridge });
    this.offer = null;
    this.authenticated = false;
    this.saved = {};
    this.state = { version, enabled, store, phase: enabled ? 'idle' : 'unavailable', channel: defaultChannel(version), autoCheck: true, autoDownload: true, notice: false, lastChecked: null, previousVersion: null, releases: [], serverSwitch: null };
    this.busy = false;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    // 準備済みの更新があるときの確認（recheck）では、同じ版なら準備済みのまま置き、より新しい版だけを知らせる
    updater.on('update-available', info => this.recheck === info.version ? undefined : this.patch({ phase: 'available', target: info.version, notes: notesText(info.releaseNotes), releases: releaseList(info.pleiadReleases), progress: null, error: null }));
    updater.on('update-not-available', () => this.recheck ? undefined : this.patch({ phase: 'current', target: null, notes: '', releases: [], error: null }));
    updater.on('download-progress', p => this.patch({ phase: 'downloading', progress: Math.round(p.percent) }));
    updater.on('update-downloaded', () => this.patch({ phase: 'downloaded', progress: 100, error: null }));
    updater.on('error', e => {
      // The install lifecycle restores the downloaded state and releases its lock.
      if (this.state.phase !== 'installing' && !this.recheck) this.patch({ phase: 'error', error: updateError(e, this.authenticated) });
    });
  }
  snapshot() { return { ...this.state }; }
  patch(value) { Object.assign(this.state, value); this.emit('state', this.broadcast()); }
  /**
   * 画面へ送る状態。途中の版のノート（releases。本文で数百 KB になりうる）は、前に送ったものと同じなら外す。
   * ダウンロードの進みは何度も通知するので、毎回は送らない。画面は外れていたら前に受けた一覧を保つ（web/updates.mjs の paint）
   */
  broadcast() {
    const snapshot = this.snapshot();
    if (this.sentReleases === snapshot.releases) delete snapshot.releases;
    else this.sentReleases = snapshot.releases;
    return snapshot;
  }
  async init() {
    let saved = {};
    try { saved = JSON.parse(await fs.readFile(this.file, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw new Error(t('update.settingsReadFailed')); }
    this.state.channel = KINDS.includes(saved.channel) ? saved.channel : this.state.channel;
    this.saved = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    this.state.notice = Boolean(saved.lastVersion && saved.lastVersion !== this.version);
    // 更新した直後の画面が「前の版からの変更」を出すために、前に入っていた版を次の更新まで覚えておく。
    // lastVersion は毎回の起動で今の版に書き換わるので、別の欄に写す。同じ版のまま再起動したときは前の記録を保つ
    const previous = saved.lastVersion && saved.lastVersion !== this.version ? saved.lastVersion : saved.previousVersion;
    this.state.previousVersion = typeof previous === 'string' && previous !== this.version ? previous : null;
    this.applyChannel();
    await this.save();
    return this.snapshot();
  }
  // α は先行版も受け取る利用者の上に立つ（α より新しい β・安定版も受け取る）。α を選ぶ印は updater.channel の 'alpha'
  // （desktop/update-auth.cjs の provider が読む）。α を外しても前の版には戻らない（allowDowngrade は常に false）
  applyChannel() {
    const { channel } = this.state;
    this.updater.channel = channel === 'stable' ? 'latest' : channel;
    this.updater.allowPrerelease = channel !== 'stable';
    // Setting channel enables downgrade in electron-updater: always override it.
    this.updater.allowDowngrade = false;
  }
  async save() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file + '.tmp', JSON.stringify({ ...this.saved, channel: this.state.channel, lastVersion: this.version, previousVersion: this.state.previousVersion }));
    await fs.rename(this.file + '.tmp', this.file);
  }
  /**
   * 自動の確認。前回の確認（手動も含む）から minGap ミリ秒たっていなければ何もしない。
   * 失敗は state.error に出るので、ここでは投げない
   */
  async auto(minGap = 0) {
    // 見つけた版を利用者の操作待ちで出している間は確認し直さない（案内が一瞬消える）
    if (!this.enabled || this.busy || this.state.phase === 'available') return false;
    if (this.lastAttempt && Date.now() - this.lastAttempt < minGap) return false;
    try { await this.command('check', undefined, { automatic: true }); } catch { /* state に出ている */ }
    return true;
  }
  async command(action, value, { automatic = false } = {}) {
    if (action === 'status') return this.snapshot();
    if (this.busy) {
      // 待つのは裏の自動確認だけ。ダウンロード・入れ替えへ進んだら長いので、今までどおりすぐ断る
      const drainable = () => this.busyDrainable && !['downloading', 'installing'].includes(this.state.phase);
      if (!drainable()) throw new Error(t('update.busy'));
      const deadline = Date.now() + UPDATE_BUSY_DRAIN_MS;
      while (this.busy && drainable() && Date.now() < deadline) {
        const remaining = deadline - Date.now();
        await new Promise(resolve => {
          const done = () => { clearTimeout(timer); this.off('update-idle', done); resolve(); };
          const timer = setTimeout(done, Math.min(UPDATE_BUSY_WAIT_SLICE_MS, remaining));   // wait: 自動確認の終わりか短い期限
          this.on('update-idle', done);
        });
      }
      if (this.busy) throw new Error(t('update.busy'));
    }
    this.busy = true;
    this.busyDrainable = automatic && action === 'check';
    try {
      if (action === 'dismiss') { this.patch({ notice: false }); return this.snapshot(); }
      if (action === 'preferences') {
        // autoCheck / autoDownload が来ても（前の版の画面）形は見ずに捨てる
        if (!KINDS.includes(value?.channel)) throw new Error(t('update.invalidSettings'));
        if (['downloading', 'installing'].includes(this.state.phase)) throw new Error(t('update.busy'));
        const channelChanged = this.state.channel !== value.channel;
        const previous = this.snapshot();
        Object.assign(this.state, { channel: value.channel });
        try { await this.save(); } catch (e) { this.state = previous; throw e; }
        this.applyChannel();
        if (channelChanged) this.patch({ phase: this.enabled ? 'idle' : 'unavailable', target: null, notes: '', releases: [], error: null });
        else this.patch({});
      } else {
        if (!this.enabled) throw new Error(t('update.unavailable'));
        if (action === 'check' || action === 'prepare') {
          // ダウンロード済みでも確認は続ける。その後に出た新しい版を見逃さないため。
          // 確認に失敗しても、準備済みの更新はそのまま適用できる
          const ready = this.state.phase === 'downloaded' ? this.state.target : null;
          this.lastAttempt = Date.now();
          if (!ready) this.patch({ phase: 'checking', error: null });
          this.recheck = ready;
          try {
            const prepared = await this.prepareCheck();
            this.authenticated = prepared?.authenticated === true;
            const found = this.bridge ? await this.bridge.check(prepared, { allowPrerelease: this.updater.allowPrerelease === true, alpha: this.updater.channel === 'alpha' }) : null;
            const offer = found?.blocked ? null : found;
            // 橋が別の製品 id の版を見つけたが、入れ先に管理者権限が要る: 入れ替えもダウンロードもせず、DMG の案内を状態に出して止める。
            // electron-updater には確認させない（latest-mac.yml が N+1 を指す運用でも、Squirrel.Mac に id の違う版を渡さない）。
            // 準備済みの橋の版があるときは、その状態を上書きしない（入れ替えの直前に、橋がもう一度止める）
            if (found?.blocked) {
              if (!ready) {
                this.offer = null;
                this.patch({ phase: 'error', target: found.version, notes: '', releases: [], progress: null, error: updateError({ bridgeStep: 'admin', version: found.version, guidanceUrl: found.guidanceUrl }, this.authenticated) });
              }
            }
            // 橋に入るときは electron-updater に確認させない（同じ版を二重に見つけない）。入らなければ今までどおり
            else if (offer) this.offerBridge(offer, ready);
            // 準備済みの橋の版は、今回の確認で配布先が取れなくても（offer が null）手放さない。手放すと electron-updater で入れる道に落ちてしまう。
            // この間は electron-updater にも確認させない（準備済みの状態を上書きされないため）
            else if (!(ready && this.offer?.version === ready)) {
              this.offer = null;
              await this.updater.checkForUpdates();
            }
          } catch (e) {
            if (ready && this.state.phase === 'downloaded') return this.snapshot();
            throw e;
          } finally { this.recheck = null; }
          this.patch({ lastChecked: new Date().toISOString() });
          if (this.state.phase === 'available') await this.download();
        } else if (action === 'download') {
          if (this.state.phase !== 'available') throw new Error(t('update.checkFirst'));
          await this.download();
        } else if (action === 'install') {
          if (this.state.phase !== 'downloaded') throw new Error(t('update.notDownloaded'));
          this.patch({ phase: 'installing', error: null });
          try { await this.install(value); }
          catch (e) { this.patch({ phase: 'downloaded', error: e.message }); throw e; }
        } else throw new Error(t('update.unknownAction'));
      }
      return this.snapshot();
    } catch (e) {
      if (action !== 'preferences' && ['checking', 'downloading', 'error'].includes(this.state.phase)) this.patch({ phase: 'error', error: updateError(e, this.authenticated) });
      throw e;
    } finally { this.busy = false; this.busyDrainable = false; this.emit('update-idle'); }
  }
  /** 橋の版を見つけた。準備済み（ready）の版と同じなら、その状態のまま置く（electron-updater の recheck と同じ） */
  offerBridge(offer, ready) {
    this.offer = offer;
    if (ready === offer.version) return;
    this.patch({ phase: 'available', target: offer.version, notes: '', releases: [], progress: null, error: null });
  }
  /** 準備済みの更新が橋のものか（main の installUpdate が、electron-updater でなく橋で入れ替えるかを決める） */
  get bridged() { return Boolean(this.offer) && ['downloaded', 'installing'].includes(this.state.phase) && this.offer.version === this.state.target; }
  async download() {
    this.patch({ phase: 'downloading', progress: 0 });
    if (!this.offer) { await this.updater.downloadUpdate(); return; }
    await this.bridge.download(this.offer, percent => this.patch({ phase: 'downloading', progress: percent }));
    this.patch({ phase: 'downloaded', progress: 100, error: null });
  }
}
// authenticated: この確認でトークンを付けたか。認証なしの 403/429 はレート制限（1 IP で 1 時間 60 回）
function updateError(error, authenticated = false) {
  // 橋: 取る段階の失敗は回線の問題として再試行を勧める。確かめ・展開で落ちたら、DMG から入れ直す案内（今の版は何も変わっていない）
  if (error?.bridgeStep === 'admin') return t('update.bridgeAdmin', { version: error.version ?? '', url: error.guidanceUrl ?? '' });
  if (error?.bridgeStep && error.bridgeStep !== 'download') return t('update.bridgeFailed', { url: error.guidanceUrl ?? '' });
  const status = error?.statusCode;
  if (authenticated && [401, 403].includes(status)) return t('update.authFailed');
  if (status === 429 || (!authenticated && status === 403)) return authenticated ? t('update.rateLimitedAuth') : t('update.rateLimited');
  if (['ERR_UPDATER_INVALID_SIGNATURE', 'ERR_CHECKSUM_MISMATCH', 'ERR_UPDATER_NO_CHECKSUM'].includes(error?.code)) return t('update.verifyFailed');
  return t('update.networkFailed');
}
// 途中の版のノート（update-auth.cjs の notesBetween）。形の合うものだけを通し、件数・題・本文の長さを切る（一覧の 1 ページ = 100 件）
const RELEASES_LIMIT = 100, VERSION_LIMIT = 64, DATE_LIMIT = 32, TITLE_LIMIT = 200, BODY_LIMIT = 4000, BODIES_LIMIT = 100000;
function releaseList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  let total = 0;
  for (const r of list) {
    if (!r || typeof r.version !== 'string' || typeof r.body !== 'string') continue;
    if (out.length >= RELEASES_LIMIT) break;
    const body = r.body.slice(0, BODY_LIMIT);
    total += body.length;
    if (total > BODIES_LIMIT) break;
    out.push({ version: r.version.slice(0, VERSION_LIMIT), date: String(r.date ?? '').slice(0, DATE_LIMIT), title: String(r.title ?? '').slice(0, TITLE_LIMIT), body });
  }
  return out;
}
function notesText(notes) {
  return (typeof notes === 'string' ? notes : Array.isArray(notes) ? notes.map(n => `${n.version}\n${n.note || ''}`).join('\n\n') : '').slice(0, 30000);
}
module.exports = { Updates, notesText, isStoreBuild, updaterEnabled, releaseList, defaultChannel };
