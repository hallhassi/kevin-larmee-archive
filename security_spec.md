# Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. Every document in `drawings`, `collections`, `tags`, and `archiveMeta` belongs strictly to a single verified Firebase Auth user (`ownerId == request.auth.uid`, `email_verified == true`).
2. `ownerId` and `createdAt` are immutable after creation; `createdAt == request.time` on create and `updatedAt == request.time` on create and update.
3. No shadow/ghost fields are permitted (`hasAll` + `hasOnly` on create; action-scoped `affectedKeys().hasOnly(...)` on update).
4. Document IDs are strictly validated via `isValidId()` (`^[a-zA-Z0-9_\-]+$`, `<= 128` chars) on single-document operations (`get`, `create`, `update`, `delete`).
5. All strings and arrays enforce strict upper bounds (`tagIds.size() <= 100`, `drawingIds.size() <= 5000`, every string length bounded).
6. The locked `original` collection (`existing().locked == true`) cannot have its `drawingIds`, `name`, `locked`, or `trashed` modified or be deleted by standard client mutations (only `lastViewedAt` / `updatedAt` may update).

## 2. The Dirty Dozen Payloads (Must Return PERMISSION_DENIED)
1. Unauthenticated read/list on `/drawings`.
2. Authenticated user with `email_verified: false` creating a drawing.
3. Authenticated user setting `ownerId` to another user's UID on create.
4. Authenticated user reading/listing another user's `drawings`, `collections`, `tags`, or `archiveMeta`.
5. Shadow field injection (`isAdmin: true` or `ghost: 1`) on `drawings` create or update.
6. Client-forged `createdAt` timestamp (not equal to `request.time`) on create.
7. Mutating immutable `ownerId` or `createdAt` during update.
8. Oversized string (`originalPath` > 1000 chars or `name` > 160 chars) on create/update.
9. Oversized or invalid-type array (`tagIds.size() > 100` or `tagIds: [123]`).
10. Invalid document ID poisoning (`../../../evil` or >128 chars).
11. Mutating `drawingIds`, `name`, or deleting a locked collection (`locked: true`).
12. Creating/updating `/archiveMeta/{otherUid}` where path `{ownerId} != request.auth.uid`.
