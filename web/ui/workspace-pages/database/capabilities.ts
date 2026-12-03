import { createContext, useContext } from 'react';
import type { PropertyKind } from './model';
import { useDatabaseQuery, type DatabaseClient } from './queries';

/**
 * The entries a workspace host cannot honour, so the screen does not show them
 * (answer of `capabilities`). An absent flag means allowed: the local store and a browser
 * version that never asks have every entry. This is not `readOnly`: a screen that can write
 * still hides the entries whose save the host would refuse.
 * - propertyKinds: the kinds a new column can take
 * - propertyEdit: renaming a column, editing its options, moving it
 * - propertyChange: changing the kind of an existing column, and editing a formula, relation or rollup.
 *   When absent it follows propertyEdit (the local store has both); a Plus that answers its kinds says true.
 * - propertyRename: renaming an existing column. When absent it follows propertyEdit; a Plus that renames columns says true.
 * - propertyOptions: adding, renaming, recolouring, reordering and deleting the options of a select column (typing a new
 *   value in a cell creates one too). When absent it follows propertyEdit; a Plus with changeOptions says true.
 * - propertyOptionIcons: setting or clearing an option's icon. When absent it follows propertyEdit; a Plus that stores option icons says true.
 * - columnWidths: resizing a column
 * - groupBy: the "group by" setting of a view (on a board, the horizontal lanes)
 * - subItems: the "sub-items" setting of a view (a relation of the database to itself that nests rows under their parent)
 * - viewDelete: deleting a view from the tab menu
 * - filterContains: the kinds of column that can use the "contains" filter
 * - transfer: the import / export entries of the database menu
 * - rowReorderEnd: moving a row after the last row. A host with only "before this row" answers false.
 * - blocks: the entries of the block menu (the "/" menu) a page body can save
 * - structure: creating, deleting and moving pages and databases, and so the entries that do it (new page, child page,
 *   database, delete, drag). A workspace the person can only work inside (a guest of a shared page) answers false.
 * - attachmentTrash: the "ファイルを削除" entry of an image / file block (the file goes to the host's trash and can be brought back). Unlike the
 *   flags above it is opt-in: only `true` shows it, because the local store has no trash (an absent flag hides it).
 */
export type PagesCapabilities = {
  propertyKinds?: PropertyKind[];
  propertyEdit?: boolean;
  propertyChange?: boolean;
  propertyRename?: boolean;
  propertyOptions?: boolean;
  propertyOptionIcons?: boolean;
  columnWidths?: boolean;
  groupBy?: boolean;
  subItems?: boolean;
  viewDelete?: boolean;
  filterContains?: string[];
  transfer?: boolean;
  blocks?: string[];
  structure?: boolean;
  rowReorderEnd?: boolean;
  sharing?: boolean;
  attachmentTrash?: boolean;
};

/** What to show until the host has answered, and when it cannot be asked: only what every host saves. */
export const restricted: PagesCapabilities = {
  propertyKinds: ['text'], propertyEdit: false, propertyChange: false, propertyRename: false, propertyOptions: false, propertyOptionIcons: false, columnWidths: false, groupBy: false, subItems: false, viewDelete: false, filterContains: [], transfer: false,
  rowReorderEnd: false,
  blocks: ['paragraph', 'heading', 'childPage', 'blockquote', 'horizontalRule', 'bulletList', 'orderedList', 'checklistItem', 'codeBlock', 'databaseView'],
};

export const CapabilitiesContext = createContext<PagesCapabilities>({});
export const useCapabilities = () => useContext(CapabilitiesContext);
export const kindAllowed = (capabilities: PagesCapabilities, kind: PropertyKind) =>
  !capabilities.propertyKinds || capabilities.propertyKinds.includes(kind);
export const changeAllowed = (capabilities: PagesCapabilities) =>
  capabilities.propertyChange ?? capabilities.propertyEdit !== false;
export const renameAllowed = (capabilities: PagesCapabilities) =>
  capabilities.propertyRename ?? capabilities.propertyEdit !== false;
export const optionsAllowed = (capabilities: PagesCapabilities) =>
  capabilities.propertyOptions ?? capabilities.propertyEdit !== false;
export const optionIconsAllowed = (capabilities: PagesCapabilities) =>
  capabilities.propertyOptionIcons ?? capabilities.propertyEdit !== false;
export const structureAllowed = (capabilities: PagesCapabilities) => capabilities.structure !== false;
export const blockAllowed = (capabilities: PagesCapabilities, block: string) =>
  !capabilities.blocks || capabilities.blocks.includes(block);

/**
 * Asks the host which entries it can save. A host without the operation (NOT_FOUND) has them all;
 * until the host answers, or when it cannot be asked, only what every host saves is shown.
 */
export function usePagesCapabilities(client: DatabaseClient): PagesCapabilities {
  const query = useDatabaseQuery<PagesCapabilities>(client, 'capabilities', client.readOnly ? null : {});
  if (client.readOnly) return {};
  return query.data ?? ((query.error as { code?: unknown } | undefined)?.code === 'NOT_FOUND' ? {} : restricted);
}
