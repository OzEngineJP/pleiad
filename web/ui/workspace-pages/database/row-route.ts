import { createContext } from 'react';

export type DatabasePageOptions = {
  heading?: {
    title: string; parentId: string | null; parent: string;
    autoFocus: boolean; onBlur: () => void; onDraft?: (text: string | null) => void; rename: (title: string) => Promise<unknown>;
  };
  initialRowId?: string;
};

/** Expanding a panel changes the address while keeping its view and body mounted. */
export const RowRoute = createContext<{
  expanded?: string;
  side?: string;
  open: (id: string, direct?: boolean) => void;
  toSide: (database: string, row: string) => void;
  back: () => void;
} | null>(null);
