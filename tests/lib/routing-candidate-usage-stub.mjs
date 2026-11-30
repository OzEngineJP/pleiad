import { el } from '../../web/dom.mjs';

export function createCandidateUsage(slot) {
  return {
    paint(lines, separator) {
      slot.replaceChildren(...lines.map(({ text, strong, login, check }) => {
        const line = el('small', strong ? 'rt-strong' : null, text);
        for (const [action, suffix] of [[login, ''], [check, ' rt-recheck']]) {
          if (!action) continue;
          const button = el('button', 'btn link rt-relogin' + suffix, action.label);
          button.setAttribute('aria-label', action.accessibleName);
          if (action.checking) button.setAttribute('aria-disabled', 'true');
          button.onclick = action.run;
          line.append(separator, button);
        }
        return line;
      }));
    },
    unmount() { slot.replaceChildren(); },
  };
}
