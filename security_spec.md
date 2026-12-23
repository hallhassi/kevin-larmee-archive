# Security Specification — Drawing Archive (Public + Approved Editors + Owner)

## 1. Data Invariants & Role Tiers
- **Owner (`isOwner()`)**: Verified Google user with email `blaise.larmee@gmail.com`. Full CRUD on `drawings`, `collections`, `tags`, `archiveMeta`, and `approvedUsers` (except `locked` collections cannot be deleted).
- **Approved Editor (`isApprovedEditor()`)**: Verified Google user whose lowercase email exists at `/approvedUsers/{emailKey}`.
  - Can read all non-trashed `drawings`, `collections`, `tags`, `archiveMeta`, and only their own `/approvedUsers/{ownEmail}` doc.
  - Can create, edit (`name`, `drawingIds`, `lastViewedAt`), and delete unlocked, non-trashed `collections` and `tags`.
  - Can apply/remove tags (`tagIds` only) on non-trashed `drawings`.
  - **Cannot** create, trash, restore, or delete `drawings`, **cannot** read trashed records, **cannot** read or list other users' emails in `/approvedUsers`, **cannot** modify `archiveMeta`.
- **Public / Unapproved User**:
  - Read-only access to non-trashed `drawings`, `collections`, `tags`, and `archiveMeta`.
  - Zero write permissions anywhere; cannot read trashed records or `/approvedUsers`.

## 2. The "Dirty Dozen" Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated drawing write**: Anonymous user attempts to create/update/delete `/drawings/d1`.
2. **Approved editor photo deletion**: Approved user attempts `delete` on `/drawings/d1`.
3. **Approved editor photo trashing**: Approved user attempts `update` setting `trashed: true` on `/drawings/d1`.
4. **Approved editor reading Trash**: Approved or public user attempts `list` on `/drawings` without `trashed == false` filter or `get` on a trashed drawing.
5. **Email spoofing**: Unverified token (`email_verified: false`) with email `blaise.larmee@gmail.com` attempts write to `/approvedUsers/x@y.com`.
6. **PII blanket list on `/approvedUsers`**: Approved user attempts `list` on `/approvedUsers` or `get` on `/approvedUsers/other@gmail.com`.
7. **Self-approval escalation**: Non-owner attempts to create `/approvedUsers/attacker@gmail.com`.
8. **Shadow field injection**: Approved user attempts to create a collection with extra field `isAdmin: true`.
9. **Locked collection tampering**: Approved user attempts to create a collection with `locked: true` or delete the locked `original` collection.
10. **Owner ID spoofing**: Approved user creates a tag with `ownerId: 'someone-else'` instead of `request.auth.uid`.
11. **Value poisoning / resource exhaustion**: Approved user updates collection `name` with a 10,000-character string or invalid type (`name: 123`).
12. **Timestamp forging**: Any user creates/updates a document with client timestamp instead of `request.time`.
