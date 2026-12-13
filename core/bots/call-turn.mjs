// 通話ごとに一列。通常の投稿・会話を作らず、参加後の確定行だけを渡す。
import { createHash } from 'node:crypto';
import os from 'node:os';
import { capabilityValue } from '../backends/capability-marks.mjs';
import { parseCallInput } from '../call/contract.mjs';
import { CallError } from '../call/room.mjs';
import { channelWorkspaceId } from '../channels/types.mjs';
import { turnBilling } from '../plus/turn-billing.mjs';
import { callReply } from './call-reply.mjs';
import { replyText } from './dispatch.mjs';
import { SILENT_MARK } from './silence.mjs';
import { OWNER } from '../call/record-format.mjs';

// 参加中の名前だけを照合する。発話そのものは書き換えない。
function calledNames(text, members) {
  const fold = value => value.normalize('NFKC').toLowerCase();
  const line = fold(text);
  const matched = new Set();
  for (const { view: { name } } of members) {
    const key = fold(name);
    if (!key.trim()) continue;
    for (let i = line.indexOf(key); i >= 0; i = line.indexOf(key, i + 1)) {
      if (/[a-z0-9_]/.test(line[i - 1] ?? '') || /[a-z0-9_-]/.test(line[i + key.length] ?? '')) continue;
      matched.add(name);
      break;
    }
  }
  return matched;
}

const MAX_CONTEXT = 4000;
function remember(member, row) {
  // 行頭の印と改行も上限に含める。
  const chars = Array.from(row.speaker.name + ': ' + row.text).slice(0, MAX_CONTEXT - 3);
  member.lines.push({ id: row.id, line: chars.join(''), size: chars.length + 3 });
  let left = MAX_CONTEXT;
  while (member.lines.length > 40) member.lines.shift();
  for (let i = member.lines.length - 1; i >= 0; i--) {
    left -= member.lines[i].size;
    if (left < 0) return member.lines.splice(0, i + 1);
  }
}

async function resolveTarget(host, bot) {
  if (!await host.botEnablement.allowed() || bot.workspaceUnavailable) return null;
  host.assertBackendAllowed?.(bot.backend);
  const backend = host.getBackend(bot.backend);
  if (!host.internalCall || !backend?.internalTurn || !capabilityValue(backend.capabilities?.internalCall)) return null;
  const endpoint = bot.endpoint ? await host.endpointResolve(bot.endpoint, backend.id) : null;
  if (bot.endpoint && !endpoint) return null;
  const accountId = endpoint ? null : bot.account;
  if (accountId) await host.backendForAccount(backend, accountId);
  return { backend, accountId, endpoint };
}

export function createCallBots({ rooms, transcript, voice, host, replyRoute, channels, bots, t, now = Date.now }) {
  const calls = new Map();
  const live = callId => ({ bots: [...(calls.get(callId)?.members.values() ?? [])].map(m => m.view) });
  const announce = callId => rooms.publishBots({ callId, ...live(callId) });

  async function roster(channelId, workspaceId) {
    const channel = await channels.get({ channelId });
    if (!channel || channel.archivedAt) return [];
    const all = await bots.list();
    if (channelWorkspaceId(channel, id => all.find(b => b.id === id)?.workspaceId ?? null) !== workspaceId) return [];
    return all.filter(b => !b.plain && (b.workspaceId ?? null) === workspaceId
      && (channel.kind === 'dm' ? channel.botId === b.id && b.dmChannelId === channelId
        : channel.members?.includes(b.id)));
  }

  const routeFor = c => replyRoute?.(turnBilling({ workspaceId: c.workspaceId, bot: true, purpose: 'call' }));

  async function refreshReplies() {
    for (const c of calls.values()) {
      if (!c.members.size) continue;
      const route = await routeFor(c);
      if (calls.get(c.callId) !== c) continue;
      for (const member of c.members.values()) member.view.fallback = route?.displayFallback ?? route?.fallback;
      announce(c.callId);
    }
  }

  async function check(bot, c) {
    const route = await routeFor(c);
    const direct = route?.endpoint && !route.fallback;
    const target = direct ? null : await resolveTarget(host, bot).catch(() => null);
    if (direct ? bot.workspaceUnavailable || !await host.botEnablement.allowed() : !target) return { reason: 'botUnavailable' };
    const reason = await voice.botReason(c.channelId, c.callId, c.dm).catch(() => 'tts');
    return { target, reason, route, fallback: route?.displayFallback ?? route?.fallback };
  }

  function add(c, bot, reason, fallback) {
    if (c.members.has(bot.id)) return;
    const generation = c.generations.get(bot.id) ?? 1;
    c.generations.set(bot.id, generation);
    const view = { botId: bot.id, name: bot.name, avatarVersion: bot.avatarVersion ?? null, generation, fallback,
      ...(reason ? { status: 'error', reason } : { status: voice.botReady() ? 'listening' : 'ringing' }) };
    const member = { view, lines: [], since: now() - c.startedAt, controller: new AbortController(), inactive: !!reason };
    c.members.set(bot.id, member);
    announce(c.callId);
    if (reason) return;
    const { signal } = member.controller;
    const ready = voice.prepareBot(c.callId, c.dm, signal).then(() => true, () => false);
    c.tail = c.tail.then(async () => {
      const ok = await ready;
      if (signal.aborted) return;
      if (!ok) {
        member.inactive = true;
        Object.assign(view, { status: 'error', reason: 'prepare' });
        announce(c.callId);
        return;
      }
      if (member.latest || member.view.status === 'hearing') return;
      const current = new AbortController();
      const greeting = AbortSignal.any([signal, current.signal]);
      member.current = current;
      const text = t('channels:call.v2.bot.greeting', { name: bot.name });
      try {
        await speak(c, member, ++c.turn, { text, signal: greeting });
        if (greeting.aborted) return;
        view.status = 'listening';
        announce(c.callId);
      } catch {
        if (greeting.aborted) return;
        Object.assign(view, { status: 'error', reason: 'tts' });
        announce(c.callId);
      } finally {
        member.current = null;
      }
    });
  }

  // start は最初の席を確保した接続で呼ぶ。DM の会話が未作成でもチャンネルの対応はある。
  async function start(actor, raw, dmSessionId = null) {
    const input = parseCallInput('call.bot.list', raw);
    const { callId, room, channelId } = input;
    const seat = await rooms.voiceSeat(actor, { ...input, peer: actor.connId });
    if (!seat || calls.has(callId)) return;
    const c = { callId, channelId, dm: room.kind === 'dm', workspaceId: actor.workspaceId, startedAt: seat.startedAt,
      members: new Map(), generations: new Map(), seen: new Set(), requests: new Set(), tail: Promise.resolve(), turn: 0 };
    calls.set(callId, c);
    if (room.kind !== 'dm') return;
    const bot = (await roster(channelId, actor.workspaceId)).find(b => b.dmChannelId === channelId
      && (!dmSessionId || b.dmSessionId === dmSessionId));
    if (!bot) return;
    const { reason, fallback } = await check(bot, c);
    if (calls.get(callId) === c && seat.valid() && !c.generations.has(bot.id)) add(c, bot, reason, fallback);
  }

  async function run(op, actor, raw) {
    if (!['call.bot.list', 'call.bot.add', 'call.bot.remove'].includes(op)) throw new CallError('INVALID');
    const input = parseCallInput(op, raw);
    const { callId, channelId, botId, requestId } = input;
    const seat = await rooms.voiceSeat(actor, { ...input, peer: actor.connId });
    if (!seat) throw new CallError('CALL_NOT_JOINED');
    const c = calls.get(callId);
    if (!c) throw new CallError('CALL_ENDED');
    const request = JSON.stringify([actor.connId, requestId]);
    const valid = () => {
      if (calls.get(callId) !== c || !seat.valid()) throw new CallError('CALL_NOT_JOINED');
    };
    if (requestId && c.requests.has(request)) return live(callId);
    const generation = c.generations.get(botId);
    if (op === 'call.bot.remove') {
      c.requests.add(request);
      // 利用可否の照会中に届いた解除も、古い追加を無効にする。
      c.generations.set(botId, (generation ?? 0) + 1);
      const member = c.members.get(botId);
      c.members.delete(botId);
      member?.controller.abort();
      if (member) announce(callId);
      return live(callId);
    }
    const list = await roster(channelId, actor.workspaceId);
    if (op === 'call.bot.list') {
      const choices = await Promise.all(list.map(async bot => {
        const { reason } = await check(bot, c);
        return { botId: bot.id, name: bot.name, avatarVersion: bot.avatarVersion ?? null,
          available: !reason, ...(reason ? { reason } : {}) };
      }));
      const available = new Set(choices.filter(b => b.available).map(b => b.botId));
      if (available.size > 1) {
        const last = await channels.lastBot(channelId, available);
        if (last) choices.sort((a, b) => Number(b.botId === last) - Number(a.botId === last));
      }
      valid();
      return { bots: choices };
    }
    const bot = list.find(b => b.id === botId);
    if (!bot) throw new CallError('CALL_NOT_MEMBER');
    const { reason, fallback } = await check(bot, c);
    valid();
    if (!c.requests.has(request) && generation === c.generations.get(botId)) {
      if (reason) throw new CallError('INVALID', { reason });
      c.requests.add(request);
      if (c.members.get(botId)?.inactive) c.members.delete(botId);
      add(c, bot, null, fallback);
    }
    return live(callId);
  }

  async function speak(c, member, turnId, { text, stream, signal }) {
    const { callId } = c;
    const { botId } = member.view;
    const id = createHash('sha256').update(JSON.stringify([callId, botId, turnId])).digest('hex');
    const speaker = { kind: 'bot', id: botId, name: member.view.name, avatarVersion: member.view.avatarVersion };
    let reply;
    function played(sentence) {
      if (signal.aborted) return;
      reply ??= { id, speaker, at: Math.max(0, now() - c.startedAt), text: '', rev: 0 };
      reply.text += (/[.!?]$/.test(reply.text) ? ' ' : '') + sentence;
      transcript.botPartial({ callId, row: { ...reply, rev: ++reply.rev, phase: 'partial' } });
    }
    function finish() {
      if (!reply) return;
      const final = { ...reply, ...(signal.aborted ? { interrupted: true } : {}), rev: reply.rev + 1, phase: 'final' };
      reply = null;
      if (transcript.botFinal({ callId, row: final })) {
        for (const listener of c.members.values()) if (!listener.inactive) remember(listener, final);
      }
    }
    signal.addEventListener('abort', finish, { once: true });
    try {
      const mode = await voice.speakBot({ callId, text, stream, signal, played, started: () => {
        if (signal.aborted) return;
        member.view.status = 'speaking';
        announce(callId);
      } });
      // 読み上げの上限後は最初から文字で返す。再生中に切れた続きを補わない。
      if (mode === 'textOnly' && !signal.aborted) {
        const content = stream ? (await Array.fromAsync(stream)).join('') : text;
        if (content && !signal.aborted) reply = { id, speaker, at: Math.max(0, now() - c.startedAt), text: content, rev: 0 };
      }
    } finally {
      await stream?.return();
      signal.removeEventListener('abort', finish);
      finish();
    }
  }

  async function respond(c, member, { callId, botId, generation, turnId, row }) {
    const current = new AbortController();
    const signal = AbortSignal.any([member.controller.signal, current.signal]);
    if (member.inactive || signal.aborted || generation !== member.view.generation || member.latest !== turnId) return;
    member.current = current;
    function state(status, reason) {
      if (signal.aborted) return;
      member.view.status = status;
      if (reason) member.view.reason = reason;
      else delete member.view.reason;
      announce(callId);
    }
    let failure = 'botUnavailable';
    try {
      const bot = (await roster(c.channelId, c.workspaceId)).find(b => b.id === botId);
      if (!bot) return state('error', failure);
      const { target, reason, route } = await check(bot, c);
      if (reason) return state('error', reason);
      if (signal.aborted || member.latest !== turnId || !member.lines.some(l => l.id === row.id)) return;
      member.view.fallback = route?.displayFallback ?? route?.fallback;
      state('thinking');
      const prompt = [bot.persona, `You are ${member.view.name} in a live call. Reply naturally in the speaker’s language, in brief conversational sentences. Do not use Markdown, lists or URLs.
You have no tools. Never assert unverified facts about code or data. When verification or work is needed, say you will check and report back later. Do not claim you already did it.`,
        `If no answer is needed, return only ${SILENT_MARK}. Respond to the line marked > in this transcript:`,
        ...member.lines.map(l => (l.id === row.id ? '> ' : '  ') + l.line)].filter(Boolean).join('\n');
      let stream, text;
      if (!target) {
        try {
          stream = await callReply({ ...route, prompt, signal });
          route.modelAvailable?.(true);
          member.view.fallback = undefined;
        } catch (error) {
          if (signal.aborted) return;
          const limit = error.code === 'credit_exhausted';
          const key = [401, 402, 403].includes(error.status) ||
            ['unauthenticated', 'not_plus', 'model_unavailable', 'no_key'].includes(error.code);
          if (limit) route.noteLimit(error.resetAt);
          if (error.code === 'model_unavailable') route.modelAvailable(false);
          member.view.fallback = limit || key ? { reason: limit ? 'limit' : 'key', resetAt: error.resetAt ?? null } : undefined;
          announce(callId);
          if ((limit || key) && error.code !== 'model_unavailable') void route.endpoint.refreshAccount?.();
        }
      }
      if (!stream) {
        const agent = target ?? await resolveTarget(host, bot);
        if (!agent || signal.aborted) return state('error', failure);
        const result = await host.internalCall({
          ...agent, kind: 'callBot', botId, signal, cwd: os.homedir(), locale: host.currentLocale?.(),
          model: bot.model || undefined, effort: bot.effort || undefined,
          billing: turnBilling({ workspaceId: c.workspaceId, bot: true, internal: true }),
          timeoutMs: 60_000, prompt,
        });
        if (signal.aborted) return;
        if (result.aborted && result.reason === 'timeout') return state('listening');
        if (result.aborted) return state('error', failure);
        text = replyText([result.text]);
        if (!text) return state('listening');
      }
      failure = 'tts';
      await speak(c, member, turnId, { text, stream, signal });
      state('listening');
    } catch { state('error', failure); }
    finally {
      if (member.current === current) {
        member.current = null;
        if (!signal.aborted) member.addressed = false;
      }
    }
  }

  function hearing(callId) {
    const c = calls.get(callId);
    if (!c) return;
    for (const member of c.members.values()) {
      if (member.inactive) continue;
      member.latest = null;
      member.current?.abort();
      member.view.status = 'hearing';
    }
    announce(callId);
  }
  voice.onSpeech?.(hearing);

  function onHumanDrop(callId) {
    const c = calls.get(callId);
    if (!c) return;
    let changed = false;
    for (const member of c.members.values()) {
      if (member.view.status !== 'hearing' || member.latest) continue;
      member.view.status = 'listening';
      member.addressed = false;
      changed = true;
    }
    if (changed) announce(callId);
  }

  function onHumanFinal({ callId, row }) {
    const c = calls.get(callId);
    if (!c || row.phase !== 'final' || row.speaker.kind !== 'person' || !row.text.trim() || c.seen.has(row.id)) return;
    c.seen.add(row.id);
    if (!c.members.size) return;
    const alone = rooms.onlyPerson(callId, row.speaker.id === OWNER ? null : row.speaker.id);
    const matched = alone ? null : calledNames(row.text, c.members.values());
    for (const member of c.members.values()) {
      if (member.inactive || row.at < member.since) continue;
      const continued = member.addressed && (member.current || member.view.status === 'hearing');
      member.current?.abort();
      member.latest = null;
      remember(member, row);
      if (matched && !matched.has(member.view.name) && (matched.size || !continued)) {
        member.addressed = false;
        member.view.status = 'listening';
        announce(callId);
        continue;
      }
      member.addressed = true;
      const { botId, generation } = member.view;
      const turn = { callId, botId, generation, turnId: ++c.turn, row };
      member.latest = turn.turnId;
      c.tail = c.tail.then(() => respond(c, member, turn));
    }
    return c.tail;
  }

  function end(callId) {
    const c = calls.get(callId);
    calls.delete(callId);
    for (const member of c?.members.values() ?? []) member.controller.abort();
    voice.endBots(callId);
  }
  return { start, run, live, onHumanFinal, onHumanDrop, refreshReplies, end };
}
