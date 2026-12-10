// playwright-cli -s=sidebar-create run-code --filename=tests/browser/sidebar-create.cjs
// 実データと分離したサーバー（PLEIAD_BACKENDS=fake・別ポート・使い捨ての置き場。ポート 7434・トークン sidebar-create）を開いてから実行する。
// 脇の作る入口（web/channels/sidebar.mjs・web/side.mjs・web/client.mjs）:
//   「チャンネル ＋」の ＋ で名前の欄が出て、Enter で本物の channels.create が作り、木に出てそのチャンネルが開く・同じ名前は欄の下に理由が出て字が残る・Esc で閉じて ＋ へ戻る・
//   見出しを押すか Enter で一覧を開閉し、末尾の追加行からも作る。
//   チャットの一覧の先頭と Ctrl+Shift+O（macOS は ⌘⇧O）から新しく始める。bot の面では近道でチャットの面へ移る。
//   どちらも絞り込みの条件（エージェントが 1 つ・状態・作業場所）を newSession に引き継ぐ・入力中の字（IME の変換中）では始めない。
async page => {
  const URL = 'http://127.0.0.1:7434/?token=sidebar-create';
  // 画面を撮るときだけ、撮影の置き場（絶対パス）を書く。書かなければ撮らない
  const SHOTS = 'C:/path/to/shots';
  const shot = async name => { if (!SHOTS.startsWith('C:/path/to/')) await page.screenshot({ path: `${SHOTS}/sidebar-create-${name}.png` }); };
  const results = [];
  const check = (ok, label) => { if (!ok) throw Error(`${label} （直前に通った項目: ${results.at(-1) ?? '無し'}）`); results.push(label); };

  // ---- 準備: 送ったコマンドを window.__sent に写す（中身はそのままサーバーへ届く）。ready の homeDir も覚える
  await page.addInitScript(() => {
    if (window.__scWrapped) return;
    window.__scWrapped = true;
    window.__sent = [];
    window.__answered = new Set();
    // ready は最初の送信より前に届くので、つないだ時点で聞き始める
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(...a) {
        super(...a);
        this.addEventListener('message', (e) => { try { const m = JSON.parse(e.data); if (m.kind === 'ready') window.__homeDir = m.homeDir; if (m.kind === 'response') window.__answered.add(m.id); } catch { /* 無視 */ } });
      }
    };
    const send = Native.prototype.send;
    Native.prototype.send = function (data) {
      try { const m = JSON.parse(data); if (m.kind === 'command') window.__sent.push({ id: m.id, command: m.command, args: m.args }); } catch { /* 文字列でない */ }
      return send.call(this, data);
    };
  });
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(URL);
  await page.evaluate(() => { localStorage.removeItem('pleiad-side'); localStorage.removeItem('pleiad-side-routines-open'); });
  await page.reload();
  await page.locator('#onboardingDismiss').click({ timeout: 2000 }).catch(() => {});
  await page.locator('#backToChat').click({ timeout: 1000 }).catch(() => {});
  // 「チャンネル ＋」は bot の面、新しいチャットの ＋ はチャットの面にある
  const face = async which => {
    const selector = which === 'bot' ? '#faceChannels' : '#faceChats';
    await page.locator(selector).click();
    await page.locator(`${selector}[aria-pressed="true"]`).waitFor({ state: 'attached' });
  };
  await face('bot');
  const label = page.locator('#groups [data-key="section:channels"]');
  await label.waitFor();
  const sent = command => page.evaluate(c => window.__sent.filter(m => m.command === c || m.args?.op === c), command);

  // ---- チャンネルを作る: ＋ → 名前 → Enter
  const add = label.locator('.cs-add');
  check(await add.evaluate(n => getComputedStyle(n).opacity) === '1', '「チャンネル ＋」の ＋ は触れなくても見える');
  await add.click();
  const input = page.locator('#groups .cs-new-input');
  await input.waitFor();
  check(await input.evaluate(n => n === document.activeElement), '＋ を押すと名前の欄が出て、字を打てる');
  await shot('01-field');
  const name = 'plan' + String(Date.now()).slice(-5);
  await input.fill(name);
  await input.press('Enter');
  const heading = page.locator('#groups .thread-channel > .grp-head .chsec-name', { hasText: name });
  await heading.waitFor();
  check((await sent('channels.create')).some(m => m.args.args?.name === name), 'Enter で channels.create に名前を渡す');
  check(await page.locator('#groups .cs-new').count() === 0, '作ると欄は閉じる');
  await page.waitForFunction(n => document.querySelector('.channels-view .top h2')?.textContent.includes(n), name);
  const channelHead = heading.locator('xpath=..');
  check(await channelHead.locator('.chsec-chev, .fam-chev').count() === 0
    && await heading.locator('xpath=../..').locator('.channel-archive-head, .row[data-thread]').count() === 0
    && await channelHead.getAttribute('aria-expanded') === null,
    'チャンネルは 1 行で、開閉・スレッド・アーカイブの行は無い');
  await shot('02-created');

  const channelKey = await channelHead.getAttribute('data-key');
  const waitForChannelControls = visible => page.waitForFunction(({ key, visible }) => {
    const head = [...document.querySelectorAll('.thread-channel .chsec-head')].find(n => n.dataset.key === key);
    if (!head) return false;
    return getComputedStyle(head.querySelector('.chsec-ic')).opacity === '1'
      && getComputedStyle(head.querySelector('.row-more')).opacity === (visible ? '1' : '0');
  }, { key: channelKey, visible });
  await page.locator('#q').focus();
  await waitForChannelControls(false);
  await channelHead.hover();
  await waitForChannelControls(true);
  await page.mouse.move(900, 400);
  await waitForChannelControls(false);
  await page.locator('#groups').focus();
  for (let i = 0; i < 40; i++) {
    const key = await page.evaluate(() => document.getElementById(document.getElementById('groups').getAttribute('aria-activedescendant'))?.dataset.key);
    if (key === channelKey) break;
    await page.keyboard.press('ArrowDown');
  }
  await waitForChannelControls(true);
  await page.locator('#q').focus();
  await waitForChannelControls(false);
  results.push('チャンネルの ⋮ はホバー中とキーボード操作時だけ見え、# は動かない');

  // ---- 同じ名前: 理由が欄の下に出て、打った字は残る。Esc で閉じて ＋ へ戻る
  await add.click();
  await input.waitFor();
  await input.fill(name);
  await input.press('Enter');
  await page.locator('#groups .cs-new-err').waitFor();
  check(await input.inputValue() === name && (await page.locator('#groups .cs-new-err').textContent()).length > 0, '同じ名前は欄の下に理由が出て、打った字は残る');
  await input.press('Escape');
  check(await page.locator('#groups .cs-new').count() === 0 && await add.evaluate(n => n === document.activeElement), 'Esc で欄が閉じ、＋ へ戻る');

  // ---- 木のキーボード: 「チャンネル」の見出しで Enter
  await page.locator('#groups').focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < 40; i++) {
    const key = await page.evaluate(() => document.getElementById(document.getElementById('groups').getAttribute('aria-activedescendant'))?.dataset.key);
    if (key === 'section:channels') break;
    await page.keyboard.press('ArrowDown');
  }
  check(await page.locator('#groups .is-active').getAttribute('data-key') === 'section:channels', '木の ↓ で「チャンネル」の見出しに来る');
  await page.keyboard.press('Enter');
  check(await label.getAttribute('aria-expanded') === 'false', '見出しで Enter を押すと一覧を畳む');
  await page.keyboard.press('ArrowRight');
  check(await label.getAttribute('aria-expanded') === 'true', '見出しで右矢印を押すと一覧を開く');
  for (let i = 0; i < 40 && await page.locator('#groups .is-active').getAttribute('data-key') !== 'add:channel'; i++) {
    await page.keyboard.press('ArrowDown');
  }
  check(await page.locator('#groups .is-active').getAttribute('data-key') === 'add:channel', '一覧の末尾の「チャンネルを追加」へ移動する');
  await page.keyboard.press('Enter');
  await input.waitFor();
  check(await input.evaluate(n => n === document.activeElement), '「チャンネルを追加」で Enter を押しても名前の欄が出る');
  await input.press('Escape');

  // ---- 新しいチャット: 見出しの ＋ と Ctrl+Shift+O。どちらも絞り込みを引き継ぐ
  await face('chat');
  const newChat = page.locator('#newSession');
  await page.mouse.move(900, 400);
  check(await newChat.isVisible() && await newChat.evaluate(n => Boolean(n.compareDocumentPosition(document.getElementById('groups')) & Node.DOCUMENT_POSITION_FOLLOWING)), '「新規チャット」は一覧の先頭にあり、触れなくても見える');
  check(await page.locator('.filter-mount .notion-filter-trigger').evaluate(n => { const f = n.getBoundingClientRect(), q = document.querySelector('.qbox').getBoundingClientRect(); return f.width > 0 && f.left >= q.left && f.right <= q.right + 1 && f.top >= q.top - 1 && f.bottom <= q.bottom + 1; }), '絞り込みボタンは検索欄の中にある');
  check(await newChat.getAttribute('aria-keyshortcuts') === 'Control+Shift+O' && (await newChat.getAttribute('title')).includes('Ctrl+Shift+O'), '＋ の名前に近道 Ctrl+Shift+O が出る');
  check(await page.locator('#sidebar header #newSession').count() === 0, '頭の行にはもう ＋ が無い');
  const waitNew = async (before) => {
    await page.waitForFunction(n => window.__sent.filter(m => m.command === 'newSession').length > n, before);
    const last = (await sent('newSession')).at(-1).args;
    // 作り終わるまで待つ（作っている間の 2 度目は同じ作成に寄る）
    await page.waitForFunction(() => window.__sent.filter(m => m.command === 'newSession').every(m => window.__answered.has(m.id)));
    return last;
  };

  let before = (await sent('newSession')).length;
  await page.locator('#groups').focus();
  await page.keyboard.press('Control+Shift+O');
  let args = await waitNew(before);
  check(args.status == null && !args.backend, '絞っていなければ Ctrl+Shift+O は条件なしで始める');
  check(await page.locator('#prompt').evaluate(n => n === document.activeElement), '新しい会話の入力欄へ移る');

  // 入力欄で書いている字（IME の変換中）では始めない
  before = (await sent('newSession')).length;
  await page.locator('#prompt').dispatchEvent('keydown', { key: 'O', code: 'KeyO', ctrlKey: true, shiftKey: true, isComposing: true });
  await page.waitForTimeout(400);
  check((await sent('newSession')).length === before, '変換中の Ctrl+Shift+O では始めない');

  // 見出しの文字は一覧を開閉する。打った名前は絞り込みを掛けて外しても残り、欄の中でも Ctrl+Shift+O は効く
  await face('bot');
  await label.waitFor();
  const names = await page.locator('#groups > .side-list > .side-list-head > .grp-name').allTextContents();
  check(names.join('/') === 'ルーティン/チャンネル/Bots', 'ルーティン、チャンネル、Bots の順に並ぶ');
  await label.locator('.grp-name').click();
  check(await label.getAttribute('aria-expanded') === 'false', '見出しの文字を押すと一覧を閉じる');
  await add.click();
  await input.waitFor();
  check(await label.getAttribute('aria-expanded') === 'true' && await input.evaluate(n => n === document.activeElement), '閉じていても見出しの＋で一覧を開き、名前を入力できる');
  await input.fill('draft-x');
  await page.locator('.filter-mount .notion-filter-trigger').click();
  await page.locator('.notion-filter-pop .notion-filter-kind-row', { hasText: 'エージェント' }).click();
  await page.locator('.notion-filter-pop .notion-filter-check-row', { hasText: /fake/i }).click();
  await page.keyboard.press('Escape');
  await page.locator('.filter-mount .notion-filter-chip').first().click();
  await page.locator('.notion-filter-pop .notion-filter-delete').click();
  await input.waitFor();
  check(await input.inputValue() === 'draft-x', '打った名前は、絞り込みを掛けて外しても残る');
  await input.focus();
  before = (await sent('newSession')).length;
  await input.press('Control+Shift+O');
  await waitNew(before);
  check(true, '名前の欄の中でも Ctrl+Shift+O で新しい会話を始める');

  // 絞り込み: エージェント（fake だけ）・状態（進行中）・作業場所
  const home = await page.evaluate(() => window.__homeDir);
  check(typeof home === 'string' && home.length > 0, 'ready の homeDir を受け取る');
  await page.evaluate(h => localStorage.setItem('pleiad-side', JSON.stringify({ filter: { backends: ['fake'], dir: h, status: '進行中' } })), home);
  await page.reload();
  await page.locator('#onboardingDismiss').click({ timeout: 1000 }).catch(() => {});
  await face('chat');
  await page.locator('#newSession').waitFor();
  check(await page.locator('.filter-mount .notion-filter-chip').count() === 3, '絞り込みの札が 3 つ出る');
  check(await page.locator('#groups .cs-sec').count() === 0, '絞っている間はルーティンと「チャンネル ＋」を出さない');
  before = (await sent('newSession')).length;
  await page.locator('#newSession').click();
  args = await waitNew(before);
  check(args.backend === 'fake' && args.status === '進行中' && args.cwd === home, '新規チャットの行は絞り込みのエージェント・状態・作業場所を引き継ぐ');
  before = (await sent('newSession')).length;
  await page.locator('#groups').focus();
  await page.keyboard.press('Control+Shift+O');
  args = await waitNew(before);
  check(args.backend === 'fake' && args.status === '進行中' && args.cwd === home, 'Ctrl+Shift+O も同じく引き継ぐ');
  // bot の面では近道でチャットの面に移って新しいチャットを始める
  await face('bot');
  check(await page.locator('#faceChannels').getAttribute('aria-pressed') === 'true', 'the bot face is shown before the new-chat press');
  before = (await sent('newSession')).length;
  await newChat.waitFor({ state: 'hidden' });
  check(!await newChat.isVisible() && await page.locator('.filter-mount .notion-filter-chip').count() === 3, 'bot の面には新規チャットの行がなく、絞り込みの条件は残る');
  await page.keyboard.press('Control+Shift+O');
  args = await waitNew(before);
  check(await page.locator('#faceChats').getAttribute('aria-pressed') === 'true' && args.backend === 'fake', 'bot の面でも近道でチャット面に移って新規チャットが始まる');
  await shot('03-filtered');
  await page.evaluate(() => localStorage.removeItem('pleiad-side'));

  // ---- 360 幅: 引き出しの脇でも同じ入口があり、横にはみ出さない
  await page.setViewportSize({ width: 360, height: 760 });
  await page.reload();
  await page.locator('#onboardingDismiss').click({ timeout: 1000 }).catch(() => {});
  const drawer = async (opener) => { if (!await page.locator('#sideFace').isVisible()) await page.locator(opener).click(); };
  await drawer('#openSidebar');
  await face('bot');
  await drawer('#chOpenSidebar');
  await label.waitFor({ state: 'visible' });
  check(await page.evaluate(() => { const s = document.getElementById('sidebar'); const f = document.getElementById('sideFace'); return s.scrollWidth <= s.clientWidth + 1 && f.scrollWidth <= f.clientWidth + 1; }), '360 幅でも脇と面の切り替えが横にはみ出さない');
  await shot('04-360');
  return { passed: true, results };
}
