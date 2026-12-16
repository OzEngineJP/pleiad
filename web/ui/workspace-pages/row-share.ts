import { createContext } from 'react';

/** A row page inside the database row panel registers its share action here, so the panel can put it in the panel's bar. */
export const RowShareRegisterContext = createContext<((share?: () => void) => void) | null>(null);
