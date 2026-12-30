// パスの無い絵（会話の中の画像・Mermaid の図）に付いたコメント・書き込みを、印を描き込んだ PNG にする
// （web/chat-annotations.mjs）と、送るときにそれを添付する流れ（web/composer/chat-delivery.mjs）。
// 1. どの絵を PNG にするか（picturePlan）・名前（pictureName）
// 2. 描いて縮める（renderPicture）: 印の位置・色・大きさ、大きすぎる絵の縮小、描けないときは null
// 3. 会話の DOM から絵を探して PNG にする（annotatePictures）: 画像・Mermaid、作れない絵は入れない
// 4. 送る: パスの無い絵にコメントして送ると PNG が 1 枚付き、文に添付の番号が入る／パスのあるものには付かない／
//    PNG にできなくても送れる
import { createChatDelivery } from "../../web/composer/chat-delivery.mjs";
import { createConversationRequests, createConversationWrites, createConversationDelivery } from "../../web/ui/data/conversation-writes.mjs";
import { picturePlan, pictureName, parseChatId, renderPicture, annotatePictures } from "../../web/chat-annotations.mjs";
import { filePlans, filePictureName, inkEntries } from "../../web/preview-ink.mjs";
import { portRows } from '../lib/conversation-rows.mjs';

export const name = "chat-annotations";
export const title = "パスの無い絵のコメント: 印を描き込んだ PNG を送る発言に添付する";

const IMG_FILE = "chat:2026-12-17T05:05:00.000Z:image:1";
const IMG2_FILE = "chat:2026-12-17T05:07:00.000Z:image:2";
const MERMAID_FILE = "chat:2026-12-17T05:05:00.000Z:mermaid:1";
const VISUAL_FILE = "chat:2026-12-17T05:05:00.000Z:visual:1";
const DOC_FILE = "chat:2026-12-17T05:05:00.000Z:doc:1";

const chatImage = { id: "p", file: IMG_FILE, path: "", name: "画像", fileKind: "image", view: "render", kind: "area", x: 0.05, y: 0.05, w: 0.2, h: 0.1, text: "ここを直す", ref: { time: "14:05", what: "image", n: 1 } };
const chatMermaidLines = { id: "q", file: MERMAID_FILE, path: "", name: "図", fileKind: "text", view: "render", kind: "lines", x: 0, y: 0, w: 1, h: 0.1, l1: 6, l2: 6, lines: 12, clip: "A --> B", text: "矢印が逆", ref: { time: "14:05", what: "mermaid", n: 1 } };
const chatMermaidPoint = { id: "m", file: MERMAID_FILE, path: "", name: "図", fileKind: "text", view: "render", kind: "point", x: 0.5, y: 0.5, w: 0, h: 0, text: "ここが変", ref: { time: "14:05", what: "mermaid", n: 1 } };
const chatVisual = { id: "v", file: VISUAL_FILE, path: "", name: "可視化", fileKind: "html", view: "render", kind: "point", x: 0.5, y: 0.5, w: 0, h: 0, text: "ここ", ref: { time: "14:05", what: "visual", n: 1 } };
const chatImageSource = { id: "s", file: IMG_FILE, path: "", name: "画像", fileKind: "image", view: "source", kind: "point", x: 0.5, y: 0.5, w: 0, h: 0, text: "ソース", ref: { time: "14:05", what: "image", n: 1 } };
const chatDoc = { id: "d", file: DOC_FILE, path: "", name: "文書", fileKind: "text", view: "render", kind: "point", x: 0.5, y: 0.5, w: 0, h: 0, text: "ここ", ref: { time: "14:05", what: "doc", n: 1 } };
const area = { id: "a", file: "D:/work/figure.png", path: "D:/work/figure.png", name: "figure.png", fileKind: "image", view: "render", kind: "area", x: 0.05, y: 0.05, w: 0.2, h: 0.1, text: "ここの色を薄く" };
const inkLine = { t: "line", c: "red", pts: [[10, 20], [30, 40]] };
const inkRect = { t: "rect", c: "ink", x: 5, y: 6, w: 7, h: 8 };

// ---- 試験用のブラウザーの部品（canvas・getComputedStyle・FileReader）の差し替え。必ず restore する
function stubCanvas({ blobSize = () => 100, failDraw = false, noBlob = false, noCtx = false } = {}) {
  const created = [];
  const calls = [];
  const prevCanvas = globalThis.OffscreenCanvas;
  const prevCss = globalThis.getComputedStyle;
  const vars = {
    "--surface-qr": "#ffffff", "--tag-red": "#ff0000", "--line-blue": "#0000ff",
    "--surface-console": "#eeeeee", "--ink-console": "#111111", "--ink": "#0a0a0a", "--font": "TestFont",
  };
  globalThis.getComputedStyle = () => ({ getPropertyValue: name => vars[name] ?? "" });
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      created.push(this);
    }
    getContext() {
      if (noCtx) return null;
      const c = {};
      const rec = name => (...args) => calls.push({ name, args, strokeStyle: c.strokeStyle, lineWidth: c.lineWidth, fillStyle: c.fillStyle, font: c.font });
      for (const method of ["beginPath", "roundRect", "moveTo", "lineTo", "stroke", "arc", "fill", "fillText"]) c[method] = rec(method);
      c.drawImage = (...args) => {
        if (failDraw) throw new DOMException("tainted", "SecurityError");
        calls.push({ name: "drawImage", args });
      };
      return c;
    }
    async convertToBlob() {
      return noBlob ? null : new Blob([new Uint8Array(Math.max(1, Math.round(blobSize(this))))], { type: "image/png" });
    }
  };
  return {
    created, calls,
    restore() {
      if (prevCanvas === undefined) delete globalThis.OffscreenCanvas; else globalThis.OffscreenCanvas = prevCanvas;
      if (prevCss === undefined) delete globalThis.getComputedStyle; else globalThis.getComputedStyle = prevCss;
    },
  };
}

async function withCanvas(opts, fn) {
  const stub = stubCanvas(opts);
  try { return await fn(stub); } finally { stub.restore(); }
}

const strokes = (calls, style) => calls.filter(c => c.name === "stroke" && c.strokeStyle === style);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- 送る流れ（createChatDelivery）の試験用の道具立て
const picturesOf = async args => {
  const out = picturePlan(args.notes, args.ink, args.scope).map(p => ({
    id: p.id, name: pictureName(p, args.locale),
    blob: new Blob([new Uint8Array(120)], { type: "image/png" }), width: 1200, height: 700,
    commentIds: p.marks.map(m => m.id),
  }));
  // パスのあるファイルは、開いているプレビューに頼める（capture がある）ときだけ PNG にする
  if (args.capture) {
    for (const plan of filePlans(args.notes, inkEntries(args.scope, args.ink, args.inkMeta))) {
      const shot = await args.capture({ scope: args.scope, id: plan.id, view: plan.view });
      if (!shot?.blob) continue;
      out.push({ id: plan.id, name: filePictureName(plan, args.locale), blob: shot.blob,
        width: shot.width, height: shot.height, commentIds: plan.commentIds });
    }
  }
  return out;
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
function makeDelivery({ current = "chat", comments = [], ink = new Map(), inkMeta = new Map(), ordered = [], annotate = null, failAttach = false, capture = null } = {}) {
  const calls = [];
  const sent = [];
  const cleared = [];
  const annotateCalls = [];
  const syncs = [];
  const uploads = new Map();
  let uploadSeq = 0;
  const prompt = { value: "直して" };
  const settingsError = { textContent: "" };
  const slashHint = { textContent: "" };
  const send = { disabled: false };
  const request = async (command, args = {}, options) => {
    calls.push({ command, args });
    if (command === "sendMessage") {
      const payload = options?.prepareSend ? await options.prepareSend(args, async (_name, fallback) => fallback, 0) : args;
      sent.push(payload);
      return { id: payload.messageId, args: payload, at: new Date().toISOString(), status: "queued" };
    }
    if (command === "attachStart") {
      if (failAttach) throw new Error("offline");
      const uploadId = `up-${++uploadSeq}`;
      uploads.set(uploadId, { name: args.name, size: args.size, received: 0 });
      return { uploadId, chunkBytes: 512 * 1024, received: 0 };
    }
    if (command === "attachChunk") {
      const u = uploads.get(args.uploadId);
      if (u && args.offset === u.received) u.received += Buffer.from(args.data ?? "", "base64").length;
      return { received: u?.received ?? 0 };
    }
    if (command === "attachFinish") {
      const u = uploads.get(args.uploadId);
      return { path: `C:/uploads/${u.name}`, bytes: u.size, kind: "image" };
    }
    if (command === "attachCancel") {
      uploads.delete(args.uploadId);
      return {};
    }
    if (command === "listMessages") return [];
    return {};
  };
  const transport = { generation: 1, request };
  const previewComments = {
    get: scope => (scope === current ? comments : []),
    snapshot: scope => ({ comments: new Set(comments.map(c => JSON.stringify(c))), ink, inkMeta }),
    clearSent: (scope, snapshot) => cleared.push({ scope, snapshot }),
    inkEntries: scope => scope === current ? inkEntries(scope, ink, inkMeta) : [],
    ...(capture ? { capture } : {}),
  };
  // 実際の annotatePictures は document から絵を探すので、Node の試験では picturePlan の結果から PNG を返す
  const annotatePicturesPort = async (args) => {
    annotateCalls.push(args);
    if (annotate) return annotate(args);
    return picturesOf(args);
  };
  const ports = {
    get conversationRows() { return portRows(ports); },
    $: id => ({ prompt, settingsError, slashHint, send }[id] ?? null),
    current,
    busy: false,
    loadingSession: null,
    freshSessionId: null,
    retiredHere: () => false,
    placeHold: () => false,
    uploadBlockReason: () => null,
    composerWait: { held: false, blocksSend: () => false },
    chatEdit: { active: false },
    shellComposer: { active: false, blocked: false },
    submittingMessages: new Set(),
    orderedAttachments: () => ordered,
    previewComments,
    annotatePictures: annotatePicturesPort,
    transport,
    hostTransport: transport,
    conversationRequests: createConversationRequests((...a) => transport.request(...a)),
    createConversationDelivery,
    createConversationWrites,
    readStorage: null,
    modalChild: null,
    saveDraft: async () => {},
    draftRevision: "rev-1",
    drafts: new Map(),
    persistDraft: async () => {},
    dropSuggestion: () => {},
    noteSent: () => "sent-1",
    chatRecall: { sent: () => {} },
    renderAttached: () => {},
    fitPrompt: () => {},
    slashSkills: { close: () => {} },
    completionNotifications: { requestPermission: () => {} },
    composerSelection: () => ({ session: { id: current, backend: "fake", cwd: "D:/work" }, draft: null, backend: "fake" }),
    prefs: {},
    peekVocab: () => null,
    vocabCwd: () => "",
    selectedMode: () => "",
    cwd: "D:/work",
    sessions: [{ id: current, backend: "fake", cwd: "D:/work", agentLocale: "ja" }],
    mainHostId: () => "",
    plusHost: null,
    mainView: { syncOutboxRows: () => {} },
    paintOutbox: () => {},
    // 本物（web/composer/main-composer.mjs の syncRunState）と同じく、送信中の会話は送るボタンを押せなくする
    syncRunState: () => {
      send.disabled = ports.submittingMessages.has(ports.current);
      syncs.push({ disabled: send.disabled, submitting: [...ports.submittingMessages], prompt: prompt.value });
    },
    provisionalByMessage: new Map(),
    provisionalPresent: a => a,
    composerEditor: { attachmentKeys: () => new Set() },
    attachedKey: p => `p:${p}`,
    attached: [],
    slowClient: { recordSubmitWait: () => {} },
    limitOp: async () => ({}),
    schedules: { disarm: () => {}, armed: () => undefined },
    paintArmed: () => {},
    notify: () => {},
    sys: () => {},
    canCompactHere: () => true,
  };
  const delivery = createChatDelivery(ports);
  delivery.initDelivery();
  delivery.initSender();
  return {
    submit: (o = { at: null }) => delivery.submit(o),
    calls, sent, cleared, annotateCalls, syncs, uploads, prompt, ports, send,
    attachCommands: () => calls.filter(c => c.command.startsWith("attach")).map(c => c.command),
  };
}

export default async function (t) {
  // ================ 1. どの絵を PNG にするか・名前
  t.ok("chat:<時刻>:<種類>:<番号> を分ける", same(parseChatId(IMG_FILE), { at: "2026-12-17T05:05:00.000Z", what: "image", n: 1 }) && parseChatId("D:/work/a.png") === null && parseChatId("") === null);

  const notes = [chatImage, chatMermaidLines, chatMermaidPoint, area, chatDoc, chatImageSource, chatVisual];
  const ink = new Map([
    [`chat|${IMG_FILE}|render`, [inkLine]],
    [`chat|${MERMAID_FILE}|source`, [inkLine]],
    [`other|${IMG_FILE}|render`, [inkLine]],
    [`chat|D:/work/figure.png|render`, [inkRect]],
    [`chat|${VISUAL_FILE}|render`, [inkLine]],
    [`chat|${IMG2_FILE}|render`, [inkRect]],
  ]);
  const plans = picturePlan(notes, ink, "chat");
  t.ok("PNG にするのは、パスの無い画像・Mermaid の図のコメントと書き込みだけ（パスのあるもの・行のコメント・ソース・文書・可視化・別の会話は入れない）",
    plans.length === 3 && plans.every(p => p.id !== "D:/work/figure.png" && p.id !== VISUAL_FILE && !p.id.includes(":doc:")), JSON.stringify(plans.map(p => p.id)));
  t.ok("画像のコメントは範囲の印が番号 1 で入り、書き込みも付く",
    plans[0].id === IMG_FILE && plans[0].what === "image" && plans[0].ref?.what === "image" &&
      same(plans[0].marks, [{ id: "p", n: 1, kind: "area", x: 0.05, y: 0.05, w: 0.2, h: 0.1 }]) && plans[0].ink.length === 1 && plans[0].ink[0].c === "red",
    JSON.stringify(plans[0]));
  t.ok("Mermaid の点のコメントは番号 3（送るコメントの列での番号）で入り、ソースの書き込みは入らない",
    plans[1].id === MERMAID_FILE && plans[1].what === "mermaid" &&
      same(plans[1].marks, [{ id: "m", n: 3, kind: "point", x: 0.5, y: 0.5, w: 0, h: 0 }]) && plans[1].ink.length === 0,
    JSON.stringify(plans[1]));
  t.ok("書き込みだけの絵も 1 件として入る（印は無い）", plans[2].id === IMG2_FILE && plans[2].what === "image" && plans[2].marks.length === 0 && plans[2].ink.length === 1 && plans[2].ref === null, JSON.stringify(plans[2]));
  t.ok("可視化（iframe の中）のコメントと書き込みは PNG にしない", picturePlan([chatVisual], new Map([[`chat|${VISUAL_FILE}|render`, [inkLine]]]), "chat").length === 0);
  t.ok("コメントも書き込みも無ければ何も作らない", picturePlan([], new Map(), "chat").length === 0 && picturePlan([area, chatDoc], new Map(), "chat").length === 0);

  t.ok("添付の名前は絵の指し方から作る（日本語・英語）",
    pictureName(plans[0], "ja") === "回答の画像1-コメント.png" && pictureName(plans[1], "ja") === "回答の図1-コメント.png" &&
      pictureName(plans[0], "en") === "reply-image-1-comment.png" && pictureName(plans[1], "en") === "reply-diagram-1-comment.png",
    [pictureName(plans[0], "ja"), pictureName(plans[1], "ja"), pictureName(plans[0], "en"), pictureName(plans[1], "en")].join(" / "));

  // ================ 2. 描いて縮める（renderPicture）
  const source = { name: "source" };
  await withCanvas({}, async (stub) => {
    const shot = await renderPicture({
      source, dw: 1200, dh: 700,
      ink: [inkLine, inkRect],
      marks: [{ n: 1, kind: "area", x: 60, y: 35, w: 120, h: 70 }],
      element: {},
    });
    const c = stub.calls;
    t.ok("1200×700 の絵をそのまま描いて PNG を返す", shot?.width === 1200 && shot?.height === 700 && shot.blob instanceof Blob && shot.blob.type === "image/png" && stub.created.length === 1,
      JSON.stringify({ w: shot?.width, h: shot?.height, n: stub.created.length }));
    t.ok("絵を描く（drawImage）", same(c.find(x => x.name === "drawImage")?.args, [source, 0, 0, 1200, 700]));
    t.ok("書き込みの線は halo の上に色（--tag-red）で重ねる",
      same(c.find(x => x.name === "moveTo")?.args, [10, 20]) && same(c.find(x => x.name === "lineTo")?.args, [30, 40]) &&
        strokes(c, "#ffffff").some(s => s.lineWidth === 7) && strokes(c, "#ff0000").some(s => s.lineWidth === 3), JSON.stringify(c.filter(x => x.name === "stroke")));
    t.ok("書き込みの四角は --ink の色で描く", same(c.find(x => x.name === "roundRect")?.args, [5, 6, 7, 8, 3]) && strokes(c, "#0a0a0a").some(s => s.lineWidth === 3));
    t.ok("範囲の印は丸い四角で --line-blue の線、番号の札は丸（unit = 1200/800 = 1.5）",
      same(c.filter(x => x.name === "roundRect")[1]?.args, [60, 35, 120, 70, 9]) && strokes(c, "#0000ff").some(s => s.lineWidth === 3) &&
        same(c.find(x => x.name === "arc")?.args, [60, 35, 16.5, 0, Math.PI * 2]), JSON.stringify(c.filter(x => x.name === "roundRect" || x.name === "arc")));
    t.ok("番号の札は面の色で塗って番号を書き、字は --font の太字", c.some(x => x.name === "fill" && x.fillStyle === "#eeeeee") &&
      c.some(x => x.name === "fillText" && same(x.args, ["1", 60, 35]) && x.fillStyle === "#111111" && x.font === "700 18px TestFont"),
      JSON.stringify(c.filter(x => x.name === "fillText")));
  });

  await withCanvas({}, async (stub) => {
    const shot = await renderPicture({ source, dw: 4800, dh: 2400, element: {} });
    t.ok("大きい絵は長い辺が 2400 に収まるよう縮める（4800×2400 → 2400×1200）",
      shot?.width === 2400 && shot?.height === 1200 && same(stub.calls.find(x => x.name === "drawImage")?.args, [source, 0, 0, 2400, 1200]),
      JSON.stringify({ w: shot?.width, h: shot?.height, draw: stub.calls.find(x => x.name === "drawImage")?.args }));
  });

  await withCanvas({ blobSize: canvas => (canvas.width > 1000 ? 5000 : 100) }, async (stub) => {
    const shot = await renderPicture({ source, dw: 1200, dh: 700, maxBytes: 1000, element: {} });
    t.ok("上限（maxBytes）を超えるときはもう半分に縮める（1200×700 → 600×350）", shot?.width === 600 && shot?.height === 350 && shot.blob.size <= 1000 && stub.created.length === 2,
      JSON.stringify({ w: shot?.width, h: shot?.height, created: stub.created.map(x => [x.width, x.height]) }));
  });

  t.ok("大きさが 0 の絵は作らない", (await renderPicture({ source, dw: 0, dh: 100, element: {} })) === null);
  await withCanvas({ noBlob: true }, async () => {
    t.ok("PNG にできなければ null", (await renderPicture({ source, dw: 100, dh: 100, element: {} })) === null);
  });
  await withCanvas({ noCtx: true }, async () => {
    t.ok("canvas の 2d が取れなければ null", (await renderPicture({ source, dw: 100, dh: 100, element: {} })) === null);
  });
  await withCanvas({ failDraw: true }, async () => {
    let threw = false;
    try { await renderPicture({ source, dw: 100, dh: 100, element: {} }); } catch { threw = true; }
    t.ok("汚れた canvas（drawImage が投げる）は投げて伝える（annotatePictures が受け止める）", threw);
  });

  // ================ 3. 会話の DOM から絵を探して PNG にする（annotatePictures）
  const img = { tagName: "IMG", naturalWidth: 1200, naturalHeight: 700 };
  const mermaidImg = { tagName: "IMG", getAttribute: n => ({ width: "800", height: "400" }[n] ?? null), naturalWidth: 800, naturalHeight: 400 };
  // md-mermaid の中は .code-block > .md-mermaid-preview > img.md-mermaid-image（子をたどって探す）
  const mermaidItem = { tagName: "MD-MERMAID", children: [{ tagName: "DIV", children: [{ tagName: "DIV", children: [mermaidImg] }] }] };

  await withCanvas({}, async (stub) => {
    const found = [];
    const out = await annotatePictures({
      scope: "chat", notes: [chatImage], ink: new Map([[`chat|${IMG_FILE}|render`, [inkLine]]]), locale: "ja", root: {},
      findItem: (id, root) => { found.push([id, root]); return img; },
    });
    const c = stub.calls;
    t.ok("画像のコメントと書き込みから PNG を 1 枚作り、コメントの id を返す",
      out.length === 1 && out[0].id === IMG_FILE && out[0].name === "回答の画像1-コメント.png" && out[0].width === 1200 && out[0].height === 700 &&
        same(out[0].commentIds, ["p"]) && out[0].blob instanceof Blob, JSON.stringify(out.map(x => ({ ...x, blob: undefined }))));
    t.ok("絵は findChatItem で会話の DOM から探す", found.length === 1 && found[0][0] === IMG_FILE && typeof found[0][1] === "object");
    t.ok("範囲の印は絵の大きさに掛けた位置に描く（0.05×1200=60, 0.05×700=35, 0.2×1200=240, 0.1×700=70）",
      same(c.find(x => x.name === "drawImage")?.args, [img, 0, 0, 1200, 700]) &&
        same(c.filter(x => x.name === "roundRect")[0]?.args, [60, 35, 240, 70, 9]) && same(c.find(x => x.name === "fillText")?.args, ["1", 60, 35]),
      JSON.stringify(c.filter(x => x.name === "roundRect" || x.name === "fillText")));
    t.ok("書き込みも描く", c.some(x => x.name === "moveTo" && same(x.args, [10, 20])) && strokes(c, "#ff0000").length > 0);
  });

  await withCanvas({}, async (stub) => {
    const out = await annotatePictures({
      scope: "chat", notes: [chatMermaidPoint], locale: "ja", root: {},
      findItem: () => mermaidItem,
    });
    const c = stub.calls;
    t.ok("Mermaid の図は img の width・height の属性を大きさにして PNG にする",
      out.length === 1 && out[0].name === "回答の図1-コメント.png" && out[0].width === 800 && out[0].height === 400 && same(out[0].commentIds, ["m"]) &&
        same(c.find(x => x.name === "drawImage")?.args, [mermaidImg, 0, 0, 800, 400]), JSON.stringify(out.map(x => ({ ...x, blob: undefined }))));
    t.ok("点の印は割合の位置に描く（0.5×800=400, 0.5×400=200、札の半径 11）",
      same(c.find(x => x.name === "arc")?.args, [400, 200, 11, 0, Math.PI * 2]) && same(c.find(x => x.name === "fillText")?.args, ["1", 400, 200]) && c.every(x => x.name !== "roundRect"),
      JSON.stringify(c.filter(x => x.name === "arc" || x.name === "fillText")));
  });

  await withCanvas({}, async () => {
    const out = await annotatePictures({ scope: "chat", notes: [chatImage], locale: "en", root: {}, findItem: () => img });
    t.ok("英語の会話は英語の添付の名前にする", out.length === 1 && out[0].name === "reply-image-1-comment.png", JSON.stringify(out.map(x => x.name)));
  });

  await withCanvas({}, async (stub) => {
    let asked = false;
    const out = await annotatePictures({ scope: "chat", notes: [chatVisual], locale: "ja", root: {}, findItem: () => { asked = true; return { tagName: "IFRAME" }; } });
    t.ok("可視化（iframe の中）は絵として扱わず、絵を探しにも行かない", out.length === 0 && !asked && stub.created.length === 0);
  });
  await withCanvas({}, async (stub) => {
    const out = await annotatePictures({ scope: "chat", notes: [chatImage], locale: "ja", root: {}, findItem: () => ({ tagName: "IFRAME" }) });
    t.ok("会話の要素に img が無い（iframe など）画像は描けないので入れない", out.length === 0 && stub.created.length === 0);
  });
  await withCanvas({}, async (stub) => {
    const broken = { tagName: "IMG", naturalWidth: 0, naturalHeight: 0 };
    const a = await annotatePictures({ scope: "chat", notes: [chatImage], root: {}, findItem: () => broken });
    const b = await annotatePictures({ scope: "chat", notes: [chatImage], root: {}, findItem: () => null });
    t.ok("読み込めていない絵・会話に無い絵は入れない", a.length === 0 && b.length === 0 && stub.created.length === 0);
  });
  await withCanvas({ failDraw: true }, async () => {
    let out = null;
    let threw = false;
    try { out = await annotatePictures({ scope: "chat", notes: [chatImage], root: {}, findItem: () => img }); } catch { threw = true; }
    t.ok("外の origin で canvas が汚れるなど描けない絵は、投げずに入れない（送る側は文だけを送る）", !threw && Array.isArray(out) && out.length === 0, JSON.stringify(out));
  });
  await withCanvas({}, async () => {
    const second = { ...chatImage, id: "p2", file: "chat:2026-12-17T05:06:00.000Z:image:1", ref: { time: "14:06", what: "image", n: 1 } };
    const out = await annotatePictures({ scope: "chat", notes: [chatImage, second], locale: "ja", root: {}, findItem: () => img });
    t.ok("同じ名前になる 2 枚は後に -2 を付ける", out.length === 2 && out[0].name === "回答の画像1-コメント.png" && out[1].name === "回答の画像1-コメント-2.png",
      JSON.stringify(out.map(x => x.name)));
  });
  await withCanvas({}, async (stub) => {
    const out = await annotatePictures({
      scope: "chat", notes: [area, chatImageSource], root: {},
      findItem: () => { throw new Error("パスのあるもの・ソースのコメントは絵を探さない"); },
    });
    t.ok("パスのあるコメント・ソースのコメントは絵を探さず、何も作らない", out.length === 0 && stub.created.length === 0);
  });
  t.ok("会話の DOM が無い（document の無い Node）では何も作らず空を返す", (await annotatePictures({ scope: "chat", notes: [chatImage] })).length === 0);
  // パスのあるファイル（書き込み・コメントの札）は、開いているプレビューに頼んで PNG にする
  {
    const asks = [];
    const meta = { path: "D:/work/figure.png", name: "figure.png", fileKind: "image", dw: 1000, dh: 500 };
    const out = await annotatePictures({
      scope: "chat", notes: [area], ink: new Map([[`chat|D:/work/figure.png|render`, [inkRect]]]),
      inkMeta: new Map([[`chat|D:/work/figure.png|render`, meta]]), locale: "ja", root: null,
      capture: async ask => { asks.push(ask); return { blob: new Blob([new Uint8Array(10)], { type: "image/png" }), width: 640, height: 320 }; },
    });
    t.ok("パスのあるファイルは capture で PNG を作り、ファイル名と commentIds を付ける",
      out.length === 1 && out[0].id === "D:/work/figure.png" && out[0].name === "figure-コメント.png"
        && out[0].width === 640 && out[0].commentIds.join(",") === "a"
        && asks.length === 1 && same(asks[0], { scope: "chat", id: "D:/work/figure.png", view: "render", items: [inkRect] }),
      JSON.stringify({ out: out.map(p => ({ id: p.id, name: p.name, commentIds: p.commentIds })), asks }));
    const none = await annotatePictures({
      scope: "chat", notes: [area], ink: new Map([[`chat|D:/work/figure.png|render`, [inkRect]]]),
      inkMeta: new Map([[`chat|D:/work/figure.png|render`, meta]]), locale: "en", root: null,
      capture: async () => null,
    });
    t.ok("プレビューが PNG を作れなければ入れない（送る側は文だけ）", none.length === 0, JSON.stringify(none));
  }

  // ================ 4. 送るときに PNG を添付する（createChatDelivery）
  const savedFileReader = globalThis.FileReader;
  globalThis.FileReader = class {
    readAsDataURL(blob) {
      blob.arrayBuffer().then(buf => {
        this.result = `data:${blobType(blob)};base64,${Buffer.from(buf).toString("base64")}`;
        this.onload?.();
      }, err => { this.error = err; this.onerror?.(); });
    }
  };
  const blobType = blob => blob.type || "application/octet-stream";
  try {
    // ---- パスの無い絵にコメントして送ると、PNG が 1 枚付き、文に添付の番号が入る
    {
      const inkMap = new Map([[`chat|${IMG_FILE}|render`, [inkLine]]]);
      const h = makeDelivery({ comments: [chatImage], ink: inkMap });
      await h.submit();
      const expected = [
        "直して",
        "",
        "[コメント 1 件]",
        "- コメント 1（14:05 の回答の画像 1・添付の画像 1・画像の範囲・左上（x 5%・y 5%・幅 20%・高さ 10%））: 「ここを直す」",
        "",
        "[添付] C:/uploads/回答の画像1-コメント.png",
      ].join("\n");
      t.ok("送る文に「添付の画像 1」と添付の行が入る", h.sent.length === 1 && h.sent[0].prompt === expected, JSON.stringify(h.sent[0]?.prompt));
      t.ok("送る発言に PNG が 1 枚付く（普段の画像の添付と同じ経路）",
        same(h.sent[0]?.attachments, [{ path: "C:/uploads/回答の画像1-コメント.png", name: "回答の画像1-コメント.png", mime: "image/png" }]),
        JSON.stringify(h.sent[0]?.attachments));
      const start = h.calls.find(c => c.command === "attachStart");
      t.ok("添付は画像（image/png）として会話に上げる（宛先は sessionId だけで、hostId は付けない）",
        start?.args.name === "回答の画像1-コメント.png" && start?.args.mime === "image/png" && start?.args.size === 120 && start?.args.sessionId === "chat" && !("hostId" in start.args),
        JSON.stringify(start?.args));
      t.ok("添付は 1 回だけ（attachStart・attachChunk・attachFinish）", same(h.attachCommands(), ["attachStart", "attachChunk", "attachFinish"]) && h.uploads.size === 1, JSON.stringify(h.attachCommands()));
      t.ok("コメントと書き込みの写しを annotatePictures に渡す",
        h.annotateCalls.length === 1 && h.annotateCalls[0].scope === "chat" && h.annotateCalls[0].locale === "ja" &&
          h.annotateCalls[0].notes.length === 1 && h.annotateCalls[0].ink === inkMap, JSON.stringify(h.annotateCalls.map(a => ({ ...a, notes: a.notes.length, ink: a.ink?.size }))));
      t.ok("送ったコメントと書き込みは消し、入力欄を空にする",
        h.cleared.length === 1 && h.cleared[0].scope === "chat" && h.cleared[0].snapshot.comments.has(JSON.stringify(chatImage)) && h.cleared[0].snapshot.ink === inkMap && h.prompt.value === "",
        JSON.stringify({ cleared: h.cleared.length, prompt: h.prompt.value }));
      t.ok("消す書き込みは添付の PNG にした絵の分だけ（pictures に添付けた絵の鍵が入る）",
        h.cleared[0].snapshot.pictures instanceof Set && h.cleared[0].snapshot.pictures.size === 1 && h.cleared[0].snapshot.pictures.has(IMG_FILE),
        JSON.stringify([...(h.cleared[0].snapshot.pictures ?? [])]));
    }

    // ---- パスのあるファイルに書き込み（線・四角）があると、書き込みも送る文に入り、プレビューに頼んで PNG を 1 枚付ける
    {
      const inkMap = new Map([[`chat|D:/work/figure.png|render`, [inkRect]]]);
      const inkMeta = new Map([[`chat|D:/work/figure.png|render`, { path: "D:/work/figure.png", name: "figure.png", fileKind: "image", dw: 1000, dh: 500 }]]);
      const captureCalls = [];
      const capture = async (ask) => { captureCalls.push(ask); return { blob: new Blob([new Uint8Array(120)], { type: "image/png" }), width: 1000, height: 500 }; };
      const h = makeDelivery({ comments: [area], ink: inkMap, inkMeta, capture });
      await h.submit();
      const expected = [
        "直して",
        "",
        "[コメント 1 件・書き込み 1 件]",
        "- コメント 1（D:/work/figure.png・添付の画像 1・画像の範囲・左上（x 5%・y 5%・幅 20%・高さ 10%））: 「ここの色を薄く」",
        "- 書き込み 1（D:/work/figure.png・添付の画像 1・四角・左上（x 1%・y 1%・幅 1%・高さ 2%））",
        "",
        "[添付] C:/uploads/figure-コメント.png",
      ].join("\n");
      t.ok("パスのあるファイルの書き込みも送る文に入り、PNG の番号が付く（添付の画像 1）", h.sent.length === 1 && h.sent[0].prompt === expected, JSON.stringify(h.sent[0]?.prompt));
      t.ok("パスのあるファイルの PNG を 1 枚添付する（プレビューに capture を頼み、ファイル名は -コメント）",
        same(h.sent[0]?.attachments, [{ path: "C:/uploads/figure-コメント.png", name: "figure-コメント.png", mime: "image/png" }])
          && captureCalls.length === 1 && same(captureCalls[0], { scope: "chat", id: "D:/work/figure.png", view: "render" }),
        JSON.stringify({ attachments: h.sent[0]?.attachments, captureCalls }));
      t.ok("annotatePictures に書き込みのファイルの情報（inkMeta）と capture を渡す",
        h.annotateCalls.length === 1 && h.annotateCalls[0].inkMeta === inkMeta && typeof h.annotateCalls[0].capture === "function",
        JSON.stringify(h.annotateCalls.map(a => ({ inkMeta: a.inkMeta?.size, capture: typeof a.capture }))));
      t.ok("送ったコメントと書き込みは写しのとおり消す",
        h.cleared.length === 1 && h.cleared[0].snapshot.ink === inkMap && h.cleared[0].snapshot.inkMeta === inkMeta
          && h.cleared[0].snapshot.pictures?.has("D:/work/figure.png"),
        JSON.stringify({ cleared: h.cleared.length, pictures: [...(h.cleared[0]?.snapshot.pictures ?? [])] }));
    }

    // ---- パスのあるファイルの書き込みだけ（コメント無し）でも送れる
    {
      const inkMap = new Map([[`chat|D:/work/figure.png|render`, [inkLine]]]);
      const inkMeta = new Map([[`chat|D:/work/figure.png|render`, { path: "D:/work/figure.png", name: "figure.png", fileKind: "image", dw: 1000, dh: 500 }]]);
      const capture = async () => ({ blob: new Blob([new Uint8Array(120)], { type: "image/png" }), width: 1000, height: 500 });
      const h = makeDelivery({ comments: [], ink: inkMap, inkMeta, capture });
      await h.submit();
      const expected = [
        "直して",
        "",
        "[書き込み 1 件]",
        "- 書き込み 1（D:/work/figure.png・添付の画像 1・線・左上（x 1%・y 4%・幅 2%・高さ 4%））",
        "",
        "[添付] C:/uploads/figure-コメント.png",
      ].join("\n");
      t.ok("コメントが無く書き込みだけでも送れる（文に書き込みの行、PNG を 1 枚）",
        h.sent.length === 1 && h.sent[0].prompt === expected, JSON.stringify(h.sent[0]?.prompt));
    }

    // ---- パスのあるものには付かない
    {
      const h = makeDelivery({ comments: [area] });
      await h.submit();
      const expected = [
        "直して",
        "",
        "[コメント 1 件]",
        "- コメント 1（D:/work/figure.png・画像の範囲・左上（x 5%・y 5%・幅 20%・高さ 10%））: 「ここの色を薄く」",
      ].join("\n");
      t.ok("パスのあるものは文だけで送り、添付の番号も付かない", h.sent.length === 1 && h.sent[0].prompt === expected && !h.sent[0].prompt.includes("添付の画像"), JSON.stringify(h.sent[0]?.prompt));
      t.ok("パスのあるものは PNG を作らず（annotatePictures も呼ばず）、添付も上げない", h.sent[0].attachments === undefined && h.attachCommands().length === 0 && h.annotateCalls.length === 0,
        JSON.stringify({ attachments: h.sent[0].attachments, commands: h.attachCommands(), annotate: h.annotateCalls.length }));
    }

    // ---- パスの無い絵のコメントも書き込みも無い送信（ほとんどの送信）は、annotatePictures を呼ばず await も挟まない
    {
      const h = makeDelivery();
      const p = h.submit();
      t.ok("対象が無い送信は annotatePictures を呼ばず、待たずに入力欄を空にする", h.annotateCalls.length === 0 && h.prompt.value === "",
        JSON.stringify({ annotate: h.annotateCalls.length, prompt: h.prompt.value }));
      await p;
      t.ok("対象が無い送信はそのまま送られる（添付なし）", h.sent.length === 1 && h.sent[0].prompt === "直して" && h.sent[0].attachments === undefined && h.attachCommands().length === 0,
        JSON.stringify({ prompt: h.sent[0]?.prompt, attachments: h.sent[0]?.attachments }));
    }

    // ---- 可視化（iframe の中）のコメントは文だけで送り、PNG は作らない
    {
      const h = makeDelivery({ comments: [chatVisual], ink: new Map([[`chat|${VISUAL_FILE}|render`, [inkLine]]]) });
      await h.submit();
      t.ok("可視化のコメント・書き込みは PNG にせず、annotatePictures も呼ばない",
        h.annotateCalls.length === 0 && h.attachCommands().length === 0 && h.sent.length === 1 && !h.sent[0].prompt.includes("添付の画像") && h.sent[0].attachments === undefined,
        JSON.stringify({ annotate: h.annotateCalls.length, prompt: h.sent[0]?.prompt, attachments: h.sent[0]?.attachments }));
    }

    // ---- PNG を作って送る間は送信中と同じ見せ方にし、終わったら入力欄を空にして送る
    {
      const gate = deferred();
      const inkMap = new Map([[`chat|${IMG_FILE}|render`, [inkLine]]]);
      const h = makeDelivery({ comments: [chatImage], ink: inkMap, annotate: async (args) => { await gate.promise; return picturesOf(args); } });
      const p = h.submit();
      t.ok("PNG を待つ間は送信中（送信中の会話に入り、送るボタンが押せなくなる）",
        h.annotateCalls.length === 1 && h.ports.submittingMessages.has("chat") && h.send.disabled && h.prompt.value === "直して",
        JSON.stringify({ annotate: h.annotateCalls.length, submitting: [...h.ports.submittingMessages], disabled: h.send.disabled, prompt: h.prompt.value }));
      gate.resolve();
      await p;
      t.ok("待ちが終わると送信中が解け、入力欄を空にして送る",
        !h.send.disabled && h.ports.submittingMessages.size === 0 && h.prompt.value === "" && h.sent.length === 1 &&
          h.sent[0].prompt.includes("添付の画像 1") && h.sent[0].prompt.includes("[添付] C:/uploads/回答の画像1-コメント.png"),
        JSON.stringify({ disabled: h.send.disabled, submitting: [...h.ports.submittingMessages], prompt: h.prompt.value, sent: h.sent[0]?.prompt }));
    }

    // ---- PNG を待つ間に入力欄へ打った字は消えない（revision が変わるので、送った時の文で入力欄を空にしない）
    {
      const gate = deferred();
      const inkMap = new Map([[`chat|${IMG_FILE}|render`, [inkLine]]]);
      const h = makeDelivery({ comments: [chatImage], ink: inkMap, annotate: async (args) => { await gate.promise; return picturesOf(args); } });
      const p = h.submit();
      // 待つ間に入力欄へ打った（input のたびに saveDraftSoon が draftRevision を新しい値にする）
      h.prompt.value = "直して\n続きも打った";
      h.ports.draftRevision = "rev-2";
      gate.resolve();
      await p;
      t.ok("PNG を待つ間に入力欄へ打った字は消えない（送るのは押した時の文）",
        h.prompt.value === "直して\n続きも打った" && h.ports.draftRevision === "rev-2" && h.sent.length === 1 &&
          h.sent[0].prompt.startsWith("直して\n\n[コメント 1 件]") && h.sent[0].prompt.includes("添付の画像 1"),
        JSON.stringify({ prompt: h.prompt.value, revision: h.ports.draftRevision, sent: h.sent[0]?.prompt }));
    }

    // ---- 別のホストの会話でも、添付の宛先は普段の添付と同じ（sessionId だけを渡し、hostId を付けない）
    {
      const h = makeDelivery({ current: "remote-chat", comments: [chatImage], ink: new Map([[`remote-chat|${IMG_FILE}|render`, [inkLine]]]) });
      await h.submit();
      const start = h.calls.find(c => c.command === "attachStart");
      t.ok("別のホストの会話の添付も sessionId だけを渡す（hostId を付けない。ホストは host-router が会話のホストで決める）",
        start?.args.sessionId === "remote-chat" && !("hostId" in (start?.args ?? {})) && same(h.attachCommands(), ["attachStart", "attachChunk", "attachFinish"]) &&
          h.sent.length === 1 && h.sent[0].prompt.includes("添付の画像 1"),
        JSON.stringify({ args: start?.args, commands: h.attachCommands(), sent: h.sent[0]?.prompt }));
    }

    // ---- PNG にできなくても送れる（annotatePictures が投げる）
    {
      const h = makeDelivery({ comments: [chatImage], annotate: async () => { throw new Error("canvas unavailable"); } });
      let threw = false;
      try { await h.submit(); } catch { threw = true; }
      const expected = [
        "直して",
        "",
        "[コメント 1 件]",
        "- コメント 1（14:05 の回答の画像 1・画像の範囲・左上（x 5%・y 5%・幅 20%・高さ 10%））: 「ここを直す」",
      ].join("\n");
      t.ok("PNG にできなくても送れる（文だけ・添付の番号なし・例外にしない）", !threw && h.sent.length === 1 && h.sent[0].prompt === expected && h.sent[0].attachments === undefined && h.attachCommands().length === 0,
        JSON.stringify({ threw, prompt: h.sent[0]?.prompt, attachments: h.sent[0]?.attachments }));
      t.ok("PNG にできなくても入力欄は空にして送ったことにする", h.prompt.value === "" && h.cleared.length === 1, JSON.stringify({ prompt: h.prompt.value, cleared: h.cleared.length }));
    }

    // ---- PNG にできなくても送れる（添付のアップロードが失敗する）
    {
      const h = makeDelivery({ comments: [chatImage], failAttach: true });
      let threw = false;
      try { await h.submit(); } catch { threw = true; }
      const expected = [
        "直して",
        "",
        "[コメント 1 件]",
        "- コメント 1（14:05 の回答の画像 1・画像の範囲・左上（x 5%・y 5%・幅 20%・高さ 10%））: 「ここを直す」",
      ].join("\n");
      t.ok("添付を上げられなくても送れる（文だけ・添付の番号なし・例外にしない）", !threw && h.sent.length === 1 && h.sent[0].prompt === expected && h.sent[0].attachments === undefined && same(h.attachCommands(), ["attachStart"]),
        JSON.stringify({ threw, prompt: h.sent[0]?.prompt, attachments: h.sent[0]?.attachments, commands: h.attachCommands() }));
    }

    for (const at of [null, Date.now() + 60000]) {
      const key = `chat|${MERMAID_FILE}|render`;
      const h = makeDelivery({ ink: new Map([[key, [inkLine]]]), failAttach: true });
      const notices = [];
      h.ports.notify = text => notices.push(text);
      await h.submit({ at });
      t.ok(`${at ? "予約" : "通常"}送信で図の添付に失敗したら、書き込みを消さずに知らせる`,
        h.cleared.length === 1 && h.cleared[0].snapshot.ink.size === 0 && notices.length === 1,
        JSON.stringify([h.cleared.length, h.cleared[0]?.snapshot.ink.size, notices]));
    }

    {
      const ok = `chat|${IMG_FILE}|render`, failed = `chat|${MERMAID_FILE}|render`;
      const h = makeDelivery({ ink: new Map([[ok, [inkLine]], [failed, [inkLine]]]),
        annotate: async args => (await picturesOf(args)).filter(pic => pic.id === IMG_FILE) });
      await h.submit();
      t.ok("画像の一部しか作れなかったら、添付できた画像の書き込みだけを消す",
        same([...h.cleared[0].snapshot.ink.keys()], [ok]));
    }

    // ---- 既に画像の添付があるときは、その次から数える
    {
      const ordered = [{ name: "a.png", path: "D:/work/a.png", kind: "image", mime: "image/png" }];
      const h = makeDelivery({ comments: [chatImage], ordered });
      await h.submit();
      const expected = [
        "直して",
        "",
        "[コメント 1 件]",
        "- コメント 1（14:05 の回答の画像 1・添付の画像 2・画像の範囲・左上（x 5%・y 5%・幅 20%・高さ 10%））: 「ここを直す」",
        "",
        "[添付] D:/work/a.png",
        "[添付] C:/uploads/回答の画像1-コメント.png",
      ].join("\n");
      t.ok("既に画像の添付があれば「添付の画像 2」になる", h.sent.length === 1 && h.sent[0].prompt === expected, JSON.stringify(h.sent[0]?.prompt));
      t.ok("PNG は今の添付の後ろに付く", same(h.sent[0]?.attachments?.map(a => a.path), ["D:/work/a.png", "C:/uploads/回答の画像1-コメント.png"]),
        JSON.stringify(h.sent[0]?.attachments));
    }

    // ---- 書き込みだけのパスの無い絵にも PNG を付ける（コメントが無いので文には番号を入れない）
    {
      const inkMap = new Map([[`chat|${IMG_FILE}|render`, [inkLine]]]);
      const h = makeDelivery({ comments: [], ink: inkMap });
      await h.submit();
      t.ok("書き込みだけのパスの無い絵にも PNG が 1 枚付く",
        h.sent.length === 1 && h.sent[0].prompt === "直して\n\n[添付] C:/uploads/回答の画像1-コメント.png" &&
          same(h.sent[0]?.attachments?.map(a => a.path), ["C:/uploads/回答の画像1-コメント.png"]),
        JSON.stringify({ prompt: h.sent[0]?.prompt, attachments: h.sent[0]?.attachments }));
    }
  } finally {
    if (savedFileReader === undefined) delete globalThis.FileReader; else globalThis.FileReader = savedFileReader;
  }
}
