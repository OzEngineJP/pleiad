import { createContext, useContext } from 'react';
import type { PropertyKind } from './model';

/**
 * The entries a workspace host cannot honour, so the screen does not show them
 * (answer of `capabilities`). An absent flag means allowed: the local store and a browser
 * version that never asks have every entry. This is not `readOnly`: a screen that can write
 * still hides the entries whose save the host would refuse.
 * - propertyKinds: the kinds a new column can take
 * - propertyEdit: renaming a column, editing its options, moving it
 * - columnWidths: resizing a column
 * - groupBy: the "group by" setting of a view
 * - filterContains: the kinds of column that can use the "contains" filter
 */
export type PagesCapabilities = {
  propertyKinds?: PropertyKind[];
  propertyEdit?: boolean;
  columnWidths?: boolean;
  groupBy?: boolean;
  filterContains?: string[];
};

/** What to show until the host has answered, and when it cannot be asked: only what every host saves. */
export const restricted: PagesCapabilities = {
  propertyKinds: ['text'], propertyEdit: false, columnWidths: false, groupBy: false, filterContains: [],
};

export const CapabilitiesContext = createContext<PagesCapabilities>({});
export const useCapabilities = () => useContext(CapabilitiesContext);
export const kindAllowed = (capabilities: PagesCapabilities, kind: PropertyKind) =>
  !capabilities.propertyKinds || capabilities.propertyKinds.includes(kind);
