// 子の窓の中身。View の mode で、通話の窓（full）と小窓（mini）を描き分ける。
import { CallWindow, type CallWindowProps } from './CallWindow';
import { MiniWindow } from './compact';

export function CallScreen(props: CallWindowProps) {
  return props.view.mode === 'mini'
    ? <MiniWindow view={props.view} dispatch={props.dispatch} now={props.now} stream={props.stream} frame={props.frame} />
    : <CallWindow {...props} />;
}
