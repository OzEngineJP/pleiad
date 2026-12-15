// ホストの状態の語（HostState）の正本。core/protocol.mjs が再公開し、画面（web/）・Plus・スマホはこの語に合わせる。
// 画面の 8 分類（web/host-connection.mjs の HOST_STATES）は、この語に「なぜそうなったか」を足したもの（承認待ち・サインインが必要は
// どちらも no-access で、案内の文だけが違う）。画面の語から HostState への写しはここの hostStateOf だけ。
// web/ は core/ を読めないので、core と web の両方が読めるこのファイルに置く（純粋な定数と関数だけ）。

/** ホストの状態。ready=つながって使える / starting=起きる途中・つなぐ途中 / stopped=止まっている（起こせる） / unreachable=届かない / no-access=入れない / update-required=版が合わない */
export const HOST_STATE_WORDS = Object.freeze(['ready', 'starting', 'stopped', 'unreachable', 'no-access', 'update-required']);

// 画面の 8 分類 + ready → HostState
const OF_SCREEN = Object.freeze({
  ready: 'ready',
  connecting: 'starting',
  offline: 'unreachable',
  'cloud-stopped': 'stopped',
  'approval-required': 'no-access',
  'sign-in-required': 'no-access',
  'no-access': 'no-access',
  'update-required': 'update-required',
  error: 'unreachable',
});

/** 画面の状態の語を HostState に直す。知らない語は届かない（unreachable）として扱う */
export function hostStateOf(screenState) {
  return Object.hasOwn(OF_SCREEN, screenState) ? OF_SCREEN[screenState] : 'unreachable';
}

/** HostState の語か */
export const isHostState = (value) => HOST_STATE_WORDS.includes(value);
