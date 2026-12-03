import { Button } from '../components/Button';

export type AddressSuggestionsProps = {
  suggestions: { path: string }[];
  prefix: string;
  active: number;
  onPick: (path: string) => void;
};

export function AddressSuggestions({ suggestions, prefix, active, onPick }: AddressSuggestionsProps) {
  const lowerPrefix = prefix.toLowerCase();
  return suggestions.map(({ path }, index) => (
    <Button key={index} className="bu-suggestion" role="option" aria-selected={index === active}
      data-index={index} onPointerDown={event => event.preventDefault()} onClick={() => onPick(path)}>
      {path.toLowerCase().startsWith(lowerPrefix)
        ? <><strong>{path.slice(0, prefix.length)}</strong>{path.slice(prefix.length)}</>
        : path}
    </Button>
  ));
}
