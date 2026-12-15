import { desktopBridge } from '../shell-bridge.mjs';
// 各映像に片方向の接続を 1 本。音声と元の track の寿命は所有画面に残す。
const gatherLimit = 5000;
async function description(pc, local) {
  await pc.setLocalDescription(local);
  if (pc.iceGatheringState !== 'complete') await new Promise((resolve, reject) => {
    const timer = setTimeout(reject, gatherLimit);
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        resolve();
      }
    };
  });
  return pc.localDescription.toJSON();
}

function videos(view) {
  const keys = new Map();
  for (const tile of view.tiles) {
    if (!tile.streamKey) continue;
    for (const kind of ['camera', 'screen']) {
      if (tile.media[kind]) keys.set(kind + ':' + tile.streamKey, { tile, kind });
    }
  }
  return keys;
}

function videoLinks(send, redraw, fail) {
  const links = new Map();
  function drop(key) {
    links.get(key)?.pc.close();
    links.delete(key);
  }
  function reset() {
    for (const key of links.keys()) drop(key);
  }
  function start(key, track, offer) {
    drop(key);
    const pc = new RTCPeerConnection({ iceServers: [] });
    const link = { pc, track, stream: null };
    links.set(key, link);
    const current = () => links.get(key) === link;
    pc.onconnectionstatechange = () => { if (current() && pc.connectionState === 'failed') fail(); };
    async function connect() {
      if (track) {
        pc.addTransceiver(track, { direction: 'sendonly' });
      } else {
        pc.ontrack = event => {
          if (!current() || event.track.kind !== 'video') return;
          link.stream = new MediaStream([event.track]);
          redraw();
        };
        await pc.setRemoteDescription(offer);
      }
      const local = await description(pc, track ? await pc.createOffer() : await pc.createAnswer());
      if (current()) send(key, local);
    }
    connect().catch(() => { if (current()) fail(); });
  }
  return {
    reset,
    stream: (key, kind) => links.get(kind + ':' + key)?.stream,
    sync(view, snapshot) {
      const keys = videos(view);
      for (const key of links.keys()) if (!keys.has(key)) drop(key);
      if (!snapshot) return;
      for (const [key, { tile, kind }] of keys) {
        const track = tile.id === view.self ? snapshot.local[kind]
          : snapshot.peers.find(p => p.id === tile.id)?.streams[kind]?.getVideoTracks()[0];
        if (track !== links.get(key)?.track) {
          if (track) start(key, track);
          else drop(key);
        }
      }
    },
    receive({ streamKey, description }) {
      if (description.type === 'offer') return start(streamKey, null, description);
      const link = links.get(streamKey);
      link?.pc.setRemoteDescription(description).catch(() => {
        if (links.get(streamKey) === link) fail();
      });
    },
  };
}

// 画像の URL と認証は所有画面だけが扱う。画像が読めないときは名前の頭文字を残す。
async function readFace(url) {
  const response = await fetch(url);
  if (!response.ok) return;
  const blob = await response.blob();
  if (!blob.size || blob.size > 384 * 1024 || !/^image\/(png|jpeg|webp|gif)$/.test(blob.type)) return;
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

function sendFaces(send, read) {
  const seen = new Set();
  let selfUrl, selfVersion = 0;
  return (view, person) => {
    function add(uid, version, url) {
      const key = JSON.stringify([uid, version]);
      if (!url || seen.has(key)) return;
      seen.add(key);
      read(url).then(src => {
        if (src && (uid !== null || version === selfVersion)) send([{ uid, version, src }]);
      }).catch(() => { /* 読めない画像は頭文字 */ });
    }
    if (person.src !== selfUrl) {
      selfUrl = person.src;
      selfVersion++;
      if (selfUrl) add(null, selfVersion, selfUrl);
      else send([]);
    }
    function member({ uid, avatarVersion }) {
      if (!uid || !avatarVersion) return;
      add(uid, avatarVersion, uid === person.uid ? person.src : person.url?.(uid, avatarVersion));
    }
    view.people.forEach(member);
    view.tiles.forEach(member);
    view.rings.forEach(member);
    view.candidates?.forEach(member);
    for (const { author } of view.chatRows) member(author);
    for (const { speaker } of view.rows) {
      if (speaker.kind === 'person') member({ uid: speaker.id, avatarVersion: speaker.avatarVersion });
    }
  };
}

// controller の onEnd から end を呼び、onClosed で脇のカードに戻す。
export function createDesktopWindow(controller, { bridge = desktopBridge(globalThis)?.callWindow, onClosed, getPerson, read = readFace } = {}) {
  let faces, picker;
  let ref, last, unsubscribe, requestedMode, ending = false;
  const results = new Map();
  const send = (type, data) => { if (ref) bridge.send(ref, type, data); };
  const media = videoLinks((streamKey, description) => send('media', { ...ref, streamKey, description }),
    null, () => end('media'));
  function clear() {
    ref = null;
    picker?.onCancel();
    picker = null;
    unsubscribe?.();
    faces = unsubscribe = last = null;
    requestedMode = null;
    ending = false;
    results.clear();
    media.reset();
  }
  function end(reason = 'leave') {
    if (!ref || ending) return;
    picker?.onCancel();
    ending = true;
    media.reset();
    send('end', { callId: ref.callId, reason });
  }
  function update(view) {
    if (ending) return;
    if (!ref || view.callId !== ref.callId) return end('changed');
    if (requestedMode) {
      const mode = requestedMode;
      requestedMode = null;
      if (view.mode !== mode) {
        void controller.dispatch({ requestId: crypto.randomUUID(), action: mode === 'mini' ? 'minimize' : 'restore', value: null });
        return;
      }
    }
    const next = { ...view, ...ref };
    if (!view.permissions.chat) {
      next.chatRows = [];
      if (next.tab === 'chat') next.tab = null;
    }
    if (!view.permissions.invite) next.candidates = [];
    if (!view.permissions.bots) next.botChoices = [];
    if (last && next.revision === last.revision + 1) {
      const patch = { ...ref, revision: next.revision };
      for (const key of new Set([...Object.keys(last), ...Object.keys(next)])) {
        if (JSON.stringify(last[key]) !== JSON.stringify(next[key])) patch[key] = next[key];
      }
      send('patch', patch);
    } else send('view', next);
    last = next;
    if (getPerson) faces(next, getPerson());
    media.sync(next, controller.media?.());
  }
  const off = bridge?.listen((source, type, data) => {
    if (!ref || source.windowId !== ref.windowId || source.callId !== ref.callId) return;
    if (type === 'closed') {
      clear();
      onClosed?.(source);
    } else if (ending) return;
    else if (type === 'ready') {
      picker?.onCancel();
      last = null;
      media.reset();
      unsubscribe?.();
      const root = globalThis.document?.documentElement;
      send('appearance', { lang: root?.lang, theme: root?.dataset.theme ||
        (globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') });
      unsubscribe = controller.subscribe(update);
    } else if (type === 'picked') {
      if (!picker || data.requestId !== picker.requestId) return;
      if (data.id === null) return picker.onCancel();
      const source = picker.sources?.find(item => item.id === data.id);
      if (source) picker.onPick(source);
    } else if (type === 'media') media.receive(data);
    else if (type === 'action') {
      const { requestId, action, value } = data;
      const replay = results.has(requestId);
      if (!replay) results.set(requestId, controller.dispatch({ requestId, action, value }));
      results.get(requestId).then(result => {
        if (ref?.windowId !== source.windowId) return;
        send('result', result);
        if (!replay && result.ok && (action === 'leave' || action === 'close')) end(action);
      });
    }
  });
  return {
    pick(value) {
      if (!last || ending) return value?.onCancel();
      picker = value;
      send('picker', value && { requestId: value.requestId, sources: value.sources });
    },
    async open(request) {
      if (!bridge) return false;
      // 所有画面の React と同じインスタンスからアカウントを読む。
      if (!getPerson && globalThis.document) {
        void import(/* @vite-ignore */ '../generated/react.mjs').then(({ getSelfPerson }) => {
          getPerson = getSelfPerson;
          if (last && !ending) faces(last, getPerson());
        }).catch(() => { /* 顔を取得できないときも別窓を開く */ });
      }
      const next = await bridge.open(request).catch(() => null);
      if (!next) return false;
      if (next.windowId !== ref?.windowId) {
        clear();
        ref = next;
        faces = sendFaces(data => {
          if (!ending && ref === next) send('faces', data);
        }, read);
      }
      requestedMode = request.mode;
      if (last) update(last);
      return true;
    },
    end,
    dispose() { end('dispose'); clear(); off?.(); },
  };
}

export function connectCallDisplay(bridge, render, appearance, setPerson) {
  const images = new Map();
  let self;
  const { ref } = bridge;
  let view, picker = null;
  const pending = new Map();
  function dispatch(action) {
    const { requestId } = action;
    if (!pending.has(requestId)) pending.set(requestId, Promise.withResolvers());
    const { promise } = pending.get(requestId);
    bridge.send('action', { ...action, ...ref });
    return promise;
  }
  const draw = () => { if (view) render(view, dispatch, media.stream, picker); };
  const media = videoLinks((streamKey, description) => bridge.send('media', { ...ref, streamKey, description }),
    draw, () => dispatch({ requestId: crypto.randomUUID(), action: 'close', value: null }));
  const ready = () => bridge.send('ready', ref);
  bridge.listen((type, data) => {
    if (type === 'result') {
      pending.get(data.requestId)?.resolve(data);
      pending.delete(data.requestId);
      return;
    }
    if (type === 'picker') {
      const reply = id => bridge.send('picked', { ...ref, requestId: data.requestId, id });
      picker = data && {
        sources: data.sources,
        onCancel: () => reply(null),
        onPick: ({ id }) => { if (data.sources?.some(source => source.id === id)) reply(id); },
      };
      return draw();
    }
    if (type === 'faces') {
      if (!data.length) self = undefined;
      for (const { uid, version, src } of data) {
        if (uid === null) self = src;
        else images.set(JSON.stringify([uid, version]), src);
      }
      setPerson({ src: self, url: (uid, version) => images.get(JSON.stringify([uid, version])) });
      return;
    }
    if (type === 'appearance') return appearance(data);
    if (type === 'media') return media.receive(data);
    if (type !== 'view' && type !== 'patch') return;
    if (type === 'patch' && (!view || view.revision + 1 !== data.revision)) return ready();
    view = type === 'view' ? data : { ...view, ...data };
    media.sync(view);
    draw();
  });
  ready();
  return media.reset;
}
