/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from "react";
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
  type SavedResource,
  type SavedResourceItem,
  type TodoItem,
  getTodayDateString,
} from "./types";

const TODOS_STORAGE_KEY = "prvni-krok-todos-v1";
const NOTES_STORAGE_KEY = "prvni-krok-notes-v1";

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
  const [cloudTodos, setCloudTodos] = useState<TodoItem[]>([]);
  const [cloudNotes, setCloudNotes] = useState<SavedResource[]>([]);
  const [cloudError, setCloudError] = useState<string | null>(null);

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
    try {
      window.localStorage.setItem(TODOS_STORAGE_KEY, JSON.stringify(localTodos));
    } catch {
      // Ignore storage quota errors
    }
  }, [localTodos]);

  useEffect(() => {
    try {
      window.localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(localNotes));
    } catch {
      // Ignore storage quota errors
    }
  }, [localNotes]);

  const migrateGuestDataIfNeeded = useCallback(async (signedUser: User) => {
    const guestTodos = loadLocalTodos();
    const guestNotes = loadLocalNotes();
    if (guestTodos.length === 0 && guestNotes.length === 0) return;

    const uid = signedUser.uid;
    try {
      await ensureUserProfile(
        uid,
        signedUser.displayName || signedUser.email?.split("@")[0] || "Uživatel"
      );
      const batch = writeBatch(db);

      for (const item of guestTodos.slice(0, 30)) {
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
        batch.set(ref, payload);
      }

      for (const note of guestNotes.slice(0, 15)) {
        const safeId =
          note.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 100) ||
          makeDocId("note");
        const ref = doc(db, "users", uid, "notes", safeId);
        const safeItems = note.items
          .slice(0, 15)
          .map((i) => ({
            title: String(i.title || "").trim().slice(0, 300),
            detail: String(i.detail || "").trim().slice(0, 600),
            extra: String(i.extra || "").trim().slice(0, 120),
          }))
          .filter((i) => i.title.length > 0 || i.detail.length > 0);
        if (safeItems.length === 0) continue;
        batch.set(ref, {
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

      await batch.commit();
      setLocalTodos([]);
      setLocalNotes([]);
    } catch (error) {
      reportCloudIssue(error, OperationType.WRITE, `users/${uid}/migration`);
    }
  }, [reportCloudIssue]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      setCloudError(null);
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
      limit(100)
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
      limit(50)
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

  const todos = uid ? cloudTodos : localTodos;
  const notes = uid ? cloudNotes : localNotes;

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

    setLocalTodos((prev) => prev.filter((item) => item.id !== id));
  };

  const handleClearCompleted = async (dateFilter?: string) => {
    if (uid) {
      const completed = cloudTodos.filter(
        (t) => t.completed && (!dateFilter || t.dueDate === dateFilter)
      );
      if (completed.length === 0) return;
      try {
        const batch = writeBatch(db);
        for (const item of completed) {
          batch.delete(doc(db, "users", uid, "todos", item.id));
        }
        await batch.commit();
      } catch (error) {
        reportCloudIssue(error, OperationType.DELETE, `users/${uid}/todos`);
      }
      return;
    }

    setLocalTodos((prev) =>
      prev.filter(
        (item) => !(item.completed && (!dateFilter || item.dueDate === dateFilter))
      )
    );
  };

  const handleSaveNote = async (note: {
    kind: "steps" | "day-check";
    title: string;
    summary: string;
    context: string;
    items: SavedResourceItem[];
  }) => {
    const safeItems = note.items
      .slice(0, 15)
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
    setLocalNotes((prev) => [localNote, ...prev].slice(0, 30));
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
    setLocalNotes((prev) => prev.filter((item) => item.id !== id));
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
          {/* Horní vrstvené tmavší zelené vlny */}
          <path
            d="M-80,175 C190,65 440,260 760,155 C1060,55 1260,225 1520,120 L1520,0 L-80,0 Z"
            fill="#9BD3BE"
            fillOpacity="0.42"
          />
          <path
            d="M-80,115 C240,210 500,45 840,145 C1130,230 1310,80 1520,155 L1520,0 L-80,0 Z"
            fill="#56A88B"
            fillOpacity="0.28"
          />
          <path
            d="M-80,210 C220,110 470,295 790,190 C1090,90 1280,255 1520,165"
            fill="none"
            stroke="#2B7E62"
            strokeWidth="2.5"
            strokeOpacity="0.42"
          />

          {/* Střední plynulé vlnění přes stránku */}
          <path
            d="M-100,340 C210,445 480,235 810,345 C1110,445 1290,265 1540,360 L1540,495 C1240,395 990,535 680,435 C370,335 150,515 -100,420 Z"
            fill="#7FC1A9"
            fillOpacity="0.34"
          />
          <path
            d="M-80,380 C250,275 530,475 860,360 C1150,260 1330,420 1520,330"
            fill="none"
            stroke="#246F56"
            strokeWidth="2"
            strokeOpacity="0.35"
          />
          <path
            d="M-80,555 C240,655 520,465 840,575 C1140,675 1310,505 1520,595"
            fill="none"
            stroke="#348B6E"
            strokeWidth="2.5"
            strokeOpacity="0.38"
          />

          {/* Spodní výraznější zelené vlny */}
          <path
            d="M-80,685 C230,575 510,765 840,645 C1140,535 1320,710 1520,610 L1520,920 L-80,920 Z"
            fill="#8ACAB2"
            fillOpacity="0.44"
          />
          <path
            d="M-80,775 C270,680 540,860 880,755 C1160,665 1330,810 1520,730 L1520,920 L-80,920 Z"
            fill="#3B8E71"
            fillOpacity="0.32"
          />
          <path
            d="M-80,735 C250,835 540,650 870,765 C1160,865 1330,700 1520,785"
            fill="none"
            stroke="#1F6B52"
            strokeWidth="2.5"
            strokeOpacity="0.45"
          />
        </svg>
      </div>

      <header className="relative z-10 bg-[#E7F4EE]/90 backdrop-blur-[2px] border-b border-[#C7E2D6]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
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

      <main className="relative z-10 flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-9">
        <div className="mb-6 sm:mb-8 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-[#355A4E]">
              Malý experimentální prototyp pro překonání prvotního odkládání
              úkolů.
            </p>

            {authReady && !user && (
              <p className="text-xs text-[#355A4E]">
                Pracujete bez přihlášení ·{" "}
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="px-2.5 py-1 rounded-md bg-[#D5ECE2] hover:bg-[#C3E4D6] font-medium text-[#113D30] transition-colors"
                >
                  Přihlásit přes Google pro trvalé uložení
                </button>
              </p>
            )}

            {authReady && user && (
              <p className="text-xs text-[#175B46] font-medium">
                Přihlášený účet ({userLabel}) · To-do kalendář i podklady se
                průběžně ukládají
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
            todos={todos}
            prefillTask={prefillTask}
            onClearPrefill={() => setPrefillTask(null)}
            onAddTodo={(text, source, meta, dueDate) =>
              void handleAddTodo(text, source, meta, dueDate)
            }
            onSaveNote={(note) => void handleSaveNote(note)}
            onGoToTodo={() => setActiveTab("todo")}
            onGoToNotes={() => setActiveTab("notes")}
          />
        )}

        {activeTab === "todo" && (
          <TodoListTab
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
            todos={todos}
            prefillDayTasks={prefillDayTasks}
            onClearPrefillDayTasks={() => setPrefillDayTasks(null)}
            onAddTodo={(text, source, meta, dueDate, time, color) =>
              void handleAddTodo(text, source, meta, dueDate, time, color)
            }
            onSaveNote={(note) => void handleSaveNote(note)}
            onContinueWithTask={handleContinueWithTask}
            onGoToNotes={() => setActiveTab("notes")}
          />
        )}

        {activeTab === "interview" && (
          <VoiceInterviewTab
            todos={todos}
            onAddTodo={(text, source, meta, dueDate, time, color) =>
              void handleAddTodo(text, source, meta, dueDate, time, color)
            }
            onSaveNote={(note) => void handleSaveNote(note)}
            onGoToTodo={() => setActiveTab("todo")}
            onGoToNotes={() => setActiveTab("notes")}
          />
        )}

        {activeTab === "notes" && (
          <SavedNotesTab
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
