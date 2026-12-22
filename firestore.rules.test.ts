/**
 * Phase 0 Dirty Dozen Security Test Specification for firestore.rules.
 * Executed against Firebase Emulator when running security rules verification.
 */
export const DIRTY_DOZEN_CASES = [
  { id: 1, name: 'Unauthenticated list on /drawings', expected: 'PERMISSION_DENIED' },
  { id: 2, name: 'Unverified email creating /drawings/abc', expected: 'PERMISSION_DENIED' },
  { id: 3, name: 'Identity spoofing ownerId on /drawings create', expected: 'PERMISSION_DENIED' },
  { id: 4, name: 'Cross-owner get on /archiveMeta/victim', expected: 'PERMISSION_DENIED' },
  { id: 5, name: 'Shadow field injection (ghostField: true) on /tags update', expected: 'PERMISSION_DENIED' },
  { id: 6, name: 'Forged createdAt timestamp on /collections create', expected: 'PERMISSION_DENIED' },
  { id: 7, name: 'Mutating immutable ownerId on /drawings update', expected: 'PERMISSION_DENIED' },
  { id: 8, name: 'Oversized originalPath (>1000 chars) on /drawings', expected: 'PERMISSION_DENIED' },
  { id: 9, name: 'Invalid array element type in tagIds ([42])', expected: 'PERMISSION_DENIED' },
  { id: 10, name: 'Invalid document ID characters on create', expected: 'PERMISSION_DENIED' },
  { id: 11, name: 'Mutating drawingIds or deleting locked original collection', expected: 'PERMISSION_DENIED' },
  { id: 12, name: 'Mismatched archiveMeta path ownerId vs auth.uid', expected: 'PERMISSION_DENIED' },
] as const;
