import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CalendarClock,
  Check,
  CheckCircle2,
  Loader2,
  Plus,
  Scale,
  Trash2,
} from "lucide-react";
import { postApiJson } from "../lib/api";
import {
  DEFAULT_TODO_COLOR,
  type DayCheckResponse,
  type DayCheckSession,
  type SavedResourceItem,
  type TodoItem,
  type WorkloadLevel,
  getTodayDateString,
  getTomorrowDateString,
} from "../types";

interface DayCheckTabProps {
  todos: TodoItem[];
  dayCheckSessions: DayCheckSession[];
  isSignedIn: boolean;
  prefillDayTasks: string | null;
  onClearPrefillDayTasks: () => void;
  onSaveDayCheckSession: (session: {
    id?: string;
    title: string;
    tasksText: string;
    capacity: string;
    result: DayCheckResponse;
    userVerdict?: string | null;
    itemChoices?: Record<string, "today" | "later">;
  }) => Promise<string>;
  onDeleteDayCheckSession: (id: string) => void;
  onClearAllDayCheckSessions: () => void;
  onAddTodo: (
    text: string,
    sourceTask?: string,
    meta?: string,
    dueDate?: string,
    time?: string,
    color?: string
  ) => void;
  onSaveNote: (note: {
    kind: "steps" | "day-check";
    title: string;
    summary: string;
    context: string;
    items: SavedResourceItem[];
  }) => void;
  onContinueWithTask: (taskTitle?: string) => void;
  onGoToNotes: () => void;
  onOpenAuth: () => void;
}

const CAPACITY_OPTIONS = [
  "Náročný / unavený den (málo kapacity)",
  "Běžný den (normální kapacita)",
  "Dobrý den (hodně energie a času)",
];

const EXAMPLE_DAY_PLAN = [
  "Dodělat prezentaci na zítřejší poradu",
  "Odpovědět na 12 pracovních e-mailů",
  "14:00 Zubař",
  "Napsat úvod seminární práce",
  "Nakoupit a uvařit večeři",
  "18:30 Běh / cvičení",
].join("\n");

const USER_FEELING_OPTIONS = [
  {
    id: "handle",
    label: "Zvládnu to dnes v pohodě",
    note: "Skvělé — držte se hlavně postupného tempa a nezapomeňte na krátkou pauzu.",
  },
  {
    id: "stretch",
    label: "Bude to náročnější, ale zkusím to",
    note: "Rozumné. Kdyby energie během dne klesla, klidně pak některý bod bez výčitek přesuňte na zítra.",
  },
  {
    id: "trim",
    label: "Uznávám, něco si raději přesunu",
    note: "Chytré rozhodnutí. Vyberte si níže u jednotlivých bodů, co si necháte na dnes a co posunete na zítra.",
  },
] as const;

function extractStartTime(slot: string): string {
  const match = slot.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (!match) return "";
  const hh = match[1].padStart(2, "0");
  const mm = match[2];
  return `${hh}:${mm}`;
}

function getWorkloadDisplay(level: WorkloadLevel): {
  label: string;
  textColor: string;
  bgColor: string;
  borderColor: string;
  Icon: React.ComponentType<{ className?: string }>;
} {
  switch (level) {
    case "lehky":
      return {
        label: "Orientační odhad AI: Lehký a zvládnutelný den",
        textColor: "text-[#0E3F30]",
        bgColor: "bg-[#CFECE0]",
        borderColor: "border-[#94CCB7]",
        Icon: CheckCircle2,
      };
    case "primereny":
      return {
        label: "Orientační odhad AI: Přiměřený denní plán",
        textColor: "text-amber-900",
        bgColor: "bg-amber-50",
        borderColor: "border-amber-200",
        Icon: Scale,
      };
    case "pretizeny":
      return {
        label: "Orientační odhad AI: Je toho dnes dost — rozvrhli jsme to a uvidíte, co se stihne",
        textColor: "text-amber-900",
        bgColor: "bg-amber-50",
        borderColor: "border-amber-200",
        Icon: CalendarClock,
      };
  }
}

function formatShortDate(ms: number): string {
  try {
    return new Intl.DateTimeFormat("cs-CZ", {
      day: "numeric",
      month: "numeric",
    }).format(new Date(ms));
  } catch {
    return "";
  }
}

function deriveDayPlanTitle(tasksText: string): string {
  const firstLine = tasksText
    .split("\n")
    .map((l) => l.replace(/^[-•*\s]+/, "").trim())
    .find((l) => l.length > 0);
  if (firstLine) return firstLine.slice(0, 140);
  return "Denní plán";
}

export const DayCheckTab: React.FC<DayCheckTabProps> = ({
  todos,
  dayCheckSessions,
  isSignedIn,
  prefillDayTasks,
  onClearPrefillDayTasks,
  onSaveDayCheckSession,
  onDeleteDayCheckSession,
  onClearAllDayCheckSessions,
  onAddTodo,
  onSaveNote,
  onContinueWithTask,
  onGoToNotes,
  onOpenAuth,
}) => {
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [tasksText, setTasksText] = useState("");
  const [capacity, setCapacity] = useState(CAPACITY_OPTIONS[1]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DayCheckResponse | null>(null);
  const [userVerdict, setUserVerdict] = useState<string | null>(null);
  const [itemChoices, setItemChoices] = useState<
    Record<string, "today" | "later">
  >({});

  const hasUserInteractedRef = useRef(false);
  const requestNonceRef = useRef(0);

  const loadDayCheckSession = (session: DayCheckSession) => {
    requestNonceRef.current += 1;
    setLoading(false);
    setActiveSessionId(session.id);
    setTasksText(session.tasksText);
    setCapacity(session.capacity || CAPACITY_OPTIONS[1]);
    setResult(session.result);
    setUserVerdict(session.userVerdict ?? null);
    setItemChoices(session.itemChoices || {});
    setError(null);
  };

  const handleStartNewDayPlan = () => {
    hasUserInteractedRef.current = true;
    requestNonceRef.current += 1;
    setLoading(false);
    setActiveSessionId(null);
    setTasksText("");
    setCapacity(CAPACITY_OPTIONS[1]);
    setResult(null);
    setUserVerdict(null);
    setItemChoices({});
    setError(null);
  };

  useEffect(() => {
    if (prefillDayTasks) {
      hasUserInteractedRef.current = true;
      requestNonceRef.current += 1;
      setLoading(false);
      setActiveSessionId(null);
      setTasksText(prefillDayTasks);
      setResult(null);
      setError(null);
      setUserVerdict(null);
      setItemChoices({});
      onClearPrefillDayTasks();
    }
  }, [prefillDayTasks, onClearPrefillDayTasks]);

  useEffect(() => {
    if (
      !hasUserInteractedRef.current &&
      !prefillDayTasks &&
      activeSessionId === null &&
      !result &&
      !tasksText.trim() &&
      dayCheckSessions.length > 0
    ) {
      loadDayCheckSession(dayCheckSessions[0]);
    }
  }, [dayCheckSessions, prefillDayTasks, activeSessionId, result, tasksText]);

  const activeTodos = todos.filter((t) => !t.completed);

  const isTaskInTodo = (taskText: string) => {
    const normalized = taskText.trim().toLowerCase();
    return todos.some((item) => item.text.trim().toLowerCase() === normalized);
  };

  const handleLoadFromTodo = () => {
    hasUserInteractedRef.current = true;
    if (activeTodos.length === 0) return;
    const lines = activeTodos
      .map((t) => (t.time ? `${t.time} ${t.text}` : t.text))
      .join("\n");
    setTasksText((prev) => (prev.trim() ? `${prev.trim()}\n${lines}` : lines));
    if (error) setError(null);
  };

  const persistCurrentChoices = (
    nextVerdict: string | null,
    nextChoices: Record<string, "today" | "later">
  ) => {
    if (!result || !tasksText.trim()) return;
    const currentNonce = requestNonceRef.current;
    void onSaveDayCheckSession({
      id: activeSessionId ?? undefined,
      title: deriveDayPlanTitle(tasksText),
      tasksText: tasksText.trim(),
      capacity,
      result,
      userVerdict: nextVerdict,
      itemChoices: nextChoices,
    }).then((savedId) => {
      if (requestNonceRef.current === currentNonce) {
        setActiveSessionId(savedId);
      }
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    hasUserInteractedRef.current = true;
    const trimmed = tasksText.trim();
    if (!trimmed) {
      setError("Napište prosím vše, co dnes máte v plánu.");
      return;
    }

    const currentNonce = ++requestNonceRef.current;
    setLoading(true);
    setError(null);
    setUserVerdict(null);
    setItemChoices({});

    try {
      const data = await postApiJson<Partial<DayCheckResponse>>(
        "/api/day-check",
        {
          tasksText: trimmed,
          capacity,
        },
        "Nepodařilo se rozvrhnout denní plán. Zkuste to prosím znovu."
      );

      if (requestNonceRef.current !== currentNonce) return;

      const typed: DayCheckResponse = {
        workloadLevel:
          data.workloadLevel === "lehky" || data.workloadLevel === "pretizeny"
            ? data.workloadLevel
            : "primereny",
        overallVerdict:
          data.overallVerdict ||
          "Rozhodnutí, co dnes stihnete, je vždy na vás.",
        schedule: Array.isArray(data.schedule) ? data.schedule : [],
        gentleTip: data.gentleTip || "",
      };
      setResult(typed);

      const savedItems: SavedResourceItem[] = (typed.schedule || [])
        .slice(0, 200)
        .map((s) => ({
          title: `${s.timeSlot}: ${s.task}`,
          detail: s.advice,
          extra:
            s.adviceType === "zvazit_odlozeni"
              ? "AI tip: zvážit přesun"
              : "AI tip: nechat na dnes",
        }));

      if (savedItems.length > 0) {
        const display = getWorkloadDisplay(typed.workloadLevel);
        onSaveNote({
          kind: "day-check",
          title: display.label,
          summary: typed.overallVerdict,
          context: capacity,
          items: savedItems,
        });
      }

      void onSaveDayCheckSession({
        id: activeSessionId ?? undefined,
        title: deriveDayPlanTitle(trimmed),
        tasksText: trimmed,
        capacity,
        result: typed,
        userVerdict: null,
        itemChoices: {},
      }).then((savedId) => {
        if (requestNonceRef.current === currentNonce) {
          setActiveSessionId(savedId);
        }
      });
    } catch (err) {
      if (requestNonceRef.current !== currentNonce) return;
      setError(
        err instanceof Error
          ? err.message
          : "Došlo k chybě při spojení se serverem."
      );
    } finally {
      if (requestNonceRef.current === currentNonce) {
        setLoading(false);
      }
    }
  };

  const workloadDisplay = result
    ? getWorkloadDisplay(result.workloadLevel)
    : null;
  const activeFeeling = USER_FEELING_OPTIONS.find((f) => f.id === userVerdict);

  return (
    <div className="flex flex-col lg:flex-row gap-6 items-start">
      <aside
        aria-label="Panýlek uložených denních plánů"
        className="w-full lg:w-64 xl:w-72 shrink-0 bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-4 space-y-3.5 lg:sticky lg:top-6"
      >
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wide text-[#0E2B22]">
            Denní plány ({dayCheckSessions.length})
          </h2>
          <p className="text-[11px] text-[#355A4E] mt-0.5">
            {isSignedIn
              ? "Uloženo k Vašemu účtu"
              : "Uloženo jen v prohlížeči"}
          </p>
        </div>

        <button
          type="button"
          onClick={handleStartNewDayPlan}
          className="w-full inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-xs font-semibold text-[#0A2B21] hover:bg-[#8ED3B8] transition-colors whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>+ Nový denní plán</span>
        </button>

        {dayCheckSessions.length === 0 ? (
          <p className="text-xs text-[#3D6558] leading-relaxed py-2">
            Zatím tu nemáte žádný denní plán. Po rozvržení dne se tady vytvoří
            jeho panýlek.
          </p>
        ) : (
          <div className="space-y-2 max-h-[300px] lg:max-h-[520px] overflow-y-auto pr-0.5">
            {dayCheckSessions.map((session) => {
              const isSelected = session.id === activeSessionId;
              const blockCount = session.result.schedule.length;
              return (
                <div
                  key={session.id}
                  className={`flex items-start justify-between gap-1.5 rounded-lg border p-2.5 text-xs transition-colors ${
                    isSelected
                      ? "bg-[#A4DEC7] border-[#6EBCA0] text-[#0A2B21]"
                      : "bg-[#F5FBF8] border-[#BBDCD0] text-[#174838] hover:bg-[#DCEEE6]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      hasUserInteractedRef.current = true;
                      loadDayCheckSession(session);
                    }}
                    className="flex-1 min-w-0 text-left space-y-0.5"
                  >
                    <p
                      className={`truncate ${
                        isSelected ? "font-semibold" : "font-medium"
                      }`}
                    >
                      {session.title}
                    </p>
                    <p className="text-[11px] opacity-75 tabular-nums">
                      {blockCount}{" "}
                      {blockCount === 1
                        ? "položka"
                        : blockCount >= 2 && blockCount <= 4
                        ? "položky"
                        : "položek"}
                      {session.updatedAt
                        ? ` · ${formatShortDate(session.updatedAt)}`
                        : ""}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onDeleteDayCheckSession(session.id);
                      if (activeSessionId === session.id) {
                        handleStartNewDayPlan();
                      }
                    }}
                    title="Smazat denní plán"
                    aria-label={`Smazat denní plán ${session.title}`}
                    className="p-1 rounded text-[#3D6B5B] hover:text-red-700 hover:bg-red-50/70 transition-colors shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div className="pt-2 border-t border-[#CBE3D8] flex flex-col gap-2">
          {dayCheckSessions.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onClearAllDayCheckSessions();
                handleStartNewDayPlan();
              }}
              className="w-full inline-flex items-center justify-center gap-1.5 min-h-[32px] px-2.5 py-1 rounded-lg bg-[#DCEEE6] border border-[#BBDCD0] text-[11px] font-medium text-[#2A5849] hover:bg-red-50 hover:border-red-200 hover:text-red-700 transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              <span>Smazat všechny plány</span>
            </button>
          )}

          {!isSignedIn && (
            <button
              type="button"
              onClick={onOpenAuth}
              className="w-full min-h-[32px] px-2.5 py-1 rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[11px] font-semibold text-[#113D30] hover:bg-[#C3E4D6] transition-colors"
            >
              Přihlásit přes Google
            </button>
          )}
        </div>
      </aside>

      <div className="flex-1 min-w-0 w-full grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section
          aria-labelledby="day-check-form-heading"
          className="lg:col-span-5 bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-6 sm:p-7"
        >
        <div className="mb-6">
          <h2
            id="day-check-form-heading"
            className="text-xl font-semibold tracking-tight text-[#0E2B22]"
          >
            Kontrola denního plánu
          </h2>
          <p className="mt-1.5 text-sm text-[#355A4E] leading-relaxed">
            Sepište vše, co dnes máte (práci, doktora, koníčky i drobnosti). AI
            zkusí den přehledně rozvrhnout a jen vám poradí — jestli to
            zvládnete, si pak rozhodnete sami.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <label
                htmlFor="day-plan-textarea"
                className="text-sm font-medium text-[#12382D]"
              >
                Co všechno dnes máte v plánu?
              </label>
              <div className="flex items-center gap-2 text-xs">
                {activeTodos.length > 0 && (
                  <button
                    type="button"
                    onClick={handleLoadFromTodo}
                    className="px-2.5 py-1 rounded-md bg-[#D5ECE2] border border-[#B2D7C8] text-[#123B2E] hover:bg-[#C3E4D6] font-medium whitespace-nowrap transition-colors"
                  >
                    + Načíst z kalendáře ({activeTodos.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setTasksText(EXAMPLE_DAY_PLAN);
                    if (error) setError(null);
                  }}
                  className="px-2.5 py-1 rounded-md bg-[#D5ECE2] hover:bg-[#C3E4D6] text-[#123B2E] whitespace-nowrap transition-colors"
                >
                  Vložit příklad
                </button>
              </div>
            </div>

            <textarea
              id="day-plan-textarea"
              rows={8}
              value={tasksText}
              onChange={(e) => {
                setTasksText(e.target.value);
                if (error) setError(null);
              }}
              placeholder={
                "Napište každou povinnost, doktora, koníček nebo úkol na nový řádek…\nnapř.\n– dodělat prezentaci na poradu\n– 14:00 zubař\n– nakoupit a uklidit\n– večer běh"
              }
              className="w-full rounded-lg border border-[#B5D7C9] bg-[#F5FBF8] px-3.5 py-2.5 text-sm text-[#0E2B22] placeholder:text-[#6E9285] focus:border-[#62B596] focus:outline-none focus:ring-2 focus:ring-[#62B596]/25 transition-colors leading-relaxed"
            />
          </div>

          <div>
            <span className="block text-sm font-medium text-[#12382D] mb-2">
              Jakou máte dnes reálnou kapacitu?
            </span>
            <div
              role="radiogroup"
              aria-label="Denní kapacita"
              className="space-y-2"
            >
              {CAPACITY_OPTIONS.map((option) => {
                const active = capacity === option;
                return (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setCapacity(option)}
                    className={`w-full min-h-[42px] px-3.5 py-2 text-left text-sm rounded-lg border transition-colors ${
                      active
                        ? "bg-[#A4DEC7] border-[#6EBCA0] text-[#0A2B21] font-semibold"
                        : "bg-[#D5ECE2] border-[#B4DACB] text-[#123B2E] hover:bg-[#C3E4D6]"
                    }`}
                  >
                    {option}
                  </button>
                );
              })}
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2.5 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-[#0A2B21] text-sm font-semibold hover:bg-[#8ED3B8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#57AC8C] disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{loading ? "Rozvrhuji den…" : "Rozvrhnout den a poradit"}</span>
          </button>
        </form>
      </section>

      <section
        aria-labelledby="day-check-result-heading"
        className="lg:col-span-7 bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-6 sm:p-8"
      >
        <div className="pb-5 border-b border-[#CBE3D8]">
          <h2
            id="day-check-result-heading"
            className="text-xl font-semibold tracking-tight text-[#0E2B22]"
          >
            Návrh rozvržení dne (rozhodnutí je na vás)
          </h2>
          <p className="mt-1 text-xs text-[#355A4E]">
            AI navrhne časové bloky a poradí, vy sami si řeknete, co dnes
            zvládnete
          </p>
        </div>

        {loading && (
          <div className="space-y-4 pt-6 animate-pulse" aria-busy="true">
            <div className="h-12 w-full bg-[#D5ECE2] rounded-lg" />
            <div className="h-4 w-3/4 bg-[#C8E4D8] rounded" />
            <div className="h-4 w-5/6 bg-[#D5ECE2] rounded" />
            <div className="h-4 w-2/3 bg-[#D5ECE2] rounded" />
          </div>
        )}

        {!loading && !result && (
          <div className="py-12 text-center max-w-md mx-auto">
            <p className="text-sm font-medium text-[#0E2B22]">
              Nechte si den poskládat do časových bloků
            </p>
            <p className="mt-2 text-sm text-[#355A4E] leading-relaxed">
              Když toho máme v hlavě moc, nevíme co dřív. AI vám položky
              orientačně rozvrhne do dne a napíše svůj tip, ale vy sami si u
              každé věci určíte, jestli ji dnes dáte.
            </p>
          </div>
        )}

        {!loading && result && workloadDisplay && (
          <div className="pt-5 space-y-6">
            <div
              className={`rounded-lg border ${workloadDisplay.borderColor} ${workloadDisplay.bgColor} p-4`}
            >
              <div
                className={`flex items-center gap-2 text-sm font-semibold ${workloadDisplay.textColor}`}
              >
                <workloadDisplay.Icon className="w-4 h-4 shrink-0" />
                <span>{workloadDisplay.label}</span>
              </div>
              <p className="mt-2 text-sm text-[#0E2B22] leading-relaxed">
                {result.overallVerdict}
              </p>
            </div>

            <div className="rounded-lg border border-[#C1DDD1] bg-[#DCEEE6] p-4 space-y-3">
              <p className="text-xs font-semibold text-[#0E2B22]">
                Jak to vidíte vy? (Vaše vlastní rozhodnutí):
              </p>
              <div className="flex flex-wrap gap-2">
                {USER_FEELING_OPTIONS.map((opt) => {
                  const active = userVerdict === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setUserVerdict(opt.id);
                        persistCurrentChoices(opt.id, itemChoices);
                      }}
                      className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs border transition-colors ${
                        active
                          ? "bg-[#A4DEC7] border-[#6EBCA0] text-[#0A2B21] font-semibold"
                          : "bg-[#E7F4EE] border-[#B4DACB] text-[#123B2E] hover:bg-[#CBE5DA]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              {activeFeeling && (
                <p className="text-xs text-[#244B3F] leading-relaxed">
                  {activeFeeling.note}
                </p>
              )}
            </div>

            <div>
              <h3 className="text-sm font-semibold text-[#0E2B22] pb-2 border-b border-[#CBE3D8]">
                Navržené rozvržení dne ({result.schedule.length})
              </h3>
              <ul className="divide-y divide-[#CBE3D8]">
                {result.schedule.map((item, idx) => {
                  const choiceKey = String(idx);
                  const userChoice = itemChoices[choiceKey];
                  const added = isTaskInTodo(item.task);
                  const suggestedHour = extractStartTime(item.timeSlot);

                  return (
                    <li key={`${item.task}-${idx}`} className="py-4 space-y-2.5">
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-semibold text-[#155943] tabular-nums">
                              {item.timeSlot}
                            </span>
                            {item.adviceType === "zvazit_odlozeni" && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="inline-flex items-center gap-1 text-amber-800 font-medium">
                                  <CalendarClock className="w-3.5 h-3.5" />
                                  <span>Tip AI: zvážit jiný den</span>
                                </span>
                              </>
                            )}
                          </div>
                          <p
                            className={`text-sm font-medium ${
                              userChoice === "later"
                                ? "line-through text-[#668B7E]"
                                : "text-[#0E2B22]"
                            }`}
                          >
                            {item.task}
                          </p>
                          <p className="text-xs text-[#355A4E] leading-relaxed">
                            {item.advice}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              const nextChoices: Record<
                                string,
                                "today" | "later"
                              > = {
                                ...itemChoices,
                                [choiceKey]: "today",
                              };
                              setItemChoices(nextChoices);
                              persistCurrentChoices(userVerdict, nextChoices);
                            }}
                            className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] border transition-colors whitespace-nowrap ${
                              userChoice === "today"
                                ? "bg-[#A4DEC7] border-[#6EBCA0] text-[#0A2B21] font-semibold"
                                : "bg-[#D5ECE2] border-[#B2D7C8] text-[#123B2E] hover:bg-[#C3E4D6]"
                            }`}
                          >
                            Dnes to dám
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              const nextChoices: Record<
                                string,
                                "today" | "later"
                              > = {
                                ...itemChoices,
                                [choiceKey]: "later",
                              };
                              setItemChoices(nextChoices);
                              persistCurrentChoices(userVerdict, nextChoices);
                            }}
                            className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] border transition-colors whitespace-nowrap ${
                              userChoice === "later"
                                ? "bg-[#A4DEC7] border-[#6EBCA0] text-[#0A2B21] font-semibold"
                                : "bg-[#D5ECE2] border-[#B2D7C8] text-[#123B2E] hover:bg-[#C3E4D6]"
                            }`}
                          >
                            Nechám na jindy
                          </button>

                          <button
                            type="button"
                            onClick={() => onContinueWithTask(item.task)}
                            className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[11px] font-medium text-[#123B2E] hover:bg-[#C3E4D6] transition-colors whitespace-nowrap"
                          >
                            Rozdělit
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              if (!added) {
                                const targetDate =
                                  userChoice === "later"
                                    ? getTomorrowDateString()
                                    : getTodayDateString();
                                onAddTodo(
                                  item.task,
                                  "Rozvrh dne",
                                  undefined,
                                  targetDate,
                                  suggestedHour,
                                  DEFAULT_TODO_COLOR
                                );
                              }
                            }}
                            disabled={added}
                            className={`inline-flex items-center justify-center gap-1 min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors whitespace-nowrap ${
                              added
                                ? "bg-[#CFECE0] border-[#9CD0BC] text-[#114434] cursor-default"
                                : "bg-[#A4DEC7] border-[#72C0A2] text-[#0A2B21] hover:bg-[#8ED3B8]"
                            }`}
                          >
                            {added ? (
                              <>
                                <Check className="w-3 h-3" />
                                <span>V kalendáři</span>
                              </>
                            ) : (
                              <>
                                <Plus className="w-3 h-3" />
                                <span>
                                  {userChoice === "later"
                                    ? "Uložit na zítra"
                                    : "Do kalendáře"}
                                </span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>

            {result.gentleTip && (
              <div className="pt-3 border-t border-[#CBE3D8]">
                <p className="text-xs text-[#355A4E] leading-relaxed">
                  <span className="font-semibold text-[#0E2B22]">
                    Rada na závěr:
                  </span>{" "}
                  {result.gentleTip}
                </p>
              </div>
            )}

            <div className="pt-4 border-t border-[#CBE3D8] flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => onContinueWithTask()}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-[#0A2B21] text-xs font-semibold hover:bg-[#8ED3B8] transition-colors whitespace-nowrap"
              >
                <span>Pokračovat se zadáním dalšího úkolu</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={onGoToNotes}
                className="text-xs font-medium text-[#175B46] hover:text-[#0B2B21] underline underline-offset-2 whitespace-nowrap"
              >
                Zobrazit uložené podklady
              </button>
            </div>
          </div>
        )}
      </section>
      </div>
    </div>
  );
};
