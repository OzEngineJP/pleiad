import { ARC_PATH } from '../../run-arc-path.mjs';

export function RunningMark({ title }: { title?: string }) {
  return <span className="run" aria-hidden="true" title={title}><svg viewBox="0 0 14 14"><path d={ARC_PATH} /></svg></span>;
}
