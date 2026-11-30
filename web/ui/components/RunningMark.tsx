import { ARC_PATH } from '../../run-arc-path.mjs';

export function RunningMark() {
  return <span className="run" aria-hidden="true"><svg viewBox="0 0 14 14"><path d={ARC_PATH} /></svg></span>;
}
