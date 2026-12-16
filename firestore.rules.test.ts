/**
 * Dirty Dozen security-invariant verification cases for firestore.rules.
 * Mirrors the exact constraints enforced in firestore.rules and firebase-blueprint.json.
 */

export interface RuleEvalContext {
  authUid: string | null;
  pathUserId: string;
  docId: string;
}

const VALID_ID_RE = /^[a-zA-Z0-9_\-]+$/;

export function simulateTodoCreateAllowed(
  ctx: RuleEvalContext,
  payload: Record<string, unknown>
): boolean {
  if (!ctx.authUid || ctx.authUid !== ctx.pathUserId) return false;
  if (!VALID_ID_RE.test(ctx.pathUserId) || !VALID_ID_RE.test(ctx.docId)) return false;
  if (ctx.pathUserId.length > 128 || ctx.docId.length > 128) return false;

  const keys = Object.keys(payload);
  const required = ["ownerId", "text", "completed", "createdAt", "updatedAt"];
  const allowed = [...required, "sourceTask", "meta", "dueDate", "time", "color"];
  if (!required.every((k) => keys.includes(k))) return false;
  if (!keys.every((k) => allowed.includes(k))) return false;
  if (payload.ownerId !== ctx.authUid) return false;
  if (typeof payload.text !== "string" || payload.text.length < 1 || payload.text.length > 500) {
    return false;
  }
  if (typeof payload.completed !== "boolean") return false;
  if (payload.createdAt !== "SERVER_TIME" || payload.updatedAt !== "SERVER_TIME") {
    return false;
  }
  return true;
}

export function simulateInterviewCreateAllowed(
  ctx: RuleEvalContext,
  payload: Record<string, unknown>
): boolean {
  if (!ctx.authUid || ctx.authUid !== ctx.pathUserId) return false;
  if (!VALID_ID_RE.test(ctx.pathUserId) || !VALID_ID_RE.test(ctx.docId)) return false;
  if (ctx.pathUserId.length > 128 || ctx.docId.length > 128) return false;

  const keys = Object.keys(payload);
  const required = [
    "ownerId",
    "title",
    "taskStructure",
    "messages",
    "completed",
    "targetDate",
    "createdAt",
    "updatedAt",
  ];
  const allowed = [...required, "summary"];
  if (!required.every((k) => keys.includes(k))) return false;
  if (!keys.every((k) => allowed.includes(k))) return false;
  if (payload.ownerId !== ctx.authUid) return false;
  if (typeof payload.title !== "string" || payload.title.length < 1 || payload.title.length > 200) {
    return false;
  }
  if (typeof payload.taskStructure !== "string" || payload.taskStructure.length > 15000) {
    return false;
  }
  if (!Array.isArray(payload.messages) || payload.messages.length > 2000) return false;
  if (typeof payload.completed !== "boolean") return false;
  if (typeof payload.targetDate !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(payload.targetDate)) {
    return false;
  }
  if (payload.createdAt !== "SERVER_TIME" || payload.updatedAt !== "SERVER_TIME") {
    return false;
  }
  return true;
}

export function simulateDayCheckCreateAllowed(
  ctx: RuleEvalContext,
  payload: Record<string, unknown>
): boolean {
  if (!ctx.authUid || ctx.authUid !== ctx.pathUserId) return false;
  if (!VALID_ID_RE.test(ctx.pathUserId) || !VALID_ID_RE.test(ctx.docId)) return false;
  if (ctx.pathUserId.length > 128 || ctx.docId.length > 128) return false;

  const keys = Object.keys(payload);
  const required = [
    "ownerId",
    "title",
    "tasksText",
    "capacity",
    "result",
    "createdAt",
    "updatedAt",
  ];
  const allowed = [...required, "userVerdict", "itemChoices"];
  if (!required.every((k) => keys.includes(k))) return false;
  if (!keys.every((k) => allowed.includes(k))) return false;
  if (payload.ownerId !== ctx.authUid) return false;
  if (typeof payload.title !== "string" || payload.title.length < 1 || payload.title.length > 200) {
    return false;
  }
  if (typeof payload.tasksText !== "string" || payload.tasksText.length < 1 || payload.tasksText.length > 15000) {
    return false;
  }
  if (typeof payload.capacity !== "string" || payload.capacity.length < 1 || payload.capacity.length > 120) {
    return false;
  }
  if (!payload.result || typeof payload.result !== "object") return false;
  if (payload.createdAt !== "SERVER_TIME" || payload.updatedAt !== "SERVER_TIME") {
    return false;
  }
  return true;
}

export const dirtyDozenCases: Array<{
  name: string;
  ctx: RuleEvalContext;
  payload: Record<string, unknown>;
}> = [
  {
    name: "Unauthenticated write",
    ctx: { authUid: null, pathUserId: "u1", docId: "t1" },
    payload: { ownerId: "u1", text: "Test", completed: false, createdAt: "SERVER_TIME", updatedAt: "SERVER_TIME" },
  },
  {
    name: "Cross-user write",
    ctx: { authUid: "u2", pathUserId: "u1", docId: "t1" },
    payload: { ownerId: "u2", text: "Test", completed: false, createdAt: "SERVER_TIME", updatedAt: "SERVER_TIME" },
  },
  {
    name: "Identity spoofing in ownerId",
    ctx: { authUid: "u1", pathUserId: "u1", docId: "t1" },
    payload: { ownerId: "u2", text: "Test", completed: false, createdAt: "SERVER_TIME", updatedAt: "SERVER_TIME" },
  },
  {
    name: "Shadow field injection",
    ctx: { authUid: "u1", pathUserId: "u1", docId: "t1" },
    payload: { ownerId: "u1", text: "Test", completed: false, isAdmin: true, createdAt: "SERVER_TIME", updatedAt: "SERVER_TIME" },
  },
  {
    name: "Empty text boundary violation",
    ctx: { authUid: "u1", pathUserId: "u1", docId: "t1" },
    payload: { ownerId: "u1", text: "", completed: false, createdAt: "SERVER_TIME", updatedAt: "SERVER_TIME" },
  },
  {
    name: "Client-forged timestamp",
    ctx: { authUid: "u1", pathUserId: "u1", docId: "t1" },
    payload: { ownerId: "u1", text: "Test", completed: false, createdAt: "2020-01-01", updatedAt: "SERVER_TIME" },
  },
  {
    name: "Invalid document ID with spaces",
    ctx: { authUid: "u1", pathUserId: "u1", docId: "bad id" },
    payload: { ownerId: "u1", text: "Test", completed: false, createdAt: "SERVER_TIME", updatedAt: "SERVER_TIME" },
  },
];
