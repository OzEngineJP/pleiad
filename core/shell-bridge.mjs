// pleiad_shell: Pleiad がホストでシェルのコマンドを走らせる MCP。会話ごとの HTTP の口（core/mcp-bridge.mjs）。
//
// ツール: run（少し待つ。終わらなければ止めずに裏のジョブへ移して戻る）・start（裏で始めてすぐ戻る）・output（ジョブの出力の続き）・stop（ジョブを止める）・list（この会話のジョブ）。
// - run の待ちは既定 RUN_WAIT_MS（timeoutMs で RUN_WAIT_MAX_MS まで）。過ぎたら kind を start に変え（promote）、ジョブ id・今までの出力・「まだ走っている」を返す。
//   以後は start のジョブと同じ（output・stop・裏の一覧・終わりの知らせ）。timeoutMs は「止める上限」ではなく「裏へ移すまでの待ち」
// - output の waitMs（任意。RUN_WAIT_MAX_MS まで）: 走っているジョブが終わるか waitMs が過ぎるまで待ってから返す（新しい出力だけでは戻らない）。
//   人が止めたら止まり終わった時点で戻る。ターンが止まった・呼び出した側が切れたら待つのをやめるだけで、ジョブは止めない
// - 走らせる口は core/host-shell.mjs。シェルが終わったら、パイプを握ったプロセスが残っていても少し待って戻る（leftover）
// - 承認: 読み取りだけのモードでは断る。確認なし（autonomy: never）と「この会話で常に許可」の印がある会話のほかは、走らせる前に会話へ承認のカードを出す
//   （エージェントのサンドボックスの外になるので、エージェント側の承認とは別に Pleiad が決める。エージェント側では pleiad_shell を自動で通す）。
//   カードで「常に許可」が選ばれたらその会話の印を覚え、以後は確認を出さない（読むだけのモードへ変わったら印があっても断る）
// - ジョブの出力はメモリだけ（OUTPUT_KEEP。古い方から捨て、どこまで捨てたかを数える）。データ置き場に書かない。
//   保持役に載せたジョブは、保持役の子の記録にも残る（サーバーを入れ替えても output・list で読める）
// - 終わったジョブは JOBS_KEPT まで覚える（output で読み直せる）。起動で引き取るのも、会話ごとに新しい JOBS_KEPT 件と、
//   RESTORE_ENDED_MAX_AGE_MS より新しいものだけ。会話のジョブを止めたとき（stopSession）は、保持役の記録も捨てる
//
//   createShellBridge({ askPermission, isAlwaysAllowed?, rememberAlwaysAllow?, onJobStart, onJobChange, onJobEnd, now?, holder?, listedAfterMs? })
//     askPermission(request)            server の askPermission（{ toolName, input, title, sessionId, signal, kind, canAlways, locale }）
//     isAlwaysAllowed(sessionId)        この会話で「常に許可」が選ばれているか（既定はメモリの Set）
//     rememberAlwaysAllow(sessionId)    この会話に「常に許可」の印を残す（server は store.setSessionData で会話データへ保存）
//     onJobStart(sessionId, job)・onJobChange(sessionId, job)・onJobEnd(sessionId, job)  見張り（core/session-commands.mjs）・裏の一覧・終わりの知らせ
//       onJobChange は、裏の一覧に出るかどうか（listed）が変わったとき（待っている run が一覧に出始めた・run が裏へ移った）
//     holder                           保持役の口（core/pleiad-shell-held.mjs の createPleiadShellHolder）。無ければジョブはサーバーの子
//   bridge.open({ origin, locale, token?, owner })  owner() → { sessionId, cwd, mode: { scope, autonomy }, signal, env, notice? }
//     notice: env に入れられなかったものがあるときの知らせ。run・start の結果の末尾に足す
//   bridge.jobs(sessionId)・bridge.job(sessionId, jobId)・bridge.stop(sessionId, jobId)・bridge.stopSession(sessionId)・bridge.stopAll()・bridge.cwds()
//   bridge.restore(items)  起動で、保持役に残ったジョブを復元する（core/pleiad-shell-held.mjs の adoptable）
//   ジョブの見え方: { jobId, kind: 'run' | 'start', listed, command, cwd, shell, startedAt, running, stoppedBy?: 'agent' | 'human' | 'turn' | 'session', endedAt?, exitCode?, … }
//     listed: 裏の一覧に出すか（start のジョブ・裏へ移った run・RUN_LISTED_AFTER_MS を過ぎて待っている run）。人が止められるのは listed のもの
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createMcpBridge } from './mcp-bridge.mjs';
import { runHostShell, hostShell } from './host-shell.mjs';
import { agentT } from './i18n.mjs';
import { JOB_TIMEOUT_MS } from './execution-limits.mjs';

export const SHELL_MCP_PATH = '/mcp/shell';
export const SHELL_SERVER = 'pleiad_shell';
export const SHELL_TOOL_NAMES = Object.freeze(['run', 'start', 'output', 'stop', 'list']);
/** run が終わるのを待つ時間の既定。過ぎても止めず、裏のジョブ（start と同じ扱い）に移して戻る */
export const RUN_WAIT_MS = 30_000;
/** timeoutMs で伸ばせる待ちの上限。MCP のクライアント（OpenCode など）は 300 秒前後で通信を切るので、それより短くする */
export const RUN_WAIT_MAX_MS = 240_000;
/** 待っている run を、裏の一覧に出し始めるまでの時間（短い run で一覧がちらつかないように。人が止められるのは出てから） */
export const RUN_LISTED_AFTER_MS = 3_000;
// ジョブの上限（止め忘れの保険。run から裏に移ったものも含め、これを過ぎたら止める）は core/execution-limits.mjs の台帳
export { JOB_TIMEOUT_MS };
export const OUTPUT_KEEP = 256 * 1024;
/** 1 回の output・run で返す出力の上限（文字） */
export const OUTPUT_RETURN = 30_000;
const JOBS_KEPT = 20;
/** 起動で引き取る、終わったジョブの古さの上限（始めた時刻から）。これより古い終わったジョブの記録は、読み直さずに保持役から捨てる。
 *  以前は会話ごとの JOBS_KEPT だけで、消した会話・使わなくなった会話の記録が保持役に溜まり続け、起動のたびに全部（7000 件を超えた）を
 *  読み直していた（更新の直後、起動が 60 秒を越えて開かなかった一因） */
export const RESTORE_ENDED_MAX_AGE_MS = 24 * 60 * 60_000;
const SHELLS = ['default', 'bash', 'powershell', 'cmd'];

/** ツールの定義（会話の言語で）。agentT で説明を引く */
// i18n-dynamic: agent:shell.tools.
export function shellTools(locale) {
  const d = (key) => agentT(locale, `shell.tools.${key}`);
  const shell = { type: 'string', enum: SHELLS, description: d('shellArg') };
  const cwd = { type: 'string', description: d('cwdArg') };
  const command = { type: 'string', description: d('commandArg') };
  const jobId = { type: 'string', description: d('jobIdArg') };
  return [
    { name: 'run', description: d('run'), inputSchema: { type: 'object', properties: { command, cwd, shell, timeoutMs: { type: 'integer', description: d('timeoutArg') } }, required: ['command'], additionalProperties: false } },
    { name: 'start', description: d('start'), inputSchema: { type: 'object', properties: { command, cwd, shell }, required: ['command'], additionalProperties: false } },
    { name: 'output', description: d('output'), inputSchema: { type: 'object', properties: { jobId, since: { type: 'integer', minimum: 0, description: d('sinceArg') }, waitMs: { type: 'integer', description: d('waitArg') } }, required: ['jobId'], additionalProperties: false } },
    { name: 'stop', description: d('stop'), inputSchema: { type: 'object', properties: { jobId }, required: ['jobId'], additionalProperties: false } },
    { name: 'list', description: d('list'), inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  ];
}

/** 使うシェルの実行ファイル。見つからなければ null */
export function resolveShell(choice = 'default', env = process.env) {
  const win = process.platform === 'win32';
  const root = env.SystemRoot || 'C:/Windows';
  if (choice === 'powershell') {
    if (win) return path.join(root, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    return ['/usr/bin/pwsh', '/usr/local/bin/pwsh', '/opt/homebrew/bin/pwsh'].find((p) => fs.existsSync(p)) ?? null;
  }
  if (choice === 'cmd') return win ? path.join(root, 'System32/cmd.exe') : null;
  if (choice === 'bash') {
    const found = hostShell({ ...env, PLEIAD_SHELL: '', AGENT_HOST_SHELL: '' }); // legacy-name-ok
    if (found && /bash/i.test(found.name)) return found.file;
    return fs.existsSync('/bin/bash') ? '/bin/bash' : null;
  }
  return hostShell(env)?.file ?? null;
}

/** 出力を古い方から捨てて持つ入れ物。offset は捨てた分も含めた通しの位置（文字） */
function outputBuffer() {
  let text = '', dropped = 0;
  return {
    push(piece) { text += piece; if (text.length > OUTPUT_KEEP) { const cut = text.length - OUTPUT_KEEP; text = text.slice(cut); dropped += cut; } },
    get end() { return dropped + text.length; },
    /** since から（捨てた位置より前なら、残っている頭から）。{ text, from, next, skipped } */
    read(since = 0, max = OUTPUT_RETURN) {
      const from = Math.max(since, dropped);
      const slice = text.slice(from - dropped, from - dropped + max);
      return { text: slice, from, next: from + slice.length, skipped: from > since ? from - since : 0 };
    },
    tail(max) { return text.slice(-max); },
  };
}

export function createShellBridge({ askPermission, isAlwaysAllowed: givenAlways, rememberAlwaysAllow: givenRemember, onJobStart = () => {}, onJobChange = () => {}, onJobPlacement = () => {}, onJobEnd = () => {}, now = Date.now, holder = null, withSessionWrite = (_id, fn) => fn(), listedAfterMs = RUN_LISTED_AFTER_MS } = {}) {
  let restarting = false;
  const sessions = new Map();   // sessionId -> Map(jobId -> job)
  const memoryAlways = new Set();
  const isAlwaysAllowed = givenAlways ?? ((sessionId) => memoryAlways.has(sessionId));
  const rememberAlwaysAllow = givenRemember ?? ((sessionId) => { memoryAlways.add(sessionId); });

  const jobsOf = (sessionId) => { if (!sessions.has(sessionId)) sessions.set(sessionId, new Map()); return sessions.get(sessionId); };
  /** 裏の一覧に出すか。start のジョブ（裏へ移った run を含む）と、少し待っている run */
  const isListed = (job) => job.kind === 'start' || job.listed === true;
  const viewOf = (job) => ({ jobId: job.id, kind: job.kind, listed: isListed(job), command: job.command, cwd: job.cwd, shell: job.shell, startedAt: job.startedAt, running: job.endedAt == null,
    ...(job.held ? { held: true } : {}),
    ...(job.stoppedBy ? { stoppedBy: job.stoppedBy } : {}),
    ...(job.endReceived ? { endReceived: true } : {}),
    ...(job.endedAt != null ? { endedAt: job.endedAt, exitCode: job.exitCode, ...(job.stopped ? { stopped: true } : {}), ...(job.timedOut ? { timedOut: true } : {}), ...(job.leftover ? { leftover: true } : {}) } : {}),
    outputEnd: job.out.end });
  const trim = (map) => {
    const ended = [...map.values()].filter((j) => j.endedAt != null).sort((a, b) => a.endedAt - b.endedAt);
    while (ended.length > JOBS_KEPT) {
      const job = ended.shift();
      job.held?.finished();
      job.held?.release();
      map.delete(job.id);
    }
  };

  async function gate(owner, args, lng, signal) {
    const scope = owner.mode?.scope;
    if (scope === 'none' || scope === 'readonly') throw new Error(agentT(lng, 'shell.readOnly'));
    if (owner.mode?.autonomy === 'never') return;
    if (owner.sessionId && await isAlwaysAllowed(owner.sessionId)) return;
    const answer = await askPermission({ toolName: 'pleiad_shell', input: { command: args.command, cwd: args.cwd },
      title: agentT(lng, 'shell.approvalTitle', { command: String(args.command).slice(0, 300) }), sessionId: owner.sessionId, signal, kind: 'tool', canAlways: true, locale: lng, withdrawable: true });
    // 更新のために取り下げた依頼は、断られたのではないと読める文のまま返す
    if (answer?.withdrawn) throw new Error(answer.message);
    if (!answer?.allow) throw new Error(answer?.message ? agentT(lng, 'shell.deniedWith', { message: answer.message }) : agentT(lng, 'shell.denied'));
    if ((answer.always || answer.scope === 'always') && owner.sessionId) await rememberAlwaysAllow(owner.sessionId);
  }

  function prepare(owner, args, lng) {
    const command = typeof args.command === 'string' ? args.command : '';
    if (!command.trim()) throw new Error(agentT(lng, 'shell.commandRequired'));
    const base = owner.cwd || process.cwd();
    const cwd = path.resolve(base, typeof args.cwd === 'string' && args.cwd ? args.cwd : '.');
    if (!fs.existsSync(cwd)) throw new Error(agentT(lng, 'shell.cwdMissing', { cwd }));
    const choice = SHELLS.includes(args.shell) ? args.shell : 'default';
    const file = resolveShell(choice, { ...process.env, ...(owner.env ?? {}) });
    if (!file) throw new Error(agentT(lng, 'shell.shellMissing', { shell: choice }));
    // 会話に束縛された接続・ブラウザー・秘密情報と、選んだシェルの印。起動役・保持役の子にはデータとして運ぶ
    const envForShell = { ...(owner.env ?? {}), PLEIAD_SHELL: file, AGENT_HOST_SHELL: file }; // legacy-name-ok
    return { command, cwd, shell: choice, env: { ...process.env, ...envForShell }, envForShell, passEnv: Object.keys(envForShell) };
  }

  /** ジョブを始める。終わったら onJobEnd。job.done は結果の Promise。
   * 保持役があれば保持役の子に載せ、載せられなければ今の流れ（サーバーの子） */
  function launch(sessionId, plan, { timeoutMs, kind }) {
    const map = jobsOf(sessionId);
    const job = { id: `sh-${crypto.randomUUID().slice(0, 8)}`, kind, stoppedBy: null, sessionId, command: plan.command, cwd: plan.cwd, shell: plan.shell, startedAt: now(),
      endedAt: null, exitCode: null, stopped: false, timedOut: false, leftover: false, endReceived: false, out: outputBuffer(), ac: new AbortController(), env: plan.env, envForShell: plan.envForShell, held: null };
    map.set(job.id, job);
    onJobStart(sessionId, viewOf(job));
    job.done = (async () => {
      // i18n-ignore: サーバーのログ（console.error）
      const held = holder && !job.ac.signal.aborted ? await holder.start(job, { timeoutMs }).catch(e => { console.error('shell: 保持役に載せられなかった:', e?.message ?? e); return null; }) : null;
      if (held) {
        job.held = held;
        onJobPlacement(sessionId, viewOf(job), true);
        // 保持役に載せる前に裏へ移っていたら、札（jobKind）を置き直す
        if (job.promoted) { try { held.label(job); } catch { /* 札は次の更新で直る */ } }
        return driveHeld(job, held);
      }
      onJobPlacement(sessionId, viewOf(job), false);
      return runHostShell({ command: plan.command, cwd: plan.cwd, timeoutMs, signal: job.ac.signal, env: plan.env, passEnv: plan.passEnv,
        onOutput: (_stream, piece) => job.out.push(piece) });
    })().then((r) => {
      Object.assign(job, { endedAt: Number.isFinite(r?.endedAt) ? r.endedAt : now(), exitCode: Number.isInteger(r?.exitCode) ? r.exitCode : null,
        stopped: Boolean(r?.stopped), timedOut: Boolean(r?.timedOut), leftover: Boolean(r?.leftover), startError: r?.startError ?? null });
      if (r?.startError || r?.error) job.out.push(`\n${r.startError ?? r.error}\n`);
      trim(map);
      // 付け直したジョブで、前のサーバーが終わりを処理済み（ack 済み）なら、知らせを出し直さない
      if (!r?.already) onJobEnd(sessionId, viewOf(job), job.out.tail(4000));
      return job;
    });
    return job;
  }

  /** 保持役の子の記録を読む。ack 済みの出力（付け直す前のサーバーが流した分）も、ジョブの outputBuffer に足す（画面へは流さない）。
   * 終わりの行まで処理し終えたら ack して購読をやめる（記録は output・list のために残す。core/pleiad-shell-held.mjs の finished） */
  function driveHeld(job, held) {
    return held.drive({ signal: job.ac.signal, onOutput: (_stream, text) => { if (text) job.out.push(text); } })
      .finally(() => held.finished());
  }

  /** 待っていた run を、止めずに裏のジョブへ移す。以後は start のジョブと同じ（裏の一覧・終わりの知らせ・output・stop）。
   * 保持役の子は札の jobKind を置き直す（サーバーを入れ替えて復元されたときも start として扱う） */
  function promote(job) {
    job.kind = 'start';
    job.promoted = true;
    if (job.held) { try { job.held.label(job); } catch { /* 札は次の更新で直る。ジョブは止めない */ } }
    onJobChange(job.sessionId, viewOf(job));
  }

  /** 終わったことをツールの戻りで渡した印。保持役に載っているときは札にも残し、サーバーを入れ替えても終わりの知らせを重ねない */
  function markEndReceived(job) {
    if (job.endedAt == null || job.endReceived) return;
    job.endReceived = true;
    if (job.held) { try { job.held.label(job); } catch { /* 札を置き直せなくてもジョブの結果は返す */ } }
  }

  /** moved: run が待ちを過ぎて裏へ移った、その戻り（「まだ走っています」の代わりに、止めていない・どう続けるかを書く） */
  function resultText(job, lng, { from = 0, moved = false } = {}) {
    if (job.endedAt != null) markEndReceived(job);
    const read = job.out.read(from);
    const lines = [read.text || agentT(lng, 'shell.noOutput')];
    if (read.skipped) lines.unshift(agentT(lng, 'shell.skipped', { count: read.skipped }));
    if (read.next < job.out.end) lines.push(agentT(lng, 'shell.more', { jobId: job.id, since: read.next }));
    // キーは lint が見つけられるよう、リテラルで書く（三項で選ばない）
    const running = { jobId: job.id, since: read.next, seconds: Math.round((now() - job.startedAt) / 1000) };
    if (job.endedAt == null && moved) lines.push(agentT(lng, 'shell.promoted', running));
    else if (job.endedAt == null) lines.push(agentT(lng, 'shell.stillRunning', running));
    else if (job.timedOut) lines.push(agentT(lng, 'shell.timedOut', { jobId: job.id }));
    else if (job.stopped && job.stoppedBy === 'human') lines.push(agentT(lng, 'shell.stoppedByHuman'));
    else if (job.stopped) lines.push(agentT(lng, 'shell.stopped'));
    else lines.push(agentT(lng, 'shell.exit', { code: job.exitCode ?? '?', seconds: ((job.endedAt - job.startedAt) / 1000).toFixed(1) }));
    if (job.leftover) lines.push(agentT(lng, 'shell.leftover'));
    return lines.join('\n');
  }

  /** ジョブが終わる・waitMs が過ぎる・待っている側（呼び出しの接続・ターン）が切れる、のどれかまで待つ。ジョブは止めない（裏のジョブなので）。
   * 人がジョブを止めたときも、止まり終わって job.done が解けた時点で戻る（呼び出し側が resultText で「人が止めた」と書く） */
  function waitForJob(job, waitMs, signals) {
    return new Promise((resolve) => {
      const live = signals.filter(Boolean);
      let timer = null;
      const finish = () => { clearTimeout(timer); for (const s of live) s.removeEventListener?.('abort', finish); resolve(); };
      if (live.some((s) => s.aborted)) return resolve();
      timer = setTimeout(finish, waitMs);
      for (const s of live) s.addEventListener?.('abort', finish, { once: true });
      job.done.then(finish, finish);
    });
  }

  async function call(binding, name, args, { locale, signal }) {
    const owner = await binding.owner({ secrets: name === 'run' || name === 'start' });
    const invoke = () => callOwned(owner, name, args, { locale, signal });
    return name === 'run' || name === 'start' ? withSessionWrite(owner.sessionId, invoke) : invoke();
  }

  async function callOwned(owner, name, args, { locale, signal }) {
    const lng = locale;
    const map = jobsOf(owner.sessionId);
    if (name === 'run' || name === 'start') {
      const noted = (text) => (owner.notice ? `${text}\n${owner.notice}` : text);
      const plan = prepare(owner, args, lng);
      await gate(owner, plan, lng, signal);
      if (name === 'start') {
        const job = launch(owner.sessionId, plan, { timeoutMs: JOB_TIMEOUT_MS, kind: 'start' });
        return noted(agentT(lng, 'shell.started', { jobId: job.id, shell: plan.shell, cwd: plan.cwd }));
      }
      // timeoutMs は「止める上限」ではなく「裏のジョブへ移すまでの待ち」。範囲の外は丸める（スキーマでは弾かない。弾くと呼び出しごと失敗する）
      const waitMs = Math.min(RUN_WAIT_MAX_MS, Math.max(1000, Number.isFinite(args.timeoutMs) ? args.timeoutMs : RUN_WAIT_MS));
      const job = launch(owner.sessionId, plan, { timeoutMs: JOB_TIMEOUT_MS, kind: 'run' });
      // 待っているあいだにターンが止まった・呼び出した側が切れたら、走らせたコマンドも止める（エージェントが戻りを受け取れない。裏へ移した後は止めない）
      const abort = () => { if (restarting) return; job.stoppedBy ??= 'turn'; job.ac.abort(); };
      signal?.addEventListener?.('abort', abort, { once: true });
      owner.signal?.addEventListener?.('abort', abort, { once: true });
      let waitTimer = null, listedTimer = null;
      try {
        // 少し走ったら裏の一覧に出す（人が 1 本だけ止められるように）。短い run ではちらつかせない
        listedTimer = setTimeout(() => { if (job.endedAt == null && job.kind === 'run') { job.listed = true; onJobChange(owner.sessionId, viewOf(job)); } }, listedAfterMs);
        listedTimer.unref?.();
        const outcome = await Promise.race([job.done.then(() => 'done'), new Promise(resolve => {
          job.moveToBackground = () => resolve('wait');
          if (restarting) job.moveToBackground();
          else waitTimer = setTimeout(job.moveToBackground, waitMs);
        })]);
        if (outcome === 'wait' && job.endedAt == null) { promote(job); return { text: noted(resultText(job, lng, { moved: true })), isError: false }; }
      } finally {
        delete job.moveToBackground;
        clearTimeout(waitTimer); clearTimeout(listedTimer);
        signal?.removeEventListener?.('abort', abort); owner.signal?.removeEventListener?.('abort', abort);
      }
      return { text: noted(resultText(job, lng)), isError: job.exitCode !== 0 };
    }
    if (name === 'output') {
      const job = map.get(String(args.jobId ?? ''));
      if (!job) throw new Error(agentT(lng, 'shell.noJob', { jobId: String(args.jobId ?? '') }));
      // waitMs: 走っていれば、終わるか waitMs が過ぎるまで待ってから since からの出力を返す（新しい出力が出ただけでは戻らない）。
      // 省いたら（数でなければ）今までどおりすぐ戻る。範囲の外は丸める（スキーマでは弾かない）
      const waitMs = Number.isFinite(args.waitMs) ? Math.min(RUN_WAIT_MAX_MS, Math.max(0, args.waitMs)) : 0;
      if (waitMs > 0 && job.endedAt == null) await waitForJob(job, waitMs, [signal, owner.signal]);
      return resultText(job, lng, { from: Number.isInteger(args.since) && args.since >= 0 ? args.since : 0 });
    }
    if (name === 'stop') {
      const job = map.get(String(args.jobId ?? ''));
      if (!job) throw new Error(agentT(lng, 'shell.noJob', { jobId: String(args.jobId ?? '') }));
      if (job.endedAt == null) { stopJob(job, 'agent'); await job.done; }
      return resultText(job, lng, { from: Math.max(0, job.out.end - 4000) });
    }
    if (name === 'list') return JSON.stringify({ jobs: [...map.values()].map(viewOf) });
    throw new Error(`Unknown tool: ${name}`);
  }

  /** 走っているジョブを止める（同期）。保持役の子は札を置き直してから stop を書く（core/pleiad-shell-held.mjs の drive が signal で書く） */
  function stopJob(job, stoppedBy) {
    if (job.endedAt != null) return false;
    job.stoppedBy = stoppedBy;
    if (job.held) job.held.label(job);
    job.ac.abort();
    return true;
  }

  /**
   * 起動で、保持役に残ったジョブを復元する（core/pleiad-shell-held.mjs の adoptable）。
   * 走っているジョブは onJobStart で数え直し、終わりを処理していないジョブは onJobEnd を出す。ack 済みの終わりは出し直さない
   */
  function restore(items) {
    let n = 0;
    const cutoff = now() - RESTORE_ENDED_MAX_AGE_MS;
    // 終わったジョブは、会話ごとに新しい JOBS_KEPT 件だけ引き取る（読み直してから trim で捨てるのでは、起動で全部を読み直してしまう）
    const endedBySession = new Map();
    for (const item of items) {
      if (item.held.alive) continue;
      const list = endedBySession.get(item.card.sessionId) ?? [];
      list.push(item);
      endedBySession.set(item.card.sessionId, list);
    }
    const surplus = new Set();
    for (const list of endedBySession.values()) {
      list.sort((a, b) => (b.card.startedAt ?? 0) - (a.card.startedAt ?? 0));
      for (const item of list.slice(JOBS_KEPT)) surplus.add(item);
    }
    for (const item of items) {
      const { card, held } = item;
      // 終わって RESTORE_ENDED_MAX_AGE_MS を過ぎたジョブ・会話ごとの JOBS_KEPT を越えるジョブは引き取らない（記録を捨てる。終わりの知らせも今さら出さない）
      if (surplus.has(item) || (!held.alive && !(card.startedAt >= cutoff))) {
        try { held.release(); } catch { /* 保持役が切れていれば、記録は保持役と一緒に消える */ }
        continue;
      }
      const map = jobsOf(card.sessionId);
      // 同じジョブの子が 2 つ（前のサーバーが起こし直した分）。引き取らない方の受け口を外す（外さないと保持役の口に残り続ける）
      if (map.has(card.jobId)) { try { held.finished(); } catch { /* 受けるのをやめるだけ */ } continue; }
      // run の呼び出し（待っていたエージェントの接続）は、サーバーを入れ替えると無くなる。戻り先が無いので、終わりを会話へ知らせる start として扱う
      const job = { id: card.jobId, kind: 'start', stoppedBy: card.stoppedBy ?? null, sessionId: card.sessionId, command: card.command, cwd: card.cwd,
        shell: card.shell, startedAt: card.startedAt, endedAt: null, exitCode: null, stopped: false, timedOut: false, leftover: false,
        endReceived: card.endReceived === true, out: outputBuffer(), ac: new AbortController(), env: null, held };
      map.set(job.id, job);
      job.done = held.drive({ signal: job.ac.signal, onOutput: (_stream, text) => { if (text) job.out.push(text); } })
        .then((r) => {
          Object.assign(job, { endedAt: Number.isFinite(r?.endedAt) ? r.endedAt : now(), exitCode: Number.isInteger(r?.exitCode) ? r.exitCode : null,
            stopped: Boolean(r?.stopped), timedOut: Boolean(r?.timedOut), leftover: Boolean(r?.leftover), startError: r?.startError ?? null });
          if (r?.startError || r?.error) job.out.push(`\n${r.startError ?? r.error}\n`);
          trim(map);
          if (!r?.already) onJobEnd(card.sessionId, viewOf(job), job.out.tail(4000));
          return job;
        }, error => {
          Object.assign(job, { endedAt: now(), exitCode: null, startError: String(error?.message ?? error) });
          trim(map);
          onJobEnd(card.sessionId, viewOf(job), job.out.tail(4000));
          return job;
        }).finally(() => held.finished());
      if (held.alive) { onJobStart(card.sessionId, viewOf(job)); onJobPlacement(card.sessionId, viewOf(job), true); }
      n++;
    }
    return n;
  }

  const bridge = createMcpBridge({ path: SHELL_MCP_PATH, serverName: SHELL_SERVER, tools: (locale) => shellTools(locale), call });
  const api = {
    // 元の HTTP 接続が生きているうちに、待ち時間を過ぎたときと同じ結果を返す。
    prepareRestart() {
      restarting = true;
      for (const jobs of sessions.values()) for (const job of jobs.values()) job.moveToBackground?.();
    },
    ...bridge,
    jobs: (sessionId) => [...(sessions.get(sessionId)?.values() ?? [])].map(viewOf),
    job: (sessionId, jobId) => { const job = sessions.get(sessionId)?.get(jobId); return job ? { ...viewOf(job), output: job.out.tail(OUTPUT_RETURN) } : null; },
    async stop(sessionId, jobId) {
      const job = sessions.get(sessionId)?.get(jobId);
      if (!job || job.endedAt != null) return false;
      stopJob(job, 'human'); await job.done; return true;
    },
    async stopSession(sessionId) {
      const map = sessions.get(sessionId);
      if (!map) return;
      await Promise.all([...map.values()].filter((j) => j.endedAt == null).map((j) => { stopJob(j, 'session'); return j.done; }));
      // 保持役の記録も捨てる（残すと、消した会話のジョブが起動のたびに引き取られ、溜まり続ける）
      for (const j of map.values()) { try { j.held?.finished(); j.held?.release(); } catch { /* 保持役が切れていれば、記録は保持役と一緒に消える */ } }
      sessions.delete(sessionId);
    },
    running: (sessionId) => [...(sessions.get(sessionId)?.values() ?? [])].some((j) => j.endedAt == null),
    /** 裏の一覧に出るジョブ（start・裏へ移った run・少し待っている run）が走っている会話 */
    sessionsWithJobs: () => [...sessions.entries()].filter(([, m]) => [...m.values()].some((j) => j.endedAt == null && isListed(j))).map(([id]) => id),
    cwds: () => [...sessions.values()].flatMap((m) => [...m.values()].filter((j) => j.endedAt == null).map((j) => j.cwd)),
    /** 起動で拾う（core/pleiad-shell-held.mjs の adoptable） */
    restore,
    /** アプリの終了（同期）。保持役の子は札を置き直して stop を書く（次の起動が引き取らない） */
    stopAll() {
      for (const map of sessions.values()) for (const j of map.values()) if (j.endedAt == null) stopJob(j, 'session');
    },
    async closeAll() { await Promise.all([...sessions.keys()].map((id) => api.stopSession(id))); },
  };
  return api;
}
