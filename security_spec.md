# AsturaChat Firestore Security Specification

## 1. Data Invariants
1. Public profile documents at `/users/{userId}` never store PII (`email`, `phone`, `address`).
2. Private PII lives strictly in `/users/{userId}/private/{docId}` readable and writable only by `userId` (verified `email_verified == true`) or an admin in `/admins/{uid}`.
3. Conversation membership is stored in `/conversations/{conversationId}/members/{memberId}` (subcollection, never unbounded arrays).
4. Messages in `/conversations/{conversationId}/messages/{messageId}` require the sender to be a current member of the parent conversation (`exists(/databases/$(database)/documents/conversations/$(conversationId)/members/$(request.auth.uid))`), and `senderUid == request.auth.uid`.
5. Call sessions cannot leave terminal states (`ended`, `declined`, `missed`) once reached.
6. All document IDs match `^[a-zA-Z0-9_\-]+$` with length `<= 128`, and all timestamps match `request.time`.

## 2. Adversarial Payloads ("Dirty Dozen")
1. Unauthenticated write to `/users/u1` -> `PERMISSION_DENIED`
2. Authenticated write with unverified email (`email_verified: false`) -> `PERMISSION_DENIED`
3. Shadow field injection (`isAdmin: true`) on `/users/u1` -> `PERMISSION_DENIED`
4. Identity spoofing (`uid: "victim"`) on `/users/attacker` -> `PERMISSION_DENIED`
5. Oversized ID (`"a".repeat(200)`) on `/conversations/{id}` -> `PERMISSION_DENIED`
6. PII read of `/users/victim/private/info` by non-owner -> `PERMISSION_DENIED`
7. Blanket list query on `/users/{userId}/private` -> `PERMISSION_DENIED`
8. Non-member reading `/conversations/c1/messages/m1` -> `PERMISSION_DENIED`
9. Non-member posting message with spoofed `senderUid` -> `PERMISSION_DENIED`
10. Updating `createdAt` or `createdBy` on `/conversations/c1` -> `PERMISSION_DENIED`
11. Mutating terminal call status from `ended` back to `ringing` -> `PERMISSION_DENIED`
12. Value poisoning (`body` > 10,000 chars or non-string) on message update -> `PERMISSION_DENIED`
