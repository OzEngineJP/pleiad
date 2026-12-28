// 音声入力と添付（実ブラウザー）: 貼る・送り終わる・話す・送る。話した文は添付の行とつながらず、添付は残って送った発言に付く。
// 止め方と貼る順の組み合わせは tests/browser/md-editor-dictation.test.mjs（jsdom）。ここは、偽のマイク・貼り付け・読み出し・IME・送信を通る場面だけ。
// 実行: node tests/browser/voice-dictation-attachments.mjs
//   サーバー・偽のマイク・偽の聞き取り・偽の OpenRouter の準備と環境変数は tests/lib/voice-browser.mjs。
import '../lib/source-read-guard.cjs';
import path from 'node:path';
import { check, startVoiceBrowser, until, writeSpeechWav } from '../lib/voice-browser.mjs';

// 整えの返事を遅らせる時間。停止の後の待ちの間の操作を見る場面だけ 0 でなくする
let polishDelay = 0;
const voice = await startVoiceBrowser({ chat: async (body) => {
  const text = body.messages[1].content.match(/<transcript>\n([\s\S]*)\n<\/transcript>$/)?.[1].replace(/です/g, 'です。') ?? '';
  if (polishDelay) await new Promise((r) => setTimeout(r, polishDelay));
  return text;
} });
const { scratch, setStt, admin, launch, newPage } = voice;
// 2 つの発言（声の高さで見分ける）。1 つ目を聞いた後に添付が届く・貼る、2 つ目で録音が続いていることを見る
const said = [[180, '一つ目です'], [260, '二つ目です']];
const wavSaid = path.join(scratch, 'speech-attach.wav');
writeSpeechWav(wavSaid, said.map(([hz], i) => [1.2 + i * 3, 2.4 + i * 3, hz]), 20);
setStt({ byFreq: said });
let browser;

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** 新しい会話（chat）か、チャンネルの新しいスレッド（thread）を開き、下書き「下書き。」の末尾にキャレットを置く */
async function openField(where, channelId) {
  const { page, context } = await newPage({ on: browser });
  const thread = where === 'thread';
  if (thread) {
    const memo = await admin.cmd('invoke', { op: 'channels.post', args: { channelId, text: '添付と音声入力の場所' } });
    await page.evaluate(([id, threadId]) => { location.hash = `#pleiad/channels/channel/${id}/${threadId}`; }, [channelId, memo.id]);
    await page.locator('#chThread .th-top').waitFor({ timeout: 15000 });
  } else await page.evaluate(() => document.getElementById('newSession').click());
  // ファイルの読み出しを止めて、添付を送っている途中のままにできる
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsDataURL;
    window.__reads = [];
    FileReader.prototype.readAsDataURL = function (blob) {
      if (window.__hold) window.__reads.push(() => read.call(this, blob));
      else read.call(this, blob);
    };
  });
  const field = page.locator(thread ? '#thPrompt' : '#prompt');
  const composer = thread ? '#thComposer' : '#composer';
  const mic = page.locator(`${composer} .dic`);
  const rec = page.locator(`${composer} .dic-rec[aria-pressed=true]`);
  const value = () => field.evaluate((n) => n.value);
  const chips = () => field.evaluate((n) => [...n.querySelectorAll('.md-att')].map((d) => d.dataset.state));
  const state = async () => JSON.stringify({ chips: await chips(), value: await value() });
  const wait = (fn, label) => until(fn, label).catch(async (e) => { throw new Error(`${e.message} ${await state()}`); });
  await field.click();
  await mic.waitFor({ timeout: 10000 });
  await field.fill('下書き。');
  await field.evaluate((n) => n.setSelectionRange(n.value.length, n.value.length));
  return {
    page, context, field, value, chips,
    hold: (on) => page.evaluate((h) => { window.__hold = h; }, on),
    release: () => page.evaluate(() => { window.__hold = false; for (const go of window.__reads.splice(0)) go(); }),
    /** focused は、本物の貼り付けと同じく焦点のある要素へ届ける */
    paste: (name, focused = false) => field.evaluate((n, [name, png, focused]) => {
      const image = name.endsWith('.png');
      const data = new DataTransfer();
      data.items.add(new File([image ? Uint8Array.from(atob(png), (c) => c.charCodeAt(0)) : new Uint8Array(64)], name, { type: image ? 'image/png' : 'text/plain' }));
      (focused ? document.activeElement : n).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [name, PNG, focused]),
    /** 停止ボタンをマウスで押すだけ（整うのを待たない） */
    pressStop: () => rec.click(),
    wait,
    arrived: (label) => wait(async () => (await chips()).join() === 'ok', label),
    heard: (text, label) => wait(async () => (await value()).includes(text), label),
    async start() { await mic.click(); await rec.waitFor({ timeout: 10000 }); },
    async stop() { await rec.click(); await mic.waitFor({ timeout: 10000 }); },
    stopped: () => mic.waitFor({ timeout: 10000 }),
    recording: async () => await rec.count() === 1,
    /** 送って、送った発言に添付の部品が出て、その名前に話した文がつながっていないのを見る */
    async send(name, label) {
      // #chThread は入力欄も含むので、送った後に増えた発言の行だけを見る（送れずに下書きが戻っても通らないように）
      const rows = page.locator(thread ? '#chThread .th-log .post[data-post-id]' : '#thread .m.user');
      const sent = rows.nth(await rows.count());
      await page.locator(thread ? '#thSend' : '#send').click();
      await sent.filter({ hasText: '一つ目です' }).waitFor({ timeout: 15000 });
      await until(() => sent.evaluate((n, name) => [...n.querySelectorAll('.msg-att-img, .msg-att-file')].some((e) => e.outerHTML.includes(name) && !e.outerHTML.includes('目です')), name), `${label} sent attachment`);
      check(true, `${label}: 送った発言に添付が付く`);
    },
  };
}

async function scenario(where, channelId, run) {
  const d = await openField(where, channelId);
  try { await run(d); } finally { await d.context.close(); }
}

const line = (name) => `\\[添付\\] [^\\n]*${name.replace('.', '\\.')}`;
const whole = (...parts) => new RegExp(`^${parts.join('\\n+')}$`);
const SPEECH = '一つ目です。?(?:二つ目です。?)?';

await voice.run(async () => {
  browser = await launch(wavSaid);
  await admin.cmd('invoke', { op: 'settings.set', args: { key: 'botEnabled', value: true } });
  const channel = await admin.cmd('invoke', { op: 'channels.create', args: { name: 'dictation-attach', purpose: '添付と音声入力', members: [] } });

  await scenario('chat', channel.id, async (d) => {
    await d.hold(true);
    await d.paste('memo.txt');
    await d.start();
    await d.heard('一つ目です', 'first heard');
    check((await d.chips()).join() === 'sending', '録音を始めても送っている途中の札は残る', await d.chips());
    await d.release();
    await d.arrived('upload done while recording');
    await d.heard('二つ目です', 'keeps recording after upload');
    check(await d.recording(), '録音中に送り終えても録音は切れない');
    await d.stop();
    check(whole('下書き。', line('memo.txt'), SPEECH).test(await d.value()), '話した文は添付の次の行に入る', await d.value());
    await d.send('memo.txt', 'チャット・送り終わる前に話す');
  });

  await scenario('thread', channel.id, async (d) => {
    await d.paste('shot.png');
    await d.arrived('upload done');
    await d.start();
    await d.heard('一つ目です', 'first heard');
    await d.stop();
    check(whole('下書き。', line('shot.png'), SPEECH).test(await d.value()) && (await d.chips()).join() === 'ok', 'スレッド: 画像の次の行に話した文が入る', await d.value());
    await d.send('shot.png', 'スレッド・送り終わってから話す');
  });

  await scenario('chat', channel.id, async (d) => {
    await d.start();
    await d.heard('一つ目です', 'first heard');
    await d.paste('photo.png');
    await d.arrived('upload done while recording');
    // ここから聞き取りを遅くする: 2 つ目を話している途中で打ち始め、確定の読みを待つ間に打ち続ける
    setStt({ byFreq: said, delayMs: 500 });
    await d.heard('二つ目です', 'keeps recording after paste');
    check(await d.recording(), '録音中に貼って送り終えても録音は切れない');
    await d.page.keyboard.type('abcdefgh', { delay: 60 });
    await d.stopped();
    setStt({ byFreq: said });
    check(whole(`下書き。${SPEECH}abcdefgh`, line('photo.png')).test(await d.value()), '速く打って止めても字は全部入り、録音中に貼った画像は話した文の後ろに残る', await d.value());
    await d.send('photo.png', 'チャット・話してから貼る');
  });

  await scenario('chat', channel.id, async (d) => {
    await d.paste('ime.txt');
    await d.arrived('upload done');
    await d.start();
    await d.heard('一つ目です', 'first heard');
    const cdp = await d.context.newCDPSession(d.page);
    await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
    await cdp.send('Input.insertText', { text: 'に' });
    await d.stopped();
    check(whole('下書き。', line('ime.txt'), `${SPEECH}に`).test(await d.value()) && (await d.chips()).join() === 'ok', '変換を始めて止めても、添付は残る', await d.value());
  });

  await scenario('chat', channel.id, async (d) => {
    await d.field.fill('');
    await d.paste('head.txt');
    await d.arrived('upload done');
    await d.page.keyboard.press('Control+Home');
    await d.start();
    await d.heard('一つ目です', 'first heard');
    // 停止ボタンをマウスで押して、整う前に貼る
    polishDelay = 800;
    await d.pressStop();
    check(await d.field.evaluate((n) => document.activeElement === n), '停止ボタンを押すと、整う前でも焦点は欄に戻る');
    await d.paste('after.png', true);
    await d.stopped();
    polishDelay = 0;
    await d.wait(async () => (await d.chips()).join() === 'ok,ok', 'pasted after stop');
    check(whole(SPEECH, line('head.txt'), line('after.png')).test(await d.value()), '添付の前で話した文は添付の前の行に入り、停止の直後に貼った画像は続く添付の後ろに入る（録音中と同じ）', await d.value());
  });
});
