/**
 * Security rules specification tests covering the "Dirty Dozen" payloads
 * for Public, Approved Editor, and Owner tiers.
 */
export interface DirtyDozenCase {
  id: number;
  name: string;
  actor: 'public' | 'unverified-owner' | 'approved-editor' | 'unapproved-user';
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated drawing write',
    actor: 'public',
    operation: 'delete',
    path: '/drawings/drw_1',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Approved editor cannot delete drawing',
    actor: 'approved-editor',
    operation: 'delete',
    path: '/drawings/drw_1',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Approved editor cannot trash drawing',
    actor: 'approved-editor',
    operation: 'update',
    path: '/drawings/drw_1',
    payload: { trashed: true, trashedAt: 1700000000000 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Public/approved cannot read trashed drawing',
    actor: 'approved-editor',
    operation: 'get',
    path: '/drawings/drw_trashed',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Email spoofing without email_verified rejected',
    actor: 'unverified-owner',
    operation: 'create',
    path: '/approvedUsers/friend@example.com',
    payload: { email: 'friend@example.com', addedBy: 'spoof' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'PII isolation on approvedUsers list',
    actor: 'approved-editor',
    operation: 'list',
    path: '/approvedUsers',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Non-owner cannot self-approve',
    actor: 'unapproved-user',
    operation: 'create',
    path: '/approvedUsers/attacker@example.com',
    payload: { email: 'attacker@example.com', addedBy: 'attacker' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Shadow field rejected on collection create',
    actor: 'approved-editor',
    operation: 'create',
    path: '/collections/col_bad',
    payload: { name: 'test', isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Approved editor cannot delete locked original collection',
    actor: 'approved-editor',
    operation: 'delete',
    path: '/collections/original_owner',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'OwnerId spoofing rejected on tag create',
    actor: 'approved-editor',
    operation: 'create',
    path: '/tags/tag_spoof',
    payload: { ownerId: 'other_uid', name: 'spoof' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Value poisoning oversized name rejected',
    actor: 'approved-editor',
    operation: 'update',
    path: '/collections/col_1',
    payload: { name: 'x'.repeat(500) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Approved editor cannot mutate archiveMeta',
    actor: 'approved-editor',
    operation: 'update',
    path: '/archiveMeta/owner_uid',
    payload: { r2PublicBaseUrl: 'https://evil.example.com' },
    expected: 'PERMISSION_DENIED',
  },
];
