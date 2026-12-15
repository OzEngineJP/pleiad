import { remoteBridge } from '../shell-bridge.mjs';
import { createShellHistory } from '../shell-history.mjs';
import { t } from '../i18n.mjs';
import { randomId } from '../dom.mjs';
import { remoteInfo } from '../remote-shell.mjs';

export function createChatShell(ports) {
  let shellHistory, shellComposer;

  function copyShellToComposer(command) {
    if (ports.retiredHere()) return;
    if (!shellComposer.copy(command)) return copyToComposer(`! ${command}`);
    const prompt = ports.$('prompt');
    prompt.dispatchEvent(new Event('input', { bubbles: true }));
    prompt.focus();
  }

  async function changeShellSkip(m, skip) {
    if (ports.retiredHere()) return;
    const sessionId = ports.current;
    try {
      const result = await ports.historyActions.skipShell(sessionId, m.runId, skip);
      if (sessionId === ports.current) { m.skip = result.skip; shellHistory.update(m.runId); }
      ports.$('settingsError').textContent = '';
    } catch (error) {
      ports.$('settingsError').textContent = t('chat.shell.skipFailed', { error: error.message });
    }
  }

  /** 空の欄の先頭で `!` を打ったときに、いまの会話で走らせられるか */
  function shellAvailability() {
    const row = ports.sessions.find(s => s.id === ports.current);
    // 次の送信でエージェントが替わる予約があれば、渡す先（替えた先）で決める。ホストで走らせる形どうしでなければ渡せない
    const current = ports.activeBackendId();
    const backend = row?.nextSettings?.backend ?? current;
    const caps = ports.capsOf(backend);
    if (!caps.shell || (backend !== current && !(caps.shell === 'host' && ports.capsOf(current).shell === 'host'))) return { ok: false, text: t('chat.shell.unavailable', { agent: ports.labelOf(backend) || t('browser.agentFallback') }) };
    // Codex はスレッドができてから（最初の発言の後）
    if (caps.shell === 'native' && (!row || row.unsent || ports.current === ports.freshSessionId)) return { ok: false, text: t('chat.shell.notStarted') };
    return { ok: true };
  }

  /** シェルの形の欄で Ctrl+Enter / ▶。欄はすぐ空に戻し、行は shell.start で会話に積む。送信待ちにも送り直しの控えにも積まない */
  async function runShellFromComposer() {
    // シェルはクラウドを起こさない。送れば起動する案内のときも、ここでは押せないままにする
    if (ports.connStatus.blocksSend({ wake: false }) || ports.retiredHere()) return;
    const command = ports.$('prompt').value;
    if (!command.trim()) return;
    if (!ports.current) {
      const created = await (ports.creatingSession ?? ports.startNew());
      if (!created || ports.current !== created) return;
    }
    const sessionId = ports.current;
    const runId = randomId();
    ports.chatRecall.sent(ports.noteSent(sessionId, command, true));
    ports.$('prompt').value = '';
    shellComposer.exit();
    ports.fitPrompt();
    ports.saveDraft().catch(() => {});
    try {
      await ports.conversationRequests.runShell({ sessionId, runId, command, cwd: ports.cwd.trim() || undefined });
      ports.$('settingsError').textContent = '';
    } catch (e) {
      // 走らなかった。書いたコマンドを欄に戻す（送り直しはしない。もう一度押すかは人が決める）
      if (ports.current === sessionId && !ports.$('prompt').value) { shellComposer.enter(); ports.$('prompt').value = command; ports.fitPrompt(); }
      ports.$('settingsError').textContent = t('chat.shell.runFailed', { error: e.message });
    }
  }

  /** 入力欄に字を入れる（送らない）。書きかけがあれば改行して後ろに足す */
  function copyToComposer(text) {
    const prompt = ports.$('prompt');
    ports.composerEditor.append(prompt.value && !prompt.value.endsWith('\n') ? `\n${text}` : text);
    prompt.dispatchEvent(new Event('input', { bubbles: true }));
    prompt.focus();
  }

  function receiveShell(ev) {
    return shellHistory.receive(ev);
  }

  function initHistory() {
    shellHistory = createShellHistory({
      currentSession: () => ports.current, atBottom: ports.atBottom,
      followBottom: () => { ports.log.scrollTop = ports.log.scrollHeight; },
      appendRun: message => ports.append(ports.commandMsg(message, 'live'), 'shell:' + message.runId),
    });
    return { shellHistory };
  }

  function mountShell() {
    shellComposer = ports.chatComposer.useShell({
      availability: shellAvailability,
      where: () => ({ cwd: ports.cwd.trim() || ports.sessions.find(s => s.id === ports.current)?.cwd || '', host: remoteInfo(remoteBridge(window))?.host ?? '' }),
      touch: () => matchMedia('(pointer:coarse)').matches,
      onAsText: () => ports.submit(),
      onChange: () => { ports.setShellMode(shellComposer.active, shellComposer.mode); ports.composerEditor.modeChanged(); ports.fitPrompt(); ports.controls.fit(); ports.syncRunState(); } });
    return { shellComposer };
  }

  return { copyShellToComposer, changeShellSkip, runShellFromComposer, receiveShell, initHistory, mountShell };
}
