/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import { LogOut, UserCheck } from "lucide-react";
import { AuthModal } from "./components/AuthModal";
import { DayCheckTab } from "./components/DayCheckTab";
import { SavedNotesTab } from "./components/SavedNotesTab";
import { TaskStarterTab } from "./components/TaskStarterTab";
import { TodoListTab } from "./components/TodoListTab";
import { VoiceInterviewTab } from "./components/VoiceInterviewTab";
import {
  OperationType,
  auth,
  db,
  ensureUserProfile,
  logoutUser,
} from "./firebase";
import {
  type ActiveTab,
  DEFAULT_TODO_COLOR,
  type DayCheckResponse,
  type DayCheckSession,
  type DayScheduleItem,
  type EnergyLevel,
  type InterviewFocusItem,
  type InterviewMessage,
  type InterviewSession,
  type InterviewSummary,
  type MicroStep,
  type SavedResource,
  type SavedResourceItem,
  type StarterSession,
  type TodoItem,
  type WorkloadLevel,
  getTodayDateString,
} from "./types";

const TODOS_STORAGE_KEY = "prvni-krok-todos-v1";
const NOTES_STORAGE_KEY = "prvni-krok-notes-v1";
const INTERVIEWS_STORAGE_KEY = "prvni-krok-interviews-v1";
const STARTERS_STORAGE_KEY = "prvni-krok-starters-v1";
const DAY_CHECKS_STORAGE_KEY = "prvni-krok-day-checks-v1";

function writeLocalArray(key: string, items: unknown[]) {
  try {
    if (items.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(items));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function sanitizeDateStr(dateStr?: string): string {
  if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return dateStr;
  }
  return getTodayDateString();
}

function sanitizeTimeStr(timeStr?: string): string {
  if (timeStr && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(timeStr)) {
    return timeStr;
  }
  return "";
}

function sanitizeColorStr(colorStr?: string): string {
  if (colorStr && /^#[0-9a-fA-F]{6}$/.test(colorStr)) {
    return colorStr;
  }
  return DEFAULT_TODO_COLOR;
}

function sanitizeEnergyLevel(value?: string): EnergyLevel {
  if (value === "nízká" || value === "vysoká") return value;
  return "střední";
}

function sanitizeInterviewMessages(raw: unknown): InterviewMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(-2000)
    .filter(
      (m): m is Record<string, unknown> =>
        typeof m === "object" &&
        m !== null &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.text === "string" &&
        m.text.trim().length > 0
    )
    .map((m) => {
      const steps = Array.isArray(m.steps)
        ? m.steps
            .slice(0, 6)
            .filter(
              (s): s is Record<string, unknown> =>
                typeof s === "object" &&
                s !== null &&
                typeof s.title === "string" &&
                s.title.trim().length > 0
            )
            .map(
              (s): InterviewFocusItem => ({
                title: String(s.title).trim().slice(0, 260),
                detail:
                  typeof s.detail === "string"
                    ? s.detail.trim().slice(0, 600)
                    : "",
                estimatedMinutes:
                  typeof s.estimatedMinutes === "string"
                    ? s.estimatedMinutes.trim().slice(0, 40)
                    : "5 min",
              })
            )
        : undefined;
      return {
        role: m.role === "user" ? "user" : "assistant",
        text: String(m.text).trim().slice(0, 2000),
        ...(steps && steps.length > 0 ? { steps } : {}),
      };
    });
}

function sanitizeInterviewSummary(raw: unknown): InterviewSummary | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const unclearOrHardest =
    typeof obj.unclearOrHardest === "string"
      ? obj.unclearOrHardest.trim().slice(0, 600)
      : "";
  const ignoreFirst15Min = Array.isArray(obj.ignoreFirst15Min)
    ? obj.ignoreFirst15Min
        .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        .slice(0, 10)
        .map((s) => s.trim().slice(0, 250))
    : [];
  const focusNow = Array.isArray(obj.focusNow)
    ? obj.focusNow
        .filter(
          (s): s is Record<string, unknown> =>
            typeof s === "object" &&
            s !== null &&
            typeof s.title === "string" &&
            s.title.trim().length > 0
        )
        .slice(0, 10)
        .map((s) => ({
          title: String(s.title).trim().slice(0, 260),
          detail:
            typeof s.detail === "string" ? s.detail.trim().slice(0, 600) : "",
          estimatedMinutes:
            typeof s.estimatedMinutes === "string"
              ? s.estimatedMinutes.trim().slice(0, 40)
              : "5 min",
        }))
    : [];

  if (!unclearOrHardest && ignoreFirst15Min.length === 0 && focusNow.length === 0) {
    return undefined;
  }
  return {
    unclearOrHardest:
      unclearOrHardest || "Potřeba najít první nejmenší záchytný bod.",
    ignoreFirst15Min,
    focusNow,
  };
}

function sanitizeMicroSteps(raw: unknown): MicroStep[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(-2000)
    .filter(
      (s): s is Record<string, unknown> =>
        typeof s === "object" &&
        s !== null &&
        typeof s.title === "string" &&
        s.title.trim().length > 0
    )
    .map((s) => ({
      title: String(s.title).trim().slice(0, 300),
      detail:
        typeof s.detail === "string" ? s.detail.trim().slice(0, 600) : "",
      estimatedMinutes:
        typeof s.estimatedMinutes === "string"
          ? s.estimatedMinutes.trim().slice(0, 40)
          : "5 min",
    }));
}

function sanitizeWorkloadLevel(value: unknown): WorkloadLevel {
  if (value === "lehky" || value === "pretizeny") return value;
  return "primereny";
}

function sanitizeDaySchedule(raw: unknown): DayScheduleItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 200)
    .filter(
      (s): s is Record<string, unknown> =>
        typeof s === "object" &&
        s !== null &&
        typeof s.task === "string" &&
        s.task.trim().length > 0
    )
    .map((s) => ({
      timeSlot:
        typeof s.timeSlot === "string"
          ? s.timeSlot.trim().slice(0, 80)
          : "Během dne",
      task: String(s.task).trim().slice(0, 300),
      advice:
        typeof s.advice === "string" ? s.advice.trim().slice(0, 500) : "",
      adviceType:
        s.adviceType === "zvazit_odlozeni"
          ? "zvazit_odlozeni"
          : "doporucuji_dnes",
    }));
}

function sanitizeDayCheckResult(raw: unknown): DayCheckResponse | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const schedule = sanitizeDaySchedule(r.schedule);
  return {
    workloadLevel: sanitizeWorkloadLevel(r.workloadLevel),
    overallVerdict:
      typeof r.overallVerdict === "string" && r.overallVerdict.trim()
        ? r.overallVerdict.trim().slice(0, 1000)
        : "Rozhodnutí, co dnes stihnete, je vždy na vás.",
    schedule,
    gentleTip:
      typeof r.gentleTip === "string" ? r.gentleTip.trim().slice(0, 600) : "",
  };
}

function sanitizeItemChoices(
  raw: unknown
): Record<string, "today" | "later"> {
  if (!raw || typeof raw !== "object") return {};
  const result: Record<string, "today" | "later"> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(
    0,
    200
  )) {
    if (v === "today" || v === "later") {
      result[String(k).slice(0, 12)] = v;
    }
  }
  return result;
}

function loadLocalTodos(): TodoItem[] {
  const today = getTodayDateString();
  try {
    const raw = window.localStorage.getItem(TODOS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is TodoItem =>
          typeof item === "object" &&
          item !== null &&
          typeof item.id === "string" &&
          typeof item.text === "string" &&
          typeof item.completed === "boolean"
      )
      .map((item) => ({
        ...item,
        dueDate:
          typeof item.dueDate === "string" &&
          /^\d{4}-\d{2}-\d{2}$/.test(item.dueDate)
            ? item.dueDate
            : today,
        time: sanitizeTimeStr(item.time),
        color: sanitizeColorStr(item.color),
      }));
  } catch {
    return [];
  }
}

function loadLocalNotes(): SavedResource[] {
  try {
    const raw = window.localStorage.getItem(NOTES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedResource =>
        typeof item === "object" &&
        item !== null &&
        typeof item.id === "string" &&
        typeof item.title === "string" &&
        Array.isArray(item.items)
    );
  } catch {
    return [];
  }
}

function loadLocalInterviews(): InterviewSession[] {
  try {
    const raw = window.localStorage.getItem(INTERVIEWS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" &&
          item !== null &&
          typeof item.id === "string" &&
          typeof item.title === "string"
      )
      .map((item) => ({
        id: String(item.id),
        title: String(item.title).trim().slice(0, 200) || "Rozhovor",
        taskStructure:
          typeof item.taskStructure === "string"
            ? item.taskStructure.slice(0, 15000)
            : "",
        messages: sanitizeInterviewMessages(item.messages),
        completed: Boolean(item.completed),
        targetDate: sanitizeDateStr(
          typeof item.targetDate === "string" ? item.targetDate : undefined
        ),
        summary: sanitizeInterviewSummary(item.summary),
        createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
        updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

function loadLocalStarters(): StarterSession[] {
  try {
    const raw = window.localStorage.getItem(STARTERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" &&
          item !== null &&
          typeof item.id === "string" &&
          typeof item.task === "string"
      )
      .map((item) => ({
        id: String(item.id),
        task: String(item.task).trim().slice(0, 1500),
        availableTime:
          typeof item.availableTime === "string" && item.availableTime.trim()
            ? item.availableTime.trim().slice(0, 60)
            : "20 min",
        energy: sanitizeEnergyLevel(
          typeof item.energy === "string" ? item.energy : undefined
        ),
        obstacle:
          typeof item.obstacle === "string"
            ? item.obstacle.trim().slice(0, 500)
            : "",
        encouragement:
          typeof item.encouragement === "string"
            ? item.encouragement.trim().slice(0, 500)
            : "",
        steps: sanitizeMicroSteps(item.steps),
        round:
          typeof item.round === "number" && item.round >= 1
            ? Math.floor(item.round)
            : 1,
        targetDate: sanitizeDateStr(
          typeof item.targetDate === "string" ? item.targetDate : undefined
        ),
        completed: Boolean(item.completed),
        createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
        updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
      }))
      .filter((s) => s.task.length > 0 && s.steps.length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

function loadLocalDayChecks(): DayCheckSession[] {
  try {
    const raw = window.localStorage.getItem(DAY_CHECKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" &&
          item !== null &&
          typeof item.id === "string" &&
          typeof item.tasksText === "string"
      )
      .map((item) => {
        const res = sanitizeDayCheckResult(item.result);
        if (!res) return null;
        return {
          id: String(item.id),
          title:
            typeof item.title === "string" && item.title.trim()
              ? item.title.trim().slice(0, 200)
              : "Denní plán",
          tasksText: String(item.tasksText).slice(0, 15000),
          capacity:
            typeof item.capacity === "string" && item.capacity.trim()
              ? item.capacity.trim().slice(0, 120)
              : "Běžný den (normální kapacita)",
          result: res,
          userVerdict:
            typeof item.userVerdict === "string"
              ? item.userVerdict.slice(0, 40)
              : null,
          itemChoices: sanitizeItemChoices(item.itemChoices),
          createdAt:
            typeof item.createdAt === "number" ? item.createdAt : Date.now(),
          updatedAt:
            typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
        } as DayCheckSession;
      })
      .filter((s): s is DayCheckSession => s !== null && s.tasksText.trim().length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

function makeDocId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("starter");
  const [prefillTask, setPrefillTask] = useState<string | null>(null);
  const [prefillDayTasks, setPrefillDayTasks] = useState<string | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [localTodos, setLocalTodos] = useState<TodoItem[]>(loadLocalTodos);
  const [localNotes, setLocalNotes] = useState<SavedResource[]>(loadLocalNotes);
  const [localInterviews, setLocalInterviews] =
    useState<InterviewSession[]>(loadLocalInterviews);
  const [localStarters, setLocalStarters] =
    useState<StarterSession[]>(loadLocalStarters);
  const [localDayChecks, setLocalDayChecks] =
    useState<DayCheckSession[]>(loadLocalDayChecks);

  const [cloudTodos, setCloudTodos] = useState<TodoItem[]>([]);
  const [cloudNotes, setCloudNotes] = useState<SavedResource[]>([]);
  const [cloudInterviews, setCloudInterviews] = useState<InterviewSession[]>([]);
  const [cloudStarters, setCloudStarters] = useState<StarterSession[]>([]);
  const [cloudDayChecks, setCloudDayChecks] = useState<DayCheckSession[]>([]);
  const [cloudError, setCloudError] = useState<string | null>(null);

  const deletedSessionIdsRef = useRef<Set<string>>(new Set());

  const reportCloudIssue = useCallback(
    (error: unknown, operation: string, path: string) => {
      console.error(`Firestore ${operation} error (${path}):`, error);
      setCloudError(
        "Nepodařilo se uložit nebo načíst data k účtu. Zkontrolujte prosím připojení k internetu nebo zkuste stránku obnovit."
      );
    },
    []
  );

  useEffect(() => {
    writeLocalArray(TODOS_STORAGE_KEY, localTodos);
  }, [localTodos]);

  useEffect(() => {
    writeLocalArray(NOTES_STORAGE_KEY, localNotes);
  }, [localNotes]);

  useEffect(() => {
    writeLocalArray(INTERVIEWS_STORAGE_KEY, localInterviews);
  }, [localInterviews]);

  useEffect(() => {
    writeLocalArray(STARTERS_STORAGE_KEY, localStarters);
  }, [localStarters]);

  useEffect(() => {
    writeLocalArray(DAY_CHECKS_STORAGE_KEY, localDayChecks);
  }, [localDayChecks]);

  const migrateGuestDataIfNeeded = useCallback(async (signedUser: User) => {
    const guestTodos = loadLocalTodos();
    const guestNotes = loadLocalNotes();
    const guestInterviews = loadLocalInterviews();
    const guestStarters = loadLocalStarters();
    const guestDayChecks = loadLocalDayChecks();
    if (
      guestTodos.length === 0 &&
      guestNotes.length === 0 &&
      guestInterviews.length === 0 &&
      guestStarters.length === 0 &&
      guestDayChecks.length === 0
    ) {
      return;
    }

    const uid = signedUser.uid;
    try {
      await ensureUserProfile(
        uid,
        signedUser.displayName || signedUser.email?.split("@")[0] || "Uživatel"
      );
      let batch = writeBatch(db);
      let opCount = 0;
      const queueSet = async (
        ref: ReturnType<typeof doc>,
        data: Record<string, unknown>
      ) => {
        batch.set(ref, data);
        opCount += 1;
        if (opCount >= 400) {
          await batch.commit();
          batch = writeBatch(db);
          opCount = 0;
        }
      };

      for (const item of guestTodos) {
        const cleanText = item.text.trim().slice(0, 500);
        if (!cleanText) continue;
        const safeId =
          item.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 100) ||
          makeDocId("todo");
        const ref = doc(db, "users", uid, "todos", safeId);
        const payload: Record<string, unknown> = {
          ownerId: uid,
          text: cleanText,
          completed: Boolean(item.completed),
          dueDate: sanitizeDateStr(item.dueDate),
          time: sanitizeTimeStr(item.time),
          color: sanitizeColorStr(item.color),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (item.sourceTask?.trim()) {
          payload.sourceTask = item.sourceTask.trim().slice(0, 200);
        }
        if (item.meta?.trim()) {
          payload.meta = item.meta.trim().slice(0, 100);
        }
        await queueSet(ref, payload);
      }

      for (const note of guestNotes) {
        const safeId =
          note.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 100) ||
          makeDocId("note");
        const ref = doc(db, "users", uid, "notes", safeId);
        const safeItems = note.items
          .slice(0, 200)
          .map((i) => ({
            title: String(i.title || "").trim().slice(0, 300),
            detail: String(i.detail || "").trim().slice(0, 600),
            extra: String(i.extra || "").trim().slice(0, 120),
          }))
          .filter((i) => i.title.length > 0 || i.detail.length > 0);
        if (safeItems.length === 0) continue;
        await queueSet(ref, {
          ownerId: uid,
          kind: note.kind === "day-check" ? "day-check" : "steps",
          title: (note.title.trim() || "Podklad").slice(0, 200),
          summary: (note.summary || "").slice(0, 1000),
          context: (note.context || "").slice(0, 300),
          items: safeItems,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      for (const iv of guestInterviews) {
        const safeId =
          iv.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 100) ||
          makeDocId("iv");
        const ref = doc(db, "users", uid, "interviews", safeId);
        const safeMessages = sanitizeInterviewMessages(iv.messages);
        const payload: Record<string, unknown> = {
          ownerId: uid,
          title: (iv.title.trim() || "Rozhovor").slice(0, 200),
          taskStructure: (iv.taskStructure || "").slice(0, 15000),
          messages: safeMessages,
          completed: Boolean(iv.completed),
          targetDate: sanitizeDateStr(iv.targetDate),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        const safeSummary = sanitizeInterviewSummary(iv.summary);
        if (safeSummary) {
          payload.summary = safeSummary;
        }
        await queueSet(ref, payload);
      }

      for (const st of guestStarters) {
        const safeSteps = sanitizeMicroSteps(st.steps);
        if (safeSteps.length === 0 || !st.task.trim()) continue;
        const safeId =
          st.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 100) ||
          makeDocId("st");
        const ref = doc(db, "users", uid, "starterSessions", safeId);
        await queueSet(ref, {
          ownerId: uid,
          task: st.task.trim().slice(0, 1500),
          availableTime: (st.availableTime || "20 min").slice(0, 60),
          energy: sanitizeEnergyLevel(st.energy),
          obstacle: (st.obstacle || "").slice(0, 500),
          encouragement: (st.encouragement || "").slice(0, 500),
          steps: safeSteps,
          round: Math.max(1, Math.floor(st.round || 1)),
          targetDate: sanitizeDateStr(st.targetDate),
          completed: Boolean(st.completed),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      for (const dc of guestDayChecks) {
        if (!dc.tasksText.trim()) continue;
        const safeId =
          dc.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 100) ||
          makeDocId("dc");
        const ref = doc(db, "users", uid, "dayChecks", safeId);
        const payload: Record<string, unknown> = {
          ownerId: uid,
          title: (dc.title.trim() || "Denní plán").slice(0, 200),
          tasksText: dc.tasksText.slice(0, 15000),
          capacity: dc.capacity.slice(0, 120),
          result: dc.result,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (dc.userVerdict) {
          payload.userVerdict = dc.userVerdict.slice(0, 40);
        }
        if (dc.itemChoices && Object.keys(dc.itemChoices).length > 0) {
          payload.itemChoices = sanitizeItemChoices(dc.itemChoices);
        }
        await queueSet(ref, payload);
      }

      if (opCount > 0) {
        await batch.commit();
      }
      setLocalTodos([]);
      setLocalNotes([]);
      setLocalInterviews([]);
      setLocalStarters([]);
      setLocalDayChecks([]);
      writeLocalArray(TODOS_STORAGE_KEY, []);
      writeLocalArray(NOTES_STORAGE_KEY, []);
      writeLocalArray(INTERVIEWS_STORAGE_KEY, []);
      writeLocalArray(STARTERS_STORAGE_KEY, []);
      writeLocalArray(DAY_CHECKS_STORAGE_KEY, []);
    } catch (error) {
      reportCloudIssue(error, OperationType.WRITE, `users/${uid}/migration`);
    }
  }, [reportCloudIssue]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      setCloudError(null);
      setPrefillTask(null);
      setPrefillDayTasks(null);
      if (currentUser) {
        const fallbackName =
          currentUser.displayName ||
          currentUser.email?.split("@")[0] ||
          "Uživatel";
        void ensureUserProfile(currentUser.uid, fallbackName)
          .then(() => migrateGuestDataIfNeeded(currentUser))
          .catch((error) => {
            reportCloudIssue(
              error,
              OperationType.WRITE,
              `users/${currentUser.uid}`
            );
          });
      } else {
        setCloudTodos([]);
        setCloudNotes([]);
        setCloudInterviews([]);
        setCloudStarters([]);
        setCloudDayChecks([]);
      }
    });
    return unsubscribe;
  }, [migrateGuestDataIfNeeded, reportCloudIssue]);

  const uid = user?.uid ?? null;

  useEffect(() => {
    if (!authReady || !uid) return;
    const todosPath = `users/${uid}/todos`;
    const todosQuery = query(
      collection(db, "users", uid, "todos"),
      where("ownerId", "==", uid),
      limit(1000)
    );

    const today = getTodayDateString();
    const unsubscribe = onSnapshot(
      todosQuery,
      (snapshot) => {
        const items: TodoItem[] = snapshot.docs
          .map((docSnap): TodoItem => {
            const d = docSnap.data();
            const createdMillis =
              typeof d.createdAt?.toMillis === "function"
                ? d.createdAt.toMillis()
                : Date.now();
            return {
              id: docSnap.id,
              text: typeof d.text === "string" ? d.text : "",
              completed: Boolean(d.completed),
              dueDate:
                typeof d.dueDate === "string" &&
                /^\d{4}-\d{2}-\d{2}$/.test(d.dueDate)
                  ? d.dueDate
                  : today,
              time: sanitizeTimeStr(
                typeof d.time === "string" ? d.time : undefined
              ),
              color: sanitizeColorStr(
                typeof d.color === "string" ? d.color : undefined
              ),
              sourceTask:
                typeof d.sourceTask === "string" ? d.sourceTask : undefined,
              meta: typeof d.meta === "string" ? d.meta : undefined,
              createdAt: createdMillis,
            };
          })
          .sort((a, b) => b.createdAt - a.createdAt);
        setCloudTodos(items);
      },
      (error) => {
        reportCloudIssue(error, OperationType.LIST, todosPath);
      }
    );

    return unsubscribe;
  }, [authReady, uid, reportCloudIssue]);

  useEffect(() => {
    if (!authReady || !uid) return;
    const notesPath = `users/${uid}/notes`;
    const notesQuery = query(
      collection(db, "users", uid, "notes"),
      where("ownerId", "==", uid),
      limit(1000)
    );

    const unsubscribe = onSnapshot(
      notesQuery,
      (snapshot) => {
        const items: SavedResource[] = snapshot.docs
          .map((docSnap): SavedResource => {
            const d = docSnap.data();
            const createdMillis =
              typeof d.createdAt?.toMillis === "function"
                ? d.createdAt.toMillis()
                : Date.now();
            const rawItems = Array.isArray(d.items) ? d.items : [];
            return {
              id: docSnap.id,
              kind: d.kind === "day-check" ? "day-check" : "steps",
              title: typeof d.title === "string" ? d.title : "Podklad",
              summary: typeof d.summary === "string" ? d.summary : "",
              context: typeof d.context === "string" ? d.context : "",
              items: rawItems.map((it: Record<string, unknown>) => ({
                title: typeof it.title === "string" ? it.title : "",
                detail: typeof it.detail === "string" ? it.detail : "",
                extra: typeof it.extra === "string" ? it.extra : undefined,
              })),
              createdAt: createdMillis,
            };
          })
          .sort((a, b) => b.createdAt - a.createdAt);
        setCloudNotes(items);
      },
      (error) => {
        reportCloudIssue(error, OperationType.LIST, notesPath);
      }
    );

    return unsubscribe;
  }, [authReady, uid, reportCloudIssue]);

  useEffect(() => {
    if (!authReady || !uid) return;
    const interviewsPath = `users/${uid}/interviews`;
    const interviewsQuery = query(
      collection(db, "users", uid, "interviews"),
      where("ownerId", "==", uid),
      limit(1000)
    );

    const unsubscribe = onSnapshot(
      interviewsQuery,
      (snapshot) => {
        const items: InterviewSession[] = snapshot.docs
          .map((docSnap): InterviewSession => {
            const d = docSnap.data();
            const createdMillis =
              typeof d.createdAt?.toMillis === "function"
                ? d.createdAt.toMillis()
                : Date.now();
            const updatedMillis =
              typeof d.updatedAt?.toMillis === "function"
                ? d.updatedAt.toMillis()
                : createdMillis;
            return {
              id: docSnap.id,
              title: typeof d.title === "string" ? d.title : "Rozhovor",
              taskStructure:
                typeof d.taskStructure === "string" ? d.taskStructure : "",
              messages: sanitizeInterviewMessages(d.messages),
              completed: Boolean(d.completed),
              targetDate: sanitizeDateStr(
                typeof d.targetDate === "string" ? d.targetDate : undefined
              ),
              summary: sanitizeInterviewSummary(d.summary),
              createdAt: createdMillis,
              updatedAt: updatedMillis,
            };
          })
          .sort((a, b) => b.updatedAt - a.updatedAt);
        setCloudInterviews(items);
      },
      (error) => {
        reportCloudIssue(error, OperationType.LIST, interviewsPath);
      }
    );

    return unsubscribe;
  }, [authReady, uid, reportCloudIssue]);

  useEffect(() => {
    if (!authReady || !uid) return;
    const startersPath = `users/${uid}/starterSessions`;
    const startersQuery = query(
      collection(db, "users", uid, "starterSessions"),
      where("ownerId", "==", uid),
      limit(1000)
    );

    const unsubscribe = onSnapshot(
      startersQuery,
      (snapshot) => {
        const items: StarterSession[] = snapshot.docs
          .map((docSnap): StarterSession => {
            const d = docSnap.data();
            const createdMillis =
              typeof d.createdAt?.toMillis === "function"
                ? d.createdAt.toMillis()
                : Date.now();
            const updatedMillis =
              typeof d.updatedAt?.toMillis === "function"
                ? d.updatedAt.toMillis()
                : createdMillis;
            return {
              id: docSnap.id,
              task: typeof d.task === "string" ? d.task : "",
              availableTime:
                typeof d.availableTime === "string"
                  ? d.availableTime
                  : "20 min",
              energy: sanitizeEnergyLevel(
                typeof d.energy === "string" ? d.energy : undefined
              ),
              obstacle: typeof d.obstacle === "string" ? d.obstacle : "",
              encouragement:
                typeof d.encouragement === "string" ? d.encouragement : "",
              steps: sanitizeMicroSteps(d.steps),
              round:
                typeof d.round === "number" && d.round >= 1
                  ? Math.floor(d.round)
                  : 1,
              targetDate: sanitizeDateStr(
                typeof d.targetDate === "string" ? d.targetDate : undefined
              ),
              completed: Boolean(d.completed),
              createdAt: createdMillis,
              updatedAt: updatedMillis,
            };
          })
          .filter((s) => s.task.length > 0 && s.steps.length > 0)
          .sort((a, b) => b.updatedAt - a.updatedAt);
        setCloudStarters(items);
      },
      (error) => {
        reportCloudIssue(error, OperationType.LIST, startersPath);
      }
    );

    return unsubscribe;
  }, [authReady, uid, reportCloudIssue]);

  useEffect(() => {
    if (!authReady || !uid) return;
    const dayChecksPath = `users/${uid}/dayChecks`;
    const dayChecksQuery = query(
      collection(db, "users", uid, "dayChecks"),
      where("ownerId", "==", uid),
      limit(1000)
    );

    const unsubscribe = onSnapshot(
      dayChecksQuery,
      (snapshot) => {
        const items: DayCheckSession[] = snapshot.docs
          .map((docSnap): DayCheckSession | null => {
            const d = docSnap.data();
            const res = sanitizeDayCheckResult(d.result);
            if (!res) return null;
            const createdMillis =
              typeof d.createdAt?.toMillis === "function"
                ? d.createdAt.toMillis()
                : Date.now();
            const updatedMillis =
              typeof d.updatedAt?.toMillis === "function"
                ? d.updatedAt.toMillis()
                : createdMillis;
            return {
              id: docSnap.id,
              title: typeof d.title === "string" ? d.title : "Denní plán",
              tasksText: typeof d.tasksText === "string" ? d.tasksText : "",
              capacity:
                typeof d.capacity === "string"
                  ? d.capacity
                  : "Běžný den (normální kapacita)",
              result: res,
              userVerdict:
                typeof d.userVerdict === "string" ? d.userVerdict : null,
              itemChoices: sanitizeItemChoices(d.itemChoices),
              createdAt: createdMillis,
              updatedAt: updatedMillis,
            };
          })
          .filter(
            (s): s is DayCheckSession =>
              s !== null && s.tasksText.trim().length > 0
          )
          .sort((a, b) => b.updatedAt - a.updatedAt);
        setCloudDayChecks(items);
      },
      (error) => {
        reportCloudIssue(error, OperationType.LIST, dayChecksPath);
      }
    );

    return unsubscribe;
  }, [authReady, uid, reportCloudIssue]);

  const todos = uid ? cloudTodos : localTodos;
  const notes = uid ? cloudNotes : localNotes;
  const interviews = uid ? cloudInterviews : localInterviews;
  const starterSessions = uid ? cloudStarters : localStarters;
  const dayCheckSessions = uid ? cloudDayChecks : localDayChecks;

  const handleAddTodo = async (
    text: string,
    sourceTask?: string,
    meta?: string,
    dueDate?: string,
    time?: string,
    color?: string
  ) => {
    const trimmed = text.trim().slice(0, 500);
    if (!trimmed) return;
    const safeDate = sanitizeDateStr(dueDate);
    const safeTime = sanitizeTimeStr(time);
    const safeColor = sanitizeColorStr(color);

    if (uid) {
      const todoId = makeDocId("todo");
      const path = `users/${uid}/todos/${todoId}`;
      const payload: Record<string, unknown> = {
        ownerId: uid,
        text: trimmed,
        completed: false,
        dueDate: safeDate,
        time: safeTime,
        color: safeColor,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (sourceTask?.trim()) {
        payload.sourceTask = sourceTask.trim().slice(0, 200);
      }
      if (meta?.trim()) {
        payload.meta = meta.trim().slice(0, 100);
      }
      try {
        await ensureUserProfile(
          uid,
          user?.displayName || user?.email?.split("@")[0] || "Uživatel"
        );
        await setDoc(doc(db, "users", uid, "todos", todoId), payload);
        setCloudError(null);
      } catch (error) {
        reportCloudIssue(error, OperationType.CREATE, path);
      }
      return;
    }

    const item: TodoItem = {
      id: makeDocId("todo"),
      text: trimmed,
      completed: false,
      dueDate: safeDate,
      time: safeTime,
      color: safeColor,
      sourceTask: sourceTask?.trim() ? sourceTask.trim().slice(0, 200) : undefined,
      meta: meta?.trim() ? meta.trim().slice(0, 100) : undefined,
      createdAt: Date.now(),
    };
    setLocalTodos((prev) => [item, ...prev]);
  };

  const handleToggleTodo = async (id: string) => {
    if (uid) {
      const target = cloudTodos.find((t) => t.id === id);
      if (!target) return;
      const path = `users/${uid}/todos/${id}`;
      try {
        await updateDoc(doc(db, "users", uid, "todos", id), {
          completed: !target.completed,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        reportCloudIssue(error, OperationType.UPDATE, path);
      }
      return;
    }

    setLocalTodos((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, completed: !item.completed } : item
      )
    );
  };

  const handleUpdateTodoDate = async (id: string, dueDate: string) => {
    const safeDate = sanitizeDateStr(dueDate);
    if (uid) {
      const path = `users/${uid}/todos/${id}`;
      try {
        await updateDoc(doc(db, "users", uid, "todos", id), {
          dueDate: safeDate,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        reportCloudIssue(error, OperationType.UPDATE, path);
      }
      return;
    }

    setLocalTodos((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, dueDate: safeDate } : item
      )
    );
  };

  const handleUpdateTodoTime = async (id: string, time: string) => {
    const safeTime = sanitizeTimeStr(time);
    if (uid) {
      const path = `users/${uid}/todos/${id}`;
      try {
        await updateDoc(doc(db, "users", uid, "todos", id), {
          time: safeTime,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        reportCloudIssue(error, OperationType.UPDATE, path);
      }
      return;
    }

    setLocalTodos((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, time: safeTime } : item
      )
    );
  };

  const handleUpdateTodoColor = async (id: string, color: string) => {
    const safeColor = sanitizeColorStr(color);
    if (uid) {
      const path = `users/${uid}/todos/${id}`;
      try {
        await updateDoc(doc(db, "users", uid, "todos", id), {
          color: safeColor,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        reportCloudIssue(error, OperationType.UPDATE, path);
      }
      return;
    }

    setLocalTodos((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, color: safeColor } : item
      )
    );
  };

  const handleDeleteTodo = async (id: string) => {
    if (uid) {
      const path = `users/${uid}/todos/${id}`;
      try {
        await deleteDoc(doc(db, "users", uid, "todos", id));
      } catch (error) {
        reportCloudIssue(error, OperationType.DELETE, path);
      }
      return;
    }

    setLocalTodos((prev) => {
      const next = prev.filter((item) => item.id !== id);
      writeLocalArray(TODOS_STORAGE_KEY, next);
      return next;
    });
  };

  const handleClearCompleted = async (dateFilter?: string) => {
    if (uid) {
      const completed = cloudTodos.filter(
        (t) => t.completed && (!dateFilter || t.dueDate === dateFilter)
      );
      if (completed.length === 0) return;
      try {
        for (let i = 0; i < completed.length; i += 400) {
          const batch = writeBatch(db);
          for (const item of completed.slice(i, i + 400)) {
            batch.delete(doc(db, "users", uid, "todos", item.id));
          }
          await batch.commit();
        }
      } catch (error) {
        reportCloudIssue(error, OperationType.DELETE, `users/${uid}/todos`);
      }
      return;
    }

    setLocalTodos((prev) => {
      const next = prev.filter(
        (item) => !(item.completed && (!dateFilter || item.dueDate === dateFilter))
      );
      writeLocalArray(TODOS_STORAGE_KEY, next);
      return next;
    });
  };

  const handleSaveNote = async (note: {
    kind: "steps" | "day-check";
    title: string;
    summary: string;
    context: string;
    items: SavedResourceItem[];
  }) => {
    const safeItems = note.items
      .slice(0, 200)
      .map((item) => ({
        title: String(item.title || "").trim().slice(0, 300),
        detail: String(item.detail || "").trim().slice(0, 600),
        extra: String(item.extra || "").trim().slice(0, 120),
      }))
      .filter((item) => item.title.length > 0 || item.detail.length > 0);
    if (safeItems.length === 0) return;

    if (uid) {
      const noteId = makeDocId("note");
      const path = `users/${uid}/notes/${noteId}`;
      try {
        await ensureUserProfile(
          uid,
          user?.displayName || user?.email?.split("@")[0] || "Uživatel"
        );
        await setDoc(doc(db, "users", uid, "notes", noteId), {
          ownerId: uid,
          kind: note.kind,
          title: (note.title.trim() || "Podklad").slice(0, 200),
          summary: (note.summary || "").slice(0, 1000),
          context: (note.context || "").slice(0, 300),
          items: safeItems,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setCloudError(null);
      } catch (error) {
        reportCloudIssue(error, OperationType.CREATE, path);
      }
      return;
    }

    const localNote: SavedResource = {
      id: makeDocId("note"),
      kind: note.kind,
      title: (note.title.trim() || "Podklad").slice(0, 200),
      summary: (note.summary || "").slice(0, 1000),
      context: (note.context || "").slice(0, 300),
      items: safeItems,
      createdAt: Date.now(),
    };
    setLocalNotes((prev) => [localNote, ...prev]);
  };

  const handleDeleteNote = async (id: string) => {
    if (uid) {
      const path = `users/${uid}/notes/${id}`;
      try {
        await deleteDoc(doc(db, "users", uid, "notes", id));
      } catch (error) {
        reportCloudIssue(error, OperationType.DELETE, path);
      }
      return;
    }
    setLocalNotes((prev) => {
      const next = prev.filter((item) => item.id !== id);
      writeLocalArray(NOTES_STORAGE_KEY, next);
      return next;
    });
  };

  const handleSaveInterviewSession = async (sessionInput: {
    id?: string;
    title: string;
    taskStructure: string;
    messages: InterviewMessage[];
    completed: boolean;
    targetDate: string;
    summary?: InterviewSummary;
  }): Promise<string> => {
    const safeId =
      sessionInput.id
        ?.replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 100) || makeDocId("iv");
    if (deletedSessionIdsRef.current.has(safeId)) {
      return safeId;
    }
    const safeTitle = (sessionInput.title.trim() || "Rozhovor").slice(0, 200);
    const safeStructure = (sessionInput.taskStructure || "").slice(0, 15000);
    const safeMessages = sanitizeInterviewMessages(sessionInput.messages);
    const safeDate = sanitizeDateStr(sessionInput.targetDate);
    const safeSummary = sanitizeInterviewSummary(sessionInput.summary);

    if (uid) {
      const path = `users/${uid}/interviews/${safeId}`;
      const existsInCloud = cloudInterviews.some((s) => s.id === safeId);
      const updatePayload: Record<string, unknown> = {
        title: safeTitle,
        taskStructure: safeStructure,
        messages: safeMessages,
        completed: Boolean(sessionInput.completed),
        targetDate: safeDate,
        updatedAt: serverTimestamp(),
      };
      if (safeSummary) {
        updatePayload.summary = safeSummary;
      }

      try {
        await ensureUserProfile(
          uid,
          user?.displayName || user?.email?.split("@")[0] || "Uživatel"
        );
        if (deletedSessionIdsRef.current.has(safeId)) return safeId;
        if (existsInCloud) {
          await updateDoc(doc(db, "users", uid, "interviews", safeId), updatePayload);
        } else {
          await setDoc(doc(db, "users", uid, "interviews", safeId), {
            ownerId: uid,
            ...updatePayload,
            createdAt: serverTimestamp(),
          });
        }
        setCloudError(null);
      } catch (error) {
        reportCloudIssue(
          error,
          existsInCloud ? OperationType.UPDATE : OperationType.CREATE,
          path
        );
      }
      return safeId;
    }

    const now = Date.now();
    setLocalInterviews((prev) => {
      if (deletedSessionIdsRef.current.has(safeId)) return prev;
      const existing = prev.find((s) => s.id === safeId);
      const updated: InterviewSession = {
        id: safeId,
        title: safeTitle,
        taskStructure: safeStructure,
        messages: safeMessages,
        completed: Boolean(sessionInput.completed),
        targetDate: safeDate,
        ...(safeSummary ? { summary: safeSummary } : {}),
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now,
      };
      const next = [updated, ...prev.filter((s) => s.id !== safeId)];
      writeLocalArray(INTERVIEWS_STORAGE_KEY, next);
      return next;
    });
    return safeId;
  };

  const handleDeleteInterviewSession = async (id: string) => {
    deletedSessionIdsRef.current.add(id);
    if (uid) {
      const path = `users/${uid}/interviews/${id}`;
      try {
        await deleteDoc(doc(db, "users", uid, "interviews", id));
      } catch (error) {
        reportCloudIssue(error, OperationType.DELETE, path);
      }
      return;
    }
    setLocalInterviews((prev) => {
      const next = prev.filter((item) => item.id !== id);
      writeLocalArray(INTERVIEWS_STORAGE_KEY, next);
      return next;
    });
  };

  const handleClearAllInterviews = async () => {
    for (const s of interviews) {
      deletedSessionIdsRef.current.add(s.id);
    }
    if (uid) {
      if (cloudInterviews.length === 0) return;
      try {
        for (let i = 0; i < cloudInterviews.length; i += 400) {
          const batch = writeBatch(db);
          for (const item of cloudInterviews.slice(i, i + 400)) {
            batch.delete(doc(db, "users", uid, "interviews", item.id));
          }
          await batch.commit();
        }
      } catch (error) {
        reportCloudIssue(error, OperationType.DELETE, `users/${uid}/interviews`);
      }
      return;
    }
    writeLocalArray(INTERVIEWS_STORAGE_KEY, []);
    setLocalInterviews([]);
  };

  const handleSaveStarterSession = async (sessionInput: {
    id?: string;
    task: string;
    availableTime: string;
    energy: EnergyLevel;
    obstacle: string;
    encouragement: string;
    steps: MicroStep[];
    round: number;
    targetDate: string;
    completed: boolean;
  }): Promise<string> => {
    const safeSteps = sanitizeMicroSteps(sessionInput.steps);
    const safeTask = sessionInput.task.trim().slice(0, 1500);
    if (!safeTask || safeSteps.length === 0) {
      return sessionInput.id || makeDocId("st");
    }

    const safeId =
      sessionInput.id
        ?.replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 100) || makeDocId("st");
    if (deletedSessionIdsRef.current.has(safeId)) {
      return safeId;
    }
    const safeTime =
      sessionInput.availableTime.trim().slice(0, 60) || "20 min";
    const safeEnergy = sanitizeEnergyLevel(sessionInput.energy);
    const safeObstacle = sessionInput.obstacle.trim().slice(0, 500);
    const safeEncouragement = sessionInput.encouragement.trim().slice(0, 500);
    const safeRound = Math.max(1, Math.floor(sessionInput.round || 1));
    const safeDate = sanitizeDateStr(sessionInput.targetDate);

    if (uid) {
      const path = `users/${uid}/starterSessions/${safeId}`;
      const existsInCloud = cloudStarters.some((s) => s.id === safeId);
      const updatePayload: Record<string, unknown> = {
        task: safeTask,
        availableTime: safeTime,
        energy: safeEnergy,
        obstacle: safeObstacle,
        encouragement: safeEncouragement,
        steps: safeSteps,
        round: safeRound,
        targetDate: safeDate,
        completed: Boolean(sessionInput.completed),
        updatedAt: serverTimestamp(),
      };

      try {
        await ensureUserProfile(
          uid,
          user?.displayName || user?.email?.split("@")[0] || "Uživatel"
        );
        if (deletedSessionIdsRef.current.has(safeId)) return safeId;
        if (existsInCloud) {
          await updateDoc(
            doc(db, "users", uid, "starterSessions", safeId),
            updatePayload
          );
        } else {
          await setDoc(doc(db, "users", uid, "starterSessions", safeId), {
            ownerId: uid,
            ...updatePayload,
            createdAt: serverTimestamp(),
          });
        }
        setCloudError(null);
      } catch (error) {
        reportCloudIssue(
          error,
          existsInCloud ? OperationType.UPDATE : OperationType.CREATE,
          path
        );
      }
      return safeId;
    }

    const now = Date.now();
    setLocalStarters((prev) => {
      if (deletedSessionIdsRef.current.has(safeId)) return prev;
      const existing = prev.find((s) => s.id === safeId);
      const updated: StarterSession = {
        id: safeId,
        task: safeTask,
        availableTime: safeTime,
        energy: safeEnergy,
        obstacle: safeObstacle,
        encouragement: safeEncouragement,
        steps: safeSteps,
        round: safeRound,
        targetDate: safeDate,
        completed: Boolean(sessionInput.completed),
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now,
      };
      const next = [updated, ...prev.filter((s) => s.id !== safeId)];
      writeLocalArray(STARTERS_STORAGE_KEY, next);
      return next;
    });
    return safeId;
  };

  const handleDeleteStarterSession = async (id: string) => {
    deletedSessionIdsRef.current.add(id);
    if (uid) {
      const path = `users/${uid}/starterSessions/${id}`;
      try {
        await deleteDoc(doc(db, "users", uid, "starterSessions", id));
      } catch (error) {
        reportCloudIssue(error, OperationType.DELETE, path);
      }
      return;
    }
    setLocalStarters((prev) => {
      const next = prev.filter((item) => item.id !== id);
      writeLocalArray(STARTERS_STORAGE_KEY, next);
      return next;
    });
  };

  const handleClearAllStarters = async () => {
    for (const s of starterSessions) {
      deletedSessionIdsRef.current.add(s.id);
    }
    if (uid) {
      if (cloudStarters.length === 0) return;
      try {
        for (let i = 0; i < cloudStarters.length; i += 400) {
          const batch = writeBatch(db);
          for (const item of cloudStarters.slice(i, i + 400)) {
            batch.delete(doc(db, "users", uid, "starterSessions", item.id));
          }
          await batch.commit();
        }
      } catch (error) {
        reportCloudIssue(
          error,
          OperationType.DELETE,
          `users/${uid}/starterSessions`
        );
      }
      return;
    }
    writeLocalArray(STARTERS_STORAGE_KEY, []);
    setLocalStarters([]);
  };

  const handleSaveDayCheckSession = async (sessionInput: {
    id?: string;
    title: string;
    tasksText: string;
    capacity: string;
    result: DayCheckResponse;
    userVerdict?: string | null;
    itemChoices?: Record<string, "today" | "later">;
  }): Promise<string> => {
    const safeId =
      sessionInput.id
        ?.replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 100) || makeDocId("dc");
    if (deletedSessionIdsRef.current.has(safeId)) {
      return safeId;
    }
    const safeTasksText = sessionInput.tasksText.trim().slice(0, 15000);
    if (!safeTasksText) return safeId;
    const safeTitle = (sessionInput.title.trim() || "Denní plán").slice(0, 200);
    const safeCapacity = (
      sessionInput.capacity.trim() || "Běžný den (normální kapacita)"
    ).slice(0, 120);
    const safeResult = sanitizeDayCheckResult(sessionInput.result);
    if (!safeResult) return safeId;
    const safeVerdict =
      typeof sessionInput.userVerdict === "string"
        ? sessionInput.userVerdict.slice(0, 40)
        : undefined;
    const safeChoices = sanitizeItemChoices(sessionInput.itemChoices);

    if (uid) {
      const path = `users/${uid}/dayChecks/${safeId}`;
      const existsInCloud = cloudDayChecks.some((s) => s.id === safeId);
      const updatePayload: Record<string, unknown> = {
        title: safeTitle,
        tasksText: safeTasksText,
        capacity: safeCapacity,
        result: safeResult,
        itemChoices: safeChoices,
        updatedAt: serverTimestamp(),
      };
      if (safeVerdict !== undefined) {
        updatePayload.userVerdict = safeVerdict;
      }

      try {
        await ensureUserProfile(
          uid,
          user?.displayName || user?.email?.split("@")[0] || "Uživatel"
        );
        if (deletedSessionIdsRef.current.has(safeId)) return safeId;
        if (existsInCloud) {
          await updateDoc(
            doc(db, "users", uid, "dayChecks", safeId),
            updatePayload
          );
        } else {
          await setDoc(doc(db, "users", uid, "dayChecks", safeId), {
            ownerId: uid,
            ...updatePayload,
            createdAt: serverTimestamp(),
          });
        }
        setCloudError(null);
      } catch (error) {
        reportCloudIssue(
          error,
          existsInCloud ? OperationType.UPDATE : OperationType.CREATE,
          path
        );
      }
      return safeId;
    }

    const now = Date.now();
    setLocalDayChecks((prev) => {
      if (deletedSessionIdsRef.current.has(safeId)) return prev;
      const existing = prev.find((s) => s.id === safeId);
      const updated: DayCheckSession = {
        id: safeId,
        title: safeTitle,
        tasksText: safeTasksText,
        capacity: safeCapacity,
        result: safeResult,
        userVerdict: safeVerdict ?? null,
        itemChoices: safeChoices,
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now,
      };
      const next = [updated, ...prev.filter((s) => s.id !== safeId)];
      writeLocalArray(DAY_CHECKS_STORAGE_KEY, next);
      return next;
    });
    return safeId;
  };

  const handleDeleteDayCheckSession = async (id: string) => {
    deletedSessionIdsRef.current.add(id);
    if (uid) {
      const path = `users/${uid}/dayChecks/${id}`;
      try {
        await deleteDoc(doc(db, "users", uid, "dayChecks", id));
      } catch (error) {
        reportCloudIssue(error, OperationType.DELETE, path);
      }
      return;
    }
    setLocalDayChecks((prev) => {
      const next = prev.filter((item) => item.id !== id);
      writeLocalArray(DAY_CHECKS_STORAGE_KEY, next);
      return next;
    });
  };

  const handleClearAllDayChecks = async () => {
    for (const s of dayCheckSessions) {
      deletedSessionIdsRef.current.add(s.id);
    }
    if (uid) {
      if (cloudDayChecks.length === 0) return;
      try {
        for (let i = 0; i < cloudDayChecks.length; i += 400) {
          const batch = writeBatch(db);
          for (const item of cloudDayChecks.slice(i, i + 400)) {
            batch.delete(doc(db, "users", uid, "dayChecks", item.id));
          }
          await batch.commit();
        }
      } catch (error) {
        reportCloudIssue(error, OperationType.DELETE, `users/${uid}/dayChecks`);
      }
      return;
    }
    writeLocalArray(DAY_CHECKS_STORAGE_KEY, []);
    setLocalDayChecks([]);
  };

  const handleClearAllGuestBrowserData = () => {
    writeLocalArray(TODOS_STORAGE_KEY, []);
    writeLocalArray(NOTES_STORAGE_KEY, []);
    writeLocalArray(INTERVIEWS_STORAGE_KEY, []);
    writeLocalArray(STARTERS_STORAGE_KEY, []);
    writeLocalArray(DAY_CHECKS_STORAGE_KEY, []);
    setLocalTodos([]);
    setLocalNotes([]);
    setLocalInterviews([]);
    setLocalStarters([]);
    setLocalDayChecks([]);
    setPrefillTask(null);
    setPrefillDayTasks(null);
  };

  const handleContinueWithTask = (taskTitle?: string) => {
    if (taskTitle) {
      setPrefillTask(taskTitle);
    }
    setActiveTab("starter");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleCheckDayWorkload = (tasks: string[]) => {
    setPrefillDayTasks(tasks.join("\n"));
    setActiveTab("day-check");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const activeTodoCount = todos.filter((t) => !t.completed).length;
  const userLabel =
    user?.displayName || user?.email?.split("@")[0] || "Můj účet";

  return (
    <div className="relative min-h-screen flex flex-col bg-[#F4FAF7] text-[#0E2B22] overflow-x-hidden">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
      >
        <svg
          viewBox="0 0 1440 900"
          preserveAspectRatio="none"
          className="w-full h-full"
        >
          {/* Horní vrstvené zelené vlny — posunuté níž pod úvodní větu */}
          <path
            d="M-80,225 C190,175 440,295 760,220 C1060,160 1260,275 1520,205 L1520,305 C1250,355 1010,245 730,315 C430,385 180,260 -80,315 Z"
            fill="#9BD3BE"
            fillOpacity="0.38"
          />
          <path
            d="M-80,255 C240,320 500,195 840,265 C1130,325 1310,210 1520,270 L1520,340 C1290,285 1080,375 800,315 C480,250 220,365 -80,305 Z"
            fill="#56A88B"
            fillOpacity="0.22"
          />
          <path
            d="M-80,285 C220,210 470,350 790,265 C1090,195 1280,315 1520,245"
            fill="none"
            stroke="#2B7E62"
            strokeWidth="2.5"
            strokeOpacity="0.38"
          />

          {/* Střední plynulé vlnění přes stránku */}
          <path
            d="M-100,410 C210,510 480,315 810,415 C1110,510 1290,340 1540,430 L1540,555 C1240,460 990,590 680,495 C370,400 150,570 -100,480 Z"
            fill="#7FC1A9"
            fillOpacity="0.32"
          />
          <path
            d="M-80,445 C250,345 530,535 860,425 C1150,330 1330,480 1520,395"
            fill="none"
            stroke="#246F56"
            strokeWidth="2"
            strokeOpacity="0.32"
          />
          <path
            d="M-80,600 C240,695 520,510 840,615 C1140,710 1310,545 1520,630"
            fill="none"
            stroke="#348B6E"
            strokeWidth="2.5"
            strokeOpacity="0.36"
          />

          {/* Spodní výraznější zelené vlny */}
          <path
            d="M-80,705 C230,600 510,780 840,665 C1140,560 1320,725 1520,630 L1520,920 L-80,920 Z"
            fill="#8ACAB2"
            fillOpacity="0.44"
          />
          <path
            d="M-80,790 C270,695 540,865 880,765 C1160,675 1330,815 1520,740 L1520,920 L-80,920 Z"
            fill="#3B8E71"
            fillOpacity="0.32"
          />
          <path
            d="M-80,750 C250,845 540,665 870,775 C1160,875 1330,715 1520,795"
            fill="none"
            stroke="#1F6B52"
            strokeWidth="2.5"
            strokeOpacity="0.45"
          />
        </svg>
      </div>

      <header className="relative z-10 bg-[#E7F4EE]/90 backdrop-blur-[2px] border-b border-[#C7E2D6]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab("starter");
            }}
            className="text-lg font-semibold tracking-tight text-[#0E2B22] whitespace-nowrap shrink-0"
          >
            První kroky
          </a>

          <nav
            aria-label="Hlavní záložky"
            className="hidden lg:flex items-center gap-4 xl:gap-6"
          >
            <button
              type="button"
              onClick={() => setActiveTab("starter")}
              className={`py-5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === "starter"
                  ? "border-[#5EB394] text-[#0A2B21] font-semibold"
                  : "border-transparent text-[#355A4E] hover:text-[#0E2B22]"
              }`}
            >
              Pomoc se začátkem úkolu
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("interview")}
              className={`py-5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === "interview"
                  ? "border-[#5EB394] text-[#0A2B21] font-semibold"
                  : "border-transparent text-[#355A4E] hover:text-[#0E2B22]"
              }`}
            >
              Rozhovor
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("day-check")}
              className={`py-5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === "day-check"
                  ? "border-[#5EB394] text-[#0A2B21] font-semibold"
                  : "border-transparent text-[#355A4E] hover:text-[#0E2B22]"
              }`}
            >
              Kontrola denního plánu
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("todo")}
              className={`py-5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                activeTab === "todo"
                  ? "border-[#5EB394] text-[#0A2B21] font-semibold"
                  : "border-transparent text-[#355A4E] hover:text-[#0E2B22]"
              }`}
            >
              To-do list{activeTodoCount > 0 ? ` (${activeTodoCount})` : ""}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("notes")}
              className={`py-5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                activeTab === "notes"
                  ? "border-[#5EB394] text-[#0A2B21] font-semibold"
                  : "border-transparent text-[#355A4E] hover:text-[#0E2B22]"
              }`}
            >
              Uložené podklady{notes.length > 0 ? ` (${notes.length})` : ""}
            </button>
          </nav>

          <div className="shrink-0">
            {user ? (
              <button
                type="button"
                onClick={() => void logoutUser()}
                title="Odhlásit se z účtu"
                className="inline-flex items-center gap-2 min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[#0F382C] hover:bg-[#C3E4D6] transition-colors whitespace-nowrap"
              >
                <UserCheck className="w-3.5 h-3.5 text-[#1A6B51]" />
                <span className="max-w-[120px] truncate">{userLabel}</span>
                <LogOut className="w-3.5 h-3.5 text-[#355A4E]" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-[#0A2B21] hover:bg-[#8ED3B8] transition-colors whitespace-nowrap"
              >
                Přihlásit se
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="relative z-10 flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-9">
        <div className="mb-6 sm:mb-8 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-medium text-[#1D4B3C]">
              Malý experimentální prototyp pro překonání prvotního odkládání
              úkolů.
            </p>

            {authReady && !user && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#355A4E]">
                <span>Pracujete bez přihlášení ·</span>
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="px-2.5 py-1 rounded-md bg-[#D5ECE2] hover:bg-[#C3E4D6] font-medium text-[#113D30] transition-colors"
                >
                  Přihlásit přes Google pro uložení přes více dní
                </button>
                {(localTodos.length > 0 ||
                  localNotes.length > 0 ||
                  localInterviews.length > 0 ||
                  localStarters.length > 0 ||
                  localDayChecks.length > 0) && (
                  <button
                    type="button"
                    onClick={handleClearAllGuestBrowserData}
                    className="px-2.5 py-1 rounded-md bg-[#E7F4EE] border border-[#BBDCD0] hover:bg-red-50 hover:border-red-200 hover:text-red-700 font-medium text-[#2A5849] transition-colors"
                  >
                    Vymazat vše z prohlížeče
                  </button>
                )}
              </div>
            )}

            {authReady && user && (
              <p className="text-xs text-[#175B46] font-medium">
                Přihlášený účet ({userLabel}) · Každý uživatel má svá vlastní
                oddělená data
              </p>
            )}
          </div>

          <div
            role="tablist"
            aria-label="Přepínač záložek"
            className="flex lg:hidden items-center gap-1.5 p-1 bg-[#DCEEE6] rounded-lg overflow-x-auto"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "starter"}
              onClick={() => setActiveTab("starter")}
              className={`min-h-[40px] px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === "starter"
                  ? "bg-[#A4DEC7] text-[#0A2B21] font-semibold"
                  : "text-[#174838] hover:bg-[#CBE5DA]"
              }`}
            >
              Pomoc se začátkem úkolu
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "interview"}
              onClick={() => setActiveTab("interview")}
              className={`min-h-[40px] px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === "interview"
                  ? "bg-[#A4DEC7] text-[#0A2B21] font-semibold"
                  : "text-[#174838] hover:bg-[#CBE5DA]"
              }`}
            >
              Rozhovor
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "day-check"}
              onClick={() => setActiveTab("day-check")}
              className={`min-h-[40px] px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === "day-check"
                  ? "bg-[#A4DEC7] text-[#0A2B21] font-semibold"
                  : "text-[#174838] hover:bg-[#CBE5DA]"
              }`}
            >
              Kontrola denního plánu
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "todo"}
              onClick={() => setActiveTab("todo")}
              className={`min-h-[40px] px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                activeTab === "todo"
                  ? "bg-[#A4DEC7] text-[#0A2B21] font-semibold"
                  : "text-[#174838] hover:bg-[#CBE5DA]"
              }`}
            >
              To-do list{activeTodoCount > 0 ? ` (${activeTodoCount})` : ""}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "notes"}
              onClick={() => setActiveTab("notes")}
              className={`min-h-[40px] px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                activeTab === "notes"
                  ? "bg-[#A4DEC7] text-[#0A2B21] font-semibold"
                  : "text-[#174838] hover:bg-[#CBE5DA]"
              }`}
            >
              Uložené podklady{notes.length > 0 ? ` (${notes.length})` : ""}
            </button>
          </div>

          {cloudError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800"
            >
              <span>{cloudError}</span>
              <button
                type="button"
                onClick={() => setCloudError(null)}
                className="font-semibold underline underline-offset-2"
              >
                Zavřít
              </button>
            </div>
          )}
        </div>

        {activeTab === "starter" && (
          <TaskStarterTab
            key={`starter-${uid ?? "guest"}`}
            todos={todos}
            starterSessions={starterSessions}
            isSignedIn={Boolean(user)}
            prefillTask={prefillTask}
            onClearPrefill={() => setPrefillTask(null)}
            onSaveStarterSession={handleSaveStarterSession}
            onDeleteStarterSession={(id) =>
              void handleDeleteStarterSession(id)
            }
            onClearAllStarterSessions={() => void handleClearAllStarters()}
            onAddTodo={(text, source, meta, dueDate) =>
              void handleAddTodo(text, source, meta, dueDate)
            }
            onSaveNote={(note) => void handleSaveNote(note)}
            onGoToTodo={() => setActiveTab("todo")}
            onGoToNotes={() => setActiveTab("notes")}
            onOpenAuth={() => setAuthModalOpen(true)}
          />
        )}

        {activeTab === "todo" && (
          <TodoListTab
            key={`todo-${uid ?? "guest"}`}
            todos={todos}
            onAddTodo={(text, source, meta, dueDate, time, color) =>
              void handleAddTodo(text, source, meta, dueDate, time, color)
            }
            onToggleTodo={(id) => void handleToggleTodo(id)}
            onDeleteTodo={(id) => void handleDeleteTodo(id)}
            onUpdateTodoDate={(id, dueDate) =>
              void handleUpdateTodoDate(id, dueDate)
            }
            onUpdateTodoTime={(id, time) =>
              void handleUpdateTodoTime(id, time)
            }
            onUpdateTodoColor={(id, color) =>
              void handleUpdateTodoColor(id, color)
            }
            onClearCompleted={(dateFilter) =>
              void handleClearCompleted(dateFilter)
            }
            onContinueWithTask={handleContinueWithTask}
            onCheckDayWorkload={handleCheckDayWorkload}
          />
        )}

        {activeTab === "day-check" && (
          <DayCheckTab
            key={`day-check-${uid ?? "guest"}`}
            todos={todos}
            dayCheckSessions={dayCheckSessions}
            isSignedIn={Boolean(user)}
            prefillDayTasks={prefillDayTasks}
            onClearPrefillDayTasks={() => setPrefillDayTasks(null)}
            onSaveDayCheckSession={handleSaveDayCheckSession}
            onDeleteDayCheckSession={(id) =>
              void handleDeleteDayCheckSession(id)
            }
            onClearAllDayCheckSessions={() => void handleClearAllDayChecks()}
            onAddTodo={(text, source, meta, dueDate, time, color) =>
              void handleAddTodo(text, source, meta, dueDate, time, color)
            }
            onSaveNote={(note) => void handleSaveNote(note)}
            onContinueWithTask={handleContinueWithTask}
            onGoToNotes={() => setActiveTab("notes")}
            onOpenAuth={() => setAuthModalOpen(true)}
          />
        )}

        {activeTab === "interview" && (
          <VoiceInterviewTab
            key={`interview-${uid ?? "guest"}`}
            todos={todos}
            interviews={interviews}
            isSignedIn={Boolean(user)}
            onSaveInterview={handleSaveInterviewSession}
            onDeleteInterview={(id) => void handleDeleteInterviewSession(id)}
            onClearAllInterviews={() => void handleClearAllInterviews()}
            onAddTodo={(text, source, meta, dueDate, time, color) =>
              void handleAddTodo(text, source, meta, dueDate, time, color)
            }
            onSaveNote={(note) => void handleSaveNote(note)}
            onGoToTodo={() => setActiveTab("todo")}
            onGoToNotes={() => setActiveTab("notes")}
            onOpenAuth={() => setAuthModalOpen(true)}
          />
        )}

        {activeTab === "notes" && (
          <SavedNotesTab
            key={`notes-${uid ?? "guest"}`}
            notes={notes}
            todos={todos}
            isSignedIn={Boolean(user)}
            onAddTodo={(text, source, meta, dueDate) =>
              void handleAddTodo(text, source, meta, dueDate)
            }
            onDeleteNote={(id) => void handleDeleteNote(id)}
            onContinueWithTask={handleContinueWithTask}
            onOpenAuth={() => setAuthModalOpen(true)}
          />
        )}
      </main>

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={() => setAuthModalOpen(false)}
      />
    </div>
  );
}
