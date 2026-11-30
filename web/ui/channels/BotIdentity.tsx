import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { Input, Textarea } from '../components/Input';

type Labels = {
  name: string;
  namePlaceholder: string;
  persona: string;
  personaPlaceholder: string;
  personaTitle: string;
};

export function createBotIdentity(createRoot: MountRoot, labels: Labels) {
  const slot = document.createDocumentFragment();
  const root = createRoot(slot);
  let nameIn!: HTMLInputElement;
  let persona!: HTMLTextAreaElement;
  let personaBlock!: HTMLDivElement;
  flushSync(() => root.render(<>
    <Input className="bp-name" id="botName" type="text" maxLength={64}
      ref={node => { if (node) nameIn = node; }}
      autoComplete="off" spellCheck={false} aria-label={labels.name} placeholder={labels.namePlaceholder} />
    <div className="bp-blk" ref={node => { if (node) personaBlock = node; }}>
      <h4>{labels.personaTitle}</h4>
      <Textarea className="bp-persona" id="botPersona" rows={3} maxLength={6000}
        ref={node => { if (node) persona = node; }}
        spellCheck={false} aria-label={labels.persona} placeholder={labels.personaPlaceholder} />
    </div>
  </>));
  return { nameIn, persona, personaBlock };
}
