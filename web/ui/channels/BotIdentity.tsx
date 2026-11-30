import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { Input, Textarea } from '../components/Input';
import { isComposingKey } from '../../keyboard.mjs';

type Labels = {
  name: string;
  namePlaceholder: string;
  persona: string;
  personaPlaceholder: string;
  personaTitle: string;
};

type Actions = {
  commitName: () => void;
  restoreName: () => string;
  resizePersona: () => void;
  commitPersona: (value: string) => void;
};

export function createBotIdentity(createRoot: MountRoot, labels: Labels, actions: Actions) {
  const nameSlot = document.createElement('span');
  nameSlot.style.display = 'contents';
  const personaBlock = document.createElement('div');
  personaBlock.className = 'bp-blk';
  const nameRoot = createRoot(nameSlot);
  const personaRoot = createRoot(personaBlock);
  let nameIn!: HTMLInputElement;
  let persona!: HTMLTextAreaElement;
  flushSync(() => {
    nameRoot.render(<Input className="bp-name" id="botName" type="text" maxLength={64}
      ref={node => { if (node) nameIn = node; }}
      autoComplete="off" spellCheck={false} aria-label={labels.name} placeholder={labels.namePlaceholder}
      onBlur={actions.commitName} onKeyDown={event => {
        if (isComposingKey(event.nativeEvent)) return;
        if (event.key !== 'Enter' && event.key !== 'Escape') return;
        event.preventDefault();
        if (event.key === 'Escape') event.currentTarget.value = actions.restoreName();
        event.currentTarget.blur();
      }} />);
    personaRoot.render(<>
      <h4>{labels.personaTitle}</h4>
      <Textarea className="bp-persona" id="botPersona" rows={3} maxLength={6000}
        ref={node => { if (node) persona = node; }}
        spellCheck={false} aria-label={labels.persona} placeholder={labels.personaPlaceholder}
        onInput={actions.resizePersona} onBlur={event => actions.commitPersona(event.currentTarget.value)} />
    </>);
  });
  return { nameSlot, nameIn, persona, personaBlock };
}
