// 通話の画面の部品（新方式）。つなぐ側は subscribe(onView) で受けた View を CallScreen に渡し、
// 押されたことは dispatch({ requestId, action, value }) で受け取る。旧方式の画面とは並べず、入れ替えは別に行う。
export { CallScreen } from './CallScreen';
export { CallWindow, type CallWindowProps } from './CallWindow';
export { CallCard, IncomingCard, IncomingCards, MiniWindow } from './compact';
export { HostUpdateNotice, shownRows, type Dispatch } from './parts';
export type { StreamSource } from './stage';
