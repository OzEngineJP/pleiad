// playwright-cli run-code --filename=tests/browser/composer-loading.cjs
// 入力欄の待ち（docs/design-system.md「入力欄の待ち」）。
// fake バックエンドを別ポート・別のデータ置き場で立て、最初の案内を済ませてから流す（docs/dev-verification.md「fake で画面を出す」）。
// fake は即座に答えるので、ページ上で WebSocket.prototype.send を包んでコマンドを遅らせる・失敗させる。
// 撮った画面は temporary/composer-loading-shots/ に置く（playwright-cli を起動した作業ディレクトリからの相対）。
async page => {
  const shots = 'temporary/composer-loading-shots';
  await page.addInitScript(() => {
    const hold = window.__hold = { delay: {}, fail: new Set(), log: [], finished: new Set(), emptyChecks: new Set() };
    const observed = new WeakSet();
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      let m = null;
      try { m = JSON.parse(data); } catch {}
      if (m?.kind !== 'command') return send.call(this, data);
      if (!observed.has(this)) {
        observed.add(this);
        this.addEventListener('message', ({ data }) => {
          const m = JSON.parse(data);
          if (m.event?.type === 'turnEnd') hold.finished.add(m.event.sessionId);
        });
      }
      hold.log.push({ command: m.command, args: m.args, at: Date.now() });
      if (m.command === 'watchSession' && m.args.checkEmpty) {
        const confirm = ({ data }) => {
          const reply = JSON.parse(data);
          if (reply.kind !== 'response' || reply.id !== m.id) return;
          this.removeEventListener('message', confirm);
          if (reply.ok) hold.emptyChecks.add(m.args.sessionId);
        };
        this.addEventListener('message', confirm);
      }
      if (m.command === 'sendMessage' && hold.holdResponse) {
        hold.holdResponse = false;
        const onmessage = this.onmessage;
        this.onmessage = event => {
          if (JSON.parse(event.data).id !== m.id) return onmessage.call(this, event);
          this.onmessage = onmessage;
          hold.release = () => onmessage.call(this, event);
        };
      }
      const ms = m.command === 'watchSession' && m.args.checkEmpty ? hold.emptyWatchDelay : hold.delay[m.command];
      if (hold.fail.delete(m.command)) {
        setTimeout(() => this.onmessage?.({ data: JSON.stringify({ kind: 'response', id: m.id, ok: false, error: 'forced failure' }) }), ms);
        return;
      }
      if (ms) { setTimeout(() => send.call(this, data), ms); return; }
      return send.call(this, data);
    };
  });
  const checks = [];
  const check = (label, ok, detail = '') => { checks.push(`${ok ? 'OK' : 'NG'} ${label}${detail ? ` — ${detail}` : ''}`); if (!ok) throw Error(`${label} ${detail}`); };
  const ui = () => page.evaluate(() => {
    const p = document.querySelector('#prompt'), box = document.querySelector('#cbox'), send = document.querySelector('#send'), note = document.querySelector('#composerNote');
    return { value: p.value, readOnly: p.readOnly, disabled: p.disabled, busy: box.getAttribute('aria-busy'), wait: box.dataset.wait ?? null,
      busyText: document.querySelector('#composerBusyText').textContent, busyShown: !document.querySelector('#composerBusy').hidden,
      sendDisabled: send.disabled, sendTitle: send.title, sendWait: send.classList.contains('wait'), note: note.hidden ? null : note.textContent };
  });

  // ---- 初めて接続するまで（接続を保留する）
  await page.locator('#prompt').fill('echo:読み込み確認');
  await page.locator('#prompt').press('Control+Enter');
  await page.locator('#thread .m.ai').first().waitFor();
  const seed = await page.locator('.row.sel').getAttribute('data-session');
  // 一覧の取得より先に会話が復元されるため、接続そのものを保留する。
  let connect;
  const connectionGate = new Promise(resolve => { connect = resolve; });
  await page.routeWebSocket(/\/ws/, async socket => { await connectionGate; socket.connectToServer(); });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#cbox').dataset.wait === 'connect');
  let s = await ui();
  check('初めての接続: readonly + aria-busy・「接続しています…」・送信は押せない', s.readOnly && !s.disabled && s.busy === 'true' && s.busyShown && s.busyText === '接続しています…' && s.sendDisabled, JSON.stringify(s));
  await page.locator('#prompt').press('a');
  check('初めての接続: 打鍵を受け付けない', (await ui()).value === '');
  await page.screenshot({ path: `${shots}/1-connecting.png` });
  connect();
  await page.waitForFunction(() => !document.querySelector('#cbox').hasAttribute('aria-busy'), null, { timeout: 10000 });
  await page.locator('.row[data-session]').first().waitFor();
  await page.evaluate(() => { const c = document.getElementById('closeOnboarding'); if (c && c.offsetParent) c.click(); });
  // The startup flow can create an empty chat before the test opens its seeded chat.
  await page.waitForFunction(() => {
    const { log, emptyChecks } = window.__hold;
    if (!log.some(entry => entry.command === 'newSession')) return true;
    return emptyChecks.has(document.querySelector('.row.sel')?.dataset.session);
  });
  await page.locator(`.row[data-session="${seed}"]`).click();
  await page.locator('#thread .m.user').first().waitFor();

  // ---- ＋ の直後から打つ（新規作成と空の履歴かどうかの確認をそれぞれ 700ms 遅らせる）
  await page.evaluate(() => { window.__hold.delay.newSession = 700; window.__hold.emptyWatchDelay = 700; window.__hold.log.length = 0; });
  const before = await page.evaluate(() => [...document.querySelectorAll('.row[data-session]')].map(r => r.dataset.session));
  await page.locator('#newSession').click();
  await page.locator('#prompt').pressSequentially('abc');
  s = await ui();
  check('作成中: 欄は書ける（readonly・disabled・aria-busy なし）', !s.readOnly && !s.disabled && !s.busy, JSON.stringify(s));
  await page.screenshot({ path: `${shots}/2-typing-while-creating.png` });
  await page.waitForFunction(() => window.__hold.log.some(l => l.command === 'watchSession' && l.args.checkEmpty));
  await page.locator('#prompt').pressSequentially('defghi');
  await page.waitForFunction(ids => { const sel = document.querySelector('.row.sel')?.dataset.session; return sel && !ids.includes(sel) && !sel.startsWith('pending-'); }, before, { timeout: 10000 });
  await page.waitForTimeout(900);
  s = await ui();
  check('作成後: ＋ の直後から打った字が全部残る', s.value === 'abcdefghi', JSON.stringify(s));
  const created = await page.evaluate(() => document.querySelector('.row.sel').dataset.session);
  const drafts = new Map(await page.evaluate(() => JSON.parse(localStorage.getItem('pleiad-drafts-v1') ?? '[]')));
  check('作成後: 作った会話の下書きとして保存・"" の仮置きは無い', drafts.get(created)?.text === 'abcdefghi' && !drafts.has(''), JSON.stringify([...drafts]));
  const rereads = await page.evaluate(() => {
    window.__hold.emptyWatchDelay = 0;
    const log = window.__hold.log;
    return log.slice(log.findIndex(l => l.command === 'newSession'))
      .filter(l => ['listSessions', 'loadSession', 'listMessages'].includes(l.command));
  });
  check('空の会話の作成後: 一覧・履歴・送信待ちの読み直しが無い', rereads.length === 0, JSON.stringify(rereads));
  await page.screenshot({ path: `${shots}/3-created-text-kept.png` });

  // ---- 作成中に送信（newSession を 1.5 秒遅らせる）→ 予約 → できしだい送る
  await page.evaluate(() => Object.assign(window.__hold.delay, { newSession: 1500, listSessions: 0, loadSession: 0 }));
  await page.locator('#newSession').click();
  await page.locator('#prompt').pressSequentially('echo:queued-hello');
  await page.locator('#send').click();
  const pendingRow = (text) => page.locator('#thread .mw[data-message-id]').filter({ hasText: text });
  await pendingRow('echo:queued-hello').locator('.outbox-status').filter({ hasText: '送信中' }).waitFor();
  s = await ui();
  check('作成中の送信: 押した瞬間に欄は空・書ける。入力欄の上に「送信中」も弧も出さず、会話の中の吹き出しの下に「送信中」', !s.readOnly && !s.disabled && s.value === ''
    && s.note === null && !s.sendWait, JSON.stringify(s));
  await page.screenshot({ path: `${shots}/4-queued-send.png` });
  await page.waitForFunction(() => window.__hold.log.some(l => l.command === 'sendMessage' && /queued-hello/.test(l.args.prompt)), null, { timeout: 10000 });
  const sent = await page.evaluate(() => window.__hold.log.find(l => l.command === 'sendMessage' && /queued-hello/.test(l.args.prompt)).args.sessionId);
  const selNow = await page.evaluate(() => document.querySelector('.row.sel')?.dataset.session);
  check('作成中の送信: できしだい作った会話へ送る', sent && sent === selNow, `${sent} / ${selNow}`);
  await page.waitForFunction(() => !document.querySelector('#prompt').readOnly);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${shots}/5-queued-sent.png` });

  // Keep the real server acknowledgement behind a gate while switching A → B → A → B.
  await page.evaluate(() => { window.__hold.holdResponse = true; });
  await page.locator('#prompt').pressSequentially('echo:switch-receipt');
  await page.locator('#send').click();
  await page.waitForFunction(() => typeof window.__hold.release === 'function');
  const row = id => page.locator(`.row[data-session="${id}"]`);
  const ready = () => page.waitForFunction(() => !document.querySelector('#prompt').readOnly);
  await row(created).click();
  await ready();
  check('受付待ちに B を開いても本文が残る', (await ui()).value === 'abcdefghi');
  const settings = () => page.evaluate(() => {
    const chip = document.querySelector('#modelChip');
    return JSON.stringify([chip?.dataset.value, chip?.dataset.mode, document.querySelector('#cwdChip')?.textContent]);
  });
  const settingsB = await settings();
  await row(sent).click();
  await ready();
  // The delivery event may already have arrived while the response is held.
  await page.locator('#thread .m.user').filter({ hasText: 'echo:switch-receipt' }).waitFor();
  await row(created).click();
  await ready();
  await page.evaluate(() => window.__hold.release());
  check('受付の応答が返っても B の本文と設定が残る', (await ui()).value === 'abcdefghi' && await settings() === settingsB);
  const sends = await page.evaluate(() => window.__hold.log.filter(l => l.command === 'sendMessage' && l.args.prompt === 'echo:switch-receipt'));
  check('A に一度だけ送る', sends.length === 1 && sends[0].args.sessionId === sent);
  await row(sent).click();
  await ready();
  await page.waitForFunction(() => document.querySelector('#prompt').value === '');
  const delivered = page.locator('.m.user').filter({ hasText: 'echo:switch-receipt' });
  await delivered.first().waitFor();
  check('A の会話にユーザーの発言が一件だけ残る', await delivered.count() === 1);

  // ---- 別の会話を開く（loadSession を 1.5 秒遅らせる）
  await page.evaluate(() => Object.assign(window.__hold.delay, { newSession: 0, loadSession: 1500 }));
  const other = page.locator('.row[data-session]:not(.sel)').first();
  await other.click();
  await page.locator('#historyWait [role="status"]').waitFor();
  s = await ui();
  check('会話を開く: 履歴に骨組みが出て、入力できる。送信は押せない', !s.readOnly && !s.disabled && !s.busy && s.sendDisabled, JSON.stringify(s));
  const valueBefore = s.value;
  await page.locator('#prompt').press('z');
  check('会話を開く: 打鍵を受け付ける', (await ui()).value !== valueBefore);
  const typed = (await ui()).value;
  await page.screenshot({ path: `${shots}/6-opening-session.png` });
  await page.locator('#cbox').screenshot({ path: `${shots}/6b-opening-composer.png` });
  await page.waitForFunction(() => !document.querySelector('#send').disabled, null, { timeout: 10000 });
  s = await ui();
  check('会話を開く: 履歴が届いても入力が残る', !s.readOnly && !s.sendDisabled && s.value === typed, JSON.stringify(s));

  // ---- 読み込みの失敗 → もう一度読む
  await page.evaluate(() => { window.__hold.delay.loadSession = 400; window.__hold.fail.add('loadSession'); });
  await page.locator('.row[data-session]:not(.sel)').first().click();
  await page.waitForFunction(() => !document.querySelector('#composerNote').hidden, null, { timeout: 10000 });
  s = await ui();
  check('失敗: 欄は書ける・欄の上に理由と「もう一度読む」・送信は押せず title に理由', !s.readOnly && !s.disabled && !s.busy && s.note.includes('もう一度読む')
    && s.sendDisabled && s.sendTitle.includes('履歴を読み込めていない'), JSON.stringify(s));
  await page.locator('#prompt').focus();
  await page.keyboard.press('End');
  await page.locator('#prompt').pressSequentially(' typed-after-fail');
  const valFail = (await ui()).value;
  check('失敗: 書ける', valFail.endsWith('typed-after-fail'), `got: "${valFail}"`);
  await page.screenshot({ path: `${shots}/7-load-failed.png` });
  await page.locator('#composerNote button').click();
  await page.waitForFunction(() => document.querySelector('#composerNote').hidden && !document.querySelector('#send').disabled, null, { timeout: 10000 });
  s = await ui();
  check('もう一度読む: 読めたら書けて送れる。失敗の後に書いた字は残る', !s.readOnly && !s.sendDisabled && s.value.endsWith('typed-after-fail'), JSON.stringify(s));
  await page.screenshot({ path: `${shots}/8-retried.png` });

  // ---- 作成中に作業場所を選ぶ（newSession を 1.5 秒遅らせる）
  await page.evaluate(() => Object.assign(window.__hold.delay, { newSession: 1500, listSessions: 0, loadSession: 0 }));
  // 試験サーバーが指定しないときも、同じ試験で作った画面記録の下に選択先を用意する。
  const testFolder = async key => {
    const supplied = await page.evaluate(k => localStorage.getItem('ply-test-folder-' + k), key);
    if (supplied) return supplied;
    const { resolve } = await import('node:path');
    const { mkdir } = await import('node:fs/promises');
    const dir = resolve(shots, 'folder-' + key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const folderA = await testFolder('a');
  const currentPlace = await page.locator('#cwdChip .v').textContent();
  const host = currentPlace.slice(0, currentPlace.lastIndexOf(' / '));
  check('作業場所にホスト名がある', currentPlace.includes(' / ') && host.length > 0);
  const nameA = host + ' / ' + folderA.split(/[\\/]/).at(-1);
  const folderChip = name => page.waitForFunction(value => document.querySelector('#cwdChip .v')?.textContent === value, name);
  await page.locator('#newSession').click();
  await page.locator('#cwdChip').click();
  await page.locator('#cwdPop .cpath').fill(folderA);
  await page.locator('#cwdPop .cpath').press('Enter');
  await folderChip(nameA);
  const chipDuringA = await page.evaluate(() => document.querySelector('#cwdChip .v')?.textContent);
  check('作成中: チップに選んだ作業場所が出る', chipDuringA === nameA, chipDuringA);
  await page.screenshot({ path: `${shots}/9-pick-cwd-during.png` });

  // 作成が終わるまで待つ
  await page.waitForFunction(() => {
    const sel = document.querySelector('.row.sel')?.dataset.session;
    return sel && !sel.startsWith('pending-');
  }, null, { timeout: 10000 });
  await page.waitForTimeout(600);
  const chipAfterA = await page.evaluate(() => document.querySelector('#cwdChip .v')?.textContent);
  check('作成後: チップがホームに戻らず選んだ場所のまま', chipAfterA === nameA, chipAfterA);
  await page.screenshot({ path: `${shots}/10-created-cwd-kept.png` });

  // 送信して sendMessage の cwd を確かめる
  await page.locator('#prompt').fill('echo:hello-pick-during');
  await page.locator('#send').click();
  await page.waitForFunction(() => window.__hold.log.some(l => l.command === 'sendMessage' && /hello-pick-during/.test(l.args?.prompt)), null, { timeout: 10000 });
  const sendCmdA = await page.evaluate(() => window.__hold.log.find(l => l.command === 'sendMessage' && /hello-pick-during/.test(l.args?.prompt)));
  const createdIdA = sendCmdA.args.sessionId;
  check('作成後に送信: sendMessage の cwd が選んだ場所', sendCmdA?.args?.settings?.cwd === folderA, JSON.stringify(sendCmdA?.args));

  // サーバーで実際に走った cwd を確かめる
  await page.waitForFunction(id => window.__hold.finished.has(id), createdIdA, { timeout: 10000 });
  const serverRowA = await page.evaluate((id) => new Promise(resolve => {
    const loc = window.location;
    const ws = new WebSocket(`${loc.protocol === 'https:' ? 'wss:' : 'ws:'}//${loc.host}/ws${loc.search}`);
    const send = WebSocket.prototype.send;
    ws.onopen = () => send.call(ws, JSON.stringify({ kind: 'command', command: 'listSessions', id: 9991, args: {} }));
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.kind === 'response' && m.id === 9991) {
          const list = m.result?.sessions ?? m.result ?? [];
          const row = (Array.isArray(list) ? list : []).find(s => (s.id ?? s.sessionId) === id);
          resolve(row ? { cwd: row.cwd } : null);
          ws.close();
        }
      } catch {}
    };
    setTimeout(() => resolve(null), 5000);
  }), createdIdA);
  check('サーバーで走った cwd が選んだ場所', serverRowA?.cwd === folderA, JSON.stringify(serverRowA));

  // ---- 作成中に作業場所を選び、送信も予約する
  await page.evaluate(() => Object.assign(window.__hold.delay, { newSession: 1500, listSessions: 0, loadSession: 0 }));
  const folderB = await testFolder('b');
  const nameB = host + ' / ' + folderB.split(/[\\/]/).at(-1);
  await page.locator('#newSession').click();
  await page.locator('#cwdChip').click();
  await page.locator('#cwdPop .cpath').fill(folderB);
  await page.locator('#cwdPop .cpath').press('Enter');
  await folderChip(nameB);
  await page.locator('#prompt').fill('echo:hello-queued-cwd');
  await page.locator('#send').click();
  await pendingRow('echo:hello-queued-cwd').locator('.outbox-status').filter({ hasText: '送信中' }).waitFor();
  check('作成中の送信: 吹き出しの下に「送信中」（入力欄の上には出さない）', (await ui()).note === null);

  await page.waitForFunction(() => window.__hold.log.some(l => l.command === 'sendMessage' && /hello-queued-cwd/.test(l.args?.prompt)), null, { timeout: 10000 });
  const sendCmdB = await page.evaluate(() => window.__hold.log.find(l => l.command === 'sendMessage' && /hello-queued-cwd/.test(l.args?.prompt)));
  check('送信予約: sendMessage の cwd が選んだ場所', sendCmdB?.args?.settings?.cwd === folderB, JSON.stringify(sendCmdB?.args));
  const createdIdB = sendCmdB.args.sessionId;
  await page.waitForFunction(id => window.__hold.finished.has(id), createdIdB, { timeout: 10000 });

  const serverRowB = await page.evaluate((id) => new Promise(resolve => {
    const loc = window.location;
    const ws = new WebSocket(`${loc.protocol === 'https:' ? 'wss:' : 'ws:'}//${loc.host}/ws${loc.search}`);
    const send = WebSocket.prototype.send;
    ws.onopen = () => send.call(ws, JSON.stringify({ kind: 'command', command: 'listSessions', id: 9992, args: {} }));
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m.kind === 'response' && m.id === 9992) {
          const list = m.result?.sessions ?? m.result ?? [];
          const row = (Array.isArray(list) ? list : []).find(s => (s.id ?? s.sessionId) === id);
          resolve(row ? { cwd: row.cwd } : null);
          ws.close();
        }
      } catch {}
    };
    setTimeout(() => resolve(null), 5000);
  }), createdIdB);
  check('予約送信: サーバーで走った cwd が選んだ場所', serverRowB?.cwd === folderB, JSON.stringify(serverRowB));

  // ---- 正式 ID に切り替えた後、空の履歴かどうかを確認している間にモデル・承認モード・作業場所を選ぶ。
  // 以前は、チップがその間の選択を会話に渡さず、できた会話の値（サーバーの値・既定）に戻った
  const folderC = folderA;
  const chips = () => page.evaluate(() => ({
    cwd: document.querySelector('#cwdChip .v')?.textContent, model: document.querySelector('#modelChip')?.dataset.value,
    mode: document.querySelector('#modelChip')?.dataset.mode,
  }));
  // 基準: モデルは smart・承認モードは default・作業場所は folder-A 以外にしておく（選んだ値が変化として見える）
  await page.evaluate(() => Object.assign(window.__hold.delay, { newSession: 0, listSessions: 0, loadSession: 0 }));
  await page.locator('#newSession').click();
  await page.waitForFunction(() => { const sel = document.querySelector('.row.sel')?.dataset.session; return sel && !sel.startsWith('pending-'); }, null, { timeout: 10000 });
  await page.waitForTimeout(500);
  const base = await chips();
  check('基準: 作成中に選ぶ前のチップは smart / default / folder-A 以外', base.model === '' && base.mode === 'default' && base.cwd !== nameA, JSON.stringify(base));

  await page.evaluate(() => { window.__hold.delay.newSession = 300; window.__hold.emptyWatchDelay = 3000; window.__hold.log.length = 0; window.__samples = []; });
  const beforeRows = await page.evaluate(() => [...document.querySelectorAll('.row[data-session]')].map(r => r.dataset.session));
  await page.locator('#newSession').click();
  await page.waitForFunction(() => window.__hold.log.some(l => l.command === 'watchSession' && l.args.checkEmpty), null, { timeout: 10000 });
  await page.evaluate(() => {
    const read = () => ({ cwd: document.querySelector('#cwdChip .v')?.textContent, model: document.querySelector('#modelChip')?.dataset.value, mode: document.querySelector('#modelChip')?.dataset.mode });
    window.__sampler = setInterval(() => window.__samples.push({ t: Date.now(), ...read() }), 40);
  });
  await page.locator('#modelChip').click();
  await page.locator('#modelPop [data-key="nav:model"]').click();
  await page.locator('#modelPop [data-key="model:fast"]').click();
  if (await page.locator('#modelChip[aria-expanded="true"]').count()) await page.locator('#modelChip').click();
  await page.locator('#modelPop').waitFor({ state: 'hidden' });
  // 承認モードはモデルの面の最後の行。2 段目の一覧で選んでいない行を 1 つ押す
  await page.locator('#modelChip').click();
  await page.locator('#modelPop [data-key="nav:mode"]').click();
  await page.locator('#modelPop [data-key^="mode:"][aria-selected="false"]').first().click();
  if (await page.locator('#modelChip[aria-expanded="true"]').count()) await page.locator('#modelChip').click();
  await page.locator('#modelPop').waitFor({ state: 'hidden' });
  await page.locator('#cwdChip').click();
  await page.locator('#cwdPop .cpath').fill(folderC);
  await page.locator('#cwdPop .cpath').press('Enter');
  await folderChip(nameA);
  const picked = await chips();
  const tPicked = await page.evaluate(() => Date.now());
  check('空の履歴かどうかを確認中に選んだ値がチップに出る', picked.model === 'fast' && picked.mode !== 'default' && picked.cwd === nameA, JSON.stringify(picked));
  await page.waitForFunction(ids => {
    const sel = document.querySelector('.row.sel')?.dataset.session;
    const watch = window.__hold.log.find(l => l.command === 'watchSession' && l.args.checkEmpty);
    return sel && !ids.includes(sel) && watch && Date.now() - watch.at >= window.__hold.emptyWatchDelay;
  }, beforeRows, { timeout: 15000 });
  await page.waitForTimeout(500);
  const settled = await chips();
  const flicker = await page.evaluate(({ t, want }) => { clearInterval(window.__sampler); return window.__samples.filter(x => x.t >= t && (x.model !== want.model || x.mode !== want.mode || x.cwd !== want.cwd)); }, { t: tPicked, want: picked });
  check('空の履歴かどうかを確認した後も、選んだ値のまま（モデル・承認モード・作業場所）', settled.model === picked.model && settled.mode === picked.mode && settled.cwd === picked.cwd, JSON.stringify(settled));
  check('その間、チップが一瞬も戻らない', flicker.length === 0, JSON.stringify(flicker.slice(0, 3)));
  const createdId = await page.evaluate(() => document.querySelector('.row.sel').dataset.session);
  const sentCmds = await page.evaluate(() => window.__hold.log.filter(l => ['setTurnSettings', 'setMode', 'setPref'].includes(l.command)).map(l => ({ command: l.command, args: l.args })));
  check('できた会話へモデル・承認モード・作業場所が渡る', sentCmds.some(c => c.command === 'setTurnSettings' && c.args.sessionId === createdId && c.args.model === 'fast')
    && sentCmds.some(c => c.args.sessionId === createdId && c.args.mode === (picked.mode)) && sentCmds.some(c => c.command === 'setTurnSettings' && c.args.sessionId === createdId && c.args.cwd === folderC), JSON.stringify(sentCmds));
  check('承認モードで既定のモード（setPref）を書き換えない', !sentCmds.some(c => c.command === 'setPref'), JSON.stringify(sentCmds));
  await page.screenshot({ path: `${shots}/11-settings-during-creation.png` });

  return { passed: true, checks };
}
