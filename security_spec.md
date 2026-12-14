# Security Spec — První kroky

## 1. Data Invariants
1. Every document under `/users/{userId}` belongs strictly to the authenticated user whose `request.auth.uid == userId`.
2. Every `TodoItem` (`/users/{userId}/todos/{todoId}`), `SavedResource` (`/users/{userId}/notes/{noteId}`), `InterviewSession` (`/users/{userId}/interviews/{interviewId}`), and `StarterSession` (`/users/{userId}/starterSessions/{sessionId}`) must reference an existing parent `/users/{userId}` profile owned by `request.auth.uid`, and carry `ownerId == request.auth.uid`.
3. `ownerId` and `createdAt` are immutable once created. `createdAt` and `updatedAt` must equal `request.time`.
4. All string fields enforce explicit `.size()` boundaries matching `firebase-blueprint.json`, and arrays (`items` on `SavedResource`, `messages` on `InterviewSession`, `steps` on `StarterSession`) enforce bounded sizes and map element validation.
5. No unauthenticated reads/writes or cross-user list queries are permitted.

## 2. Dirty Dozen Payloads (Must All Return PERMISSION_DENIED)
1. Unauthenticated read/write to `/users/u1/todos/t1`, `/users/u1/interviews/iv1`, or `/users/u1/starterSessions/s1`.
2. Authenticated as `u2`, attempt to read `/users/u1/interviews/iv1`.
3. Authenticated as `u1`, create `/users/u1/interviews/iv1` with `ownerId: "u2"` (identity spoofing).
4. Authenticated as `u1`, create `/users/u1/interviews/iv1` with shadow field `isAdmin: true`.
5. Authenticated as `u1`, create `/users/u1/todos/t1` with empty `text: ""` or 2KB `text`.
6. Authenticated as `u1`, create `/users/u1/interviews/iv1` with client-forged `createdAt` instead of `request.time`.
7. Authenticated as `u1`, update `/users/u1/interviews/iv1` changing `ownerId` or `createdAt`.
8. Authenticated as `u1`, create `/users/u1/notes/n1` with `kind: "invalid"`.
9. Authenticated as `u1`, create `/users/u1/interviews/iv1` with `messages` containing 125 items (> 120 cap).
10. Authenticated as `u1`, create `/users/u1/starterSessions/` with invalid document ID containing spaces or > 128 chars.
11. Authenticated as `u2`, `list` query on `/users/u1/interviews` or `/users/u1/starterSessions`.
12. Authenticated as `u1`, update `/users/u1` adding unknown field `role: "admin"`.
