import { t } from '../../../i18n.mjs';
import type { WorkspaceClient } from '../workspace-client';

// i18n-dynamic: workspacePages.sharing.
export const label = (name: string, values?: Record<string, string | number>) => t(`workspacePages.sharing.${name}`, values);

/** What a person can do on a page, from the lowest. The number is what Plus keeps (0 is "no access"). */
export const levels = ['read', 'comment', 'edit', 'share'] as const;
export type Level = typeof levels[number];
export const levelName = (access: number) => access <= 0 ? 'none' : levels[Math.min(access, levels.length) - 1];

export type Policy = { webPublishing: boolean; guestInvites: boolean };
export type Publication = { publication_id: string; view_id: string | null; expires_at: string | null; include_children: boolean; indexable: boolean };
// Plus names the people it lists (member name, else the part of the email before @; null once they left); the raw user ID is never shown
export type Guest = { invite_id: string; used_by: string | null; used_by_name?: string | null; expires_at: string; access: string; include_children: boolean };
export type Settings = { policy: Policy; publicDelivery?: boolean; publications: Publication[]; guests: Guest[] };
export type Grant = { principal_kind: string; principal: string; name?: string | null; access: number };
export type MemberDefault = { access: number | null; inherited: number | null; effective: number };
export type Grants = { restricted: boolean; grants: Grant[]; memberDefault?: MemberDefault | null };
export type Candidates = {
  people: { uid: string; name: string }[]; roles: { role: string; name: string }[];
  invite: { email: string; allowed: boolean } | null;
};
export type Invitation = { invite_id: string; mailto: string; link: string };
export type Published = { publication_id: string; url: string };

export type Sender = <T>(action: string, body?: unknown, id?: string, signal?: AbortSignal) => Promise<T>;

export function sender(client: WorkspaceClient, pageId: string): Sender {
  return (action, body, id, signal) => client.request('pageSharing', { action, pageId, id, body }, { signal });
}

/** What the person is told when Plus refuses or cannot answer. The server decides; this only names why. */
export function failure(error: unknown) {
  const { status, code, message } = error as { status?: number; code?: string; message?: string };
  // Plus puts the reason in `message` (its `code` stays conflict/forbidden); the browser and the desktop relay both carry it through
  const reason = (name: string) => code === name || message === name;
  if (reason('share_lockout')) return 'lockout';
  if (reason('publication_expired')) return 'publicationExpired';
  if (reason('publication_scope')) return 'publicationScope';
  return status === 403 ? 'forbidden' : status === 503 ? 'unavailable' : 'failed';
}

export const date = (value: string) => new Date(value).toLocaleString();
