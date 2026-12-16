import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react";
import { postApiJson } from "../lib/api";
import {
  type AvailableTime,
  type EnergyLevel,
  type MicroStep,
  type SavedResourceItem,
  type StarterSession,
  type StepsResponse,
  type TodoItem,
  getTodayDateString,
} from "../types";

interface TaskStarterTabProps {
  todos: TodoItem[];
  starterSessions: StarterSession[];
  isSignedIn: boolean;
  prefillTask: string | null;
  onClearPrefill: () => void;
  onSaveStarterSession: (session: {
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
  }) => Promise<string>;
  onDeleteStarterSession: (id: string) => void;
  onClearAllStarterSessions: () => void;
  onAddTodo: (
    text: string,
    sourceTask?: string,
    meta?: string,
    dueDate?: string
  ) => void;
  onSaveNote: (note: {
    kind: "steps" | "day-check";
    title: string;
    summary: string;
    context: string;
    items: SavedResourceItem[];
  }) => void;
  onGoToTodo: () => void;
  onGoToNotes: () => void;
  onOpenAuth: () => void;
}

const TIME_OPTIONS: AvailableTime[] = [
  "10 min",
  "20 min",
  "45 min",
  "1 hodina",
];

const ENERGY_OPTIONS: { value: EnergyLevel; label: string }[] = [
  { value: "nízká", label: "Nízká" },
  { value: "střední", label: "Střední" },
  { value: "vysoká", label: "Vysoká" },
];

const OBSTACLE_OPTIONS = [
  "Přijde mi to složité, nevím jak začít",
  "Chybí mi zdroje / osnova, nevím jak na to",
  "Bojím se, že to nebude dobré",
  "Jsem unavený/á",
];

const EXAMPLE_TASKS = [
  "Seminární práce",
  "Úkol do školy",
  "Prezentace do práce",
  "Odpovězení na hromadu e-mailů",
];

function formatCustomDuration(hhmm: string): string {
  const match = /^([0-9]{1,2}):([0-9]{2})$/.exec(hhmm.trim());
  if (!match) return "30 min";
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  if (hours === 0 && mins === 0) return "20 min";

  const parts: string[] = [];
  if (hours > 0) {
    if (hours === 1) parts.push("1 hodina");
    else if (hours >= 2 && hours <= 4) parts.push(`${hours} hodiny`);
    else parts.push(`${hours} hodin`);
  }
  if (mins > 0) {
    parts.push(`${mins} min`);
  }
  return parts.join(" ");
}

function parseDurationToHHMM(label: string): string {
  const hoursMatch = /(\d+)\s*hodin/i.exec(label);
  const minsMatch = /(\d+)\s*min/i.exec(label);
  const hours = hoursMatch ? Math.min(23, Number(hoursMatch[1])) : 0;
  const mins = minsMatch ? Math.min(59, Number(minsMatch[1])) : 0;
  if (hours === 0 && mins === 0) return "00:30";
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

export const TaskStarterTab: React.FC<TaskStarterTabProps> = ({
  todos,
  starterSessions,
  isSignedIn,
  prefillTask,
  onClearPrefill,
  onSaveStarterSession,
  onDeleteStarterSession,
  onClearAllStarterSessions,
  onAddTodo,
  onSaveNote,
  onGoToTodo,
  onGoToNotes,
  onOpenAuth,
}) => {
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [task, setTask] = useState("");
  const [availableTime, setAvailableTime] = useState<AvailableTime>("20 min");
  const [isCustomTime, setIsCustomTime] = useState(false);
  const [customTime, setCustomTime] = useState("00:30");
  const [energy, setEnergy] = useState<EnergyLevel>("střední");
  const [selectedObstacle, setSelectedObstacle] = useState<string>(
    OBSTACLE_OPTIONS[0]
  );
  const [isCustomObstacle, setIsCustomObstacle] = useState(false);
  const [customObstacle, setCustomObstacle] = useState("");
  const [targetDate, setTargetDate] = useState<string>(getTodayDateString);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<StepsResponse | null>(null);
  const [stepHistory, setStepHistory] = useState<MicroStep[]>([]);
  const [lastTaskLabel, setLastTaskLabel] = useState<string>("");
  const [lastTimeLabel, setLastTimeLabel] = useState<string>("");
  const [lastEnergyLabel, setLastEnergyLabel] = useState<string>("");
  const [stepRound, setStepRound] = useState(1);

  const taskInputRef = useRef<HTMLTextAreaElement | null>(null);
  const hasUserInteractedRef = useRef(false);
  const requestNonceRef = useRef(0);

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

  const loadStarterSession = (session: StarterSession) => {
    setActiveSessionId(session.id);
    setTask(session.task);
    setLastTaskLabel(session.task);
    setLastTimeLabel(session.availableTime);
    setLastEnergyLabel(session.energy);

    const matchedTime = TIME_OPTIONS.find((opt) => opt === session.availableTime);
    if (matchedTime) {
      setIsCustomTime(false);
      setAvailableTime(matchedTime);
    } else if (session.availableTime?.trim()) {
      setIsCustomTime(true);
      setCustomTime(parseDurationToHHMM(session.availableTime));
    } else {
      setIsCustomTime(false);
      setAvailableTime("20 min");
    }

    setEnergy(session.energy);

    const matchedObstacle = OBSTACLE_OPTIONS.find(
      (opt) => opt === session.obstacle
    );
    if (matchedObstacle) {
      setIsCustomObstacle(false);
      setSelectedObstacle(matchedObstacle);
      setCustomObstacle("");
    } else if (session.obstacle?.trim()) {
      setIsCustomObstacle(true);
      setCustomObstacle(session.obstacle);
    } else {
      setIsCustomObstacle(false);
      setSelectedObstacle(OBSTACLE_OPTIONS[0]);
      setCustomObstacle("");
    }

    setStepHistory(session.steps);
    setStepRound(Math.max(1, session.round || 1));
    setTargetDate(session.targetDate || getTodayDateString());
    setResult({
      encouragement:
        session.encouragement ||
        "Pokračujte plynule dalšími kroky směrem k dokončení úkolu.",
      steps: session.steps.slice(-3),
    });
    setError(null);
  };

  useEffect(() => {
    if (prefillTask) {
      hasUserInteractedRef.current = true;
      setActiveSessionId(null);
      setTask(prefillTask);
      setResult(null);
      setStepHistory([]);
      setError(null);
      setStepRound(1);
      onClearPrefill();
      setTimeout(() => {
        taskInputRef.current?.focus();
      }, 40);
    }
  }, [prefillTask, onClearPrefill]);

  useEffect(() => {
    if (
      !hasUserInteractedRef.current &&
      !prefillTask &&
      activeSessionId === null &&
      !result &&
      !task.trim() &&
      starterSessions.length > 0
    ) {
      loadStarterSession(starterSessions[0]);
    }
  }, [starterSessions, prefillTask, activeSessionId, result, task]);

  const effectiveTime = isCustomTime
    ? formatCustomDuration(customTime)
    : availableTime;

  const effectiveObstacle = isCustomObstacle
    ? customObstacle.trim() || "Nechce se mi začít"
    : selectedObstacle;

  const isStepInTodo = (stepTitle: string) => {
    const normalized = stepTitle.trim().toLowerCase();
    return todos.some((item) => item.text.trim().toLowerCase() === normalized);
  };

  const requestSteps = async (previousSteps?: string[], taskOverride?: string) => {
    hasUserInteractedRef.current = true;
    const trimmedTask = (taskOverride ?? task).trim();
    if (!trimmedTask) {
      setError("Napište prosím nejprve úkol, který odkládáte.");
      return;
    }

    const currentNonce = ++requestNonceRef.current;
    const isFollowUp = Boolean(previousSteps && previousSteps.length > 0);
    setLoading(true);
    setError(null);

    try {
      const data = await postApiJson<Partial<StepsResponse>>(
        "/api/steps",
        {
          task: trimmedTask,
          availableTime: effectiveTime,
          energy,
          obstacle: effectiveObstacle,
          previousSteps,
        },
        "AI odpověď se nepodařilo načíst napoprvé. Zkuste prosím kliknout ještě jednou — Váš postup zůstává uložený."
      );

      if (requestNonceRef.current !== currentNonce) return;

      const newSteps = Array.isArray(data.steps) ? data.steps : [];
      const typed: StepsResponse = {
        encouragement:
          data.encouragement || "Stačí udělat jen ten první malý pohyb.",
        steps: newSteps,
      };

      const nextRound = isFollowUp ? stepRound + 1 : 1;
      const nextHistory = isFollowUp ? [...stepHistory, ...newSteps] : [...newSteps];
      setResult(typed);
      setStepHistory(nextHistory);
      setLastTaskLabel(trimmedTask);
      setLastTimeLabel(effectiveTime);
      setLastEnergyLabel(energy);
      setStepRound(nextRound);

      if (typed.steps.length > 0) {
        onSaveNote({
          kind: "steps",
          title:
            nextRound > 1
              ? `${trimmedTask} (část ${nextRound})`
              : trimmedTask,
          summary: typed.encouragement,
          context:
            nextRound > 1
              ? `Pokračování · ${energy} energie`
              : `${effectiveTime} · ${energy} energie · ${effectiveObstacle}`,
          items: typed.steps.map((s) => ({
            title: s.title,
            detail: s.detail,
            extra: s.estimatedMinutes,
          })),
        });

        void onSaveStarterSession({
          id: isFollowUp ? activeSessionId ?? undefined : undefined,
          task: trimmedTask,
          availableTime: effectiveTime,
          energy,
          obstacle: effectiveObstacle,
          encouragement: typed.encouragement,
          steps: nextHistory,
          round: nextRound,
          targetDate,
          completed: false,
        }).then((savedId) => {
          if (requestNonceRef.current === currentNonce) {
            setActiveSessionId(savedId);
          }
        });
      }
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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void requestSteps();
  };

  const handleGenerateFollowUp = () => {
    if (!result || loading) return;
    const allPriorTitles = (stepHistory.length > 0 ? stepHistory : result.steps).map(
      (s) => s.title
    );
    void requestSteps(allPriorTitles, lastTaskLabel || task.trim());
  };

  const handleContinueNextTask = () => {
    hasUserInteractedRef.current = true;
    requestNonceRef.current += 1;
    setLoading(false);
    setActiveSessionId(null);
    setTask("");
    setResult(null);
    setStepHistory([]);
    setError(null);
    setLastTaskLabel("");
    setStepRound(1);
    setTimeout(() => {
      taskInputRef.current?.focus();
    }, 30);
  };

  const handleAddStep = (step: MicroStep) => {
    if (isStepInTodo(step.title)) return;
    onAddTodo(
      step.title,
      lastTaskLabel || task.trim(),
      step.estimatedMinutes,
      targetDate
    );
  };

  const handleAddAll = () => {
    if (!result) return;
    for (const step of result.steps) {
      if (!isStepInTodo(step.title)) {
        onAddTodo(
          step.title,
          lastTaskLabel || task.trim(),
          step.estimatedMinutes,
          targetDate
        );
      }
    }
  };

  const allAdded =
    result !== null &&
    result.steps.length > 0 &&
    result.steps.every((s) => isStepInTodo(s.title));

  const priorSteps =
    result && stepHistory.length > result.steps.length
      ? stepHistory.slice(0, stepHistory.length - result.steps.length)
      : [];

  const stepStartOffset = priorSteps.length;

  return (
    <div className="flex flex-col lg:flex-row gap-6 items-start">
      <aside
        aria-label="Panýlek rozpracovaných úkolů"
        className="w-full lg:w-64 xl:w-72 shrink-0 bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-4 space-y-3.5 lg:sticky lg:top-6"
      >
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wide text-[#0E2B22]">
            Úkoly ({starterSessions.length})
          </h2>
          <p className="text-[11px] text-[#355A4E] mt-0.5">
            {isSignedIn
              ? "Uloženo k Vašemu účtu"
              : "Uloženo jen v prohlížeči"}
          </p>
        </div>

        <button
          type="button"
          onClick={handleContinueNextTask}
          className="w-full inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-xs font-semibold text-[#0A2B21] hover:bg-[#8ED3B8] transition-colors whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>+ Nový úkol</span>
        </button>

        {starterSessions.length === 0 ? (
          <p className="text-xs text-[#3D6558] leading-relaxed py-2">
            Zatím tu nemáte žádný rozpracovaný úkol. Po vygenerování kroků se
            tady zobrazí jeho panýlek.
          </p>
        ) : (
          <div className="space-y-2 max-h-[300px] lg:max-h-[520px] overflow-y-auto pr-0.5">
            {starterSessions.map((session) => {
              const isSelected = session.id === activeSessionId;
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
                      requestNonceRef.current += 1;
                      setLoading(false);
                      loadStarterSession(session);
                    }}
                    className="flex-1 min-w-0 text-left space-y-0.5"
                  >
                    <p
                      className={`truncate ${
                        isSelected ? "font-semibold" : "font-medium"
                      }`}
                    >
                      {session.task}
                    </p>
                    <p className="text-[11px] opacity-75 tabular-nums">
                      {session.steps.length} kroků
                      {session.updatedAt
                        ? ` · ${formatShortDate(session.updatedAt)}`
                        : ""}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onDeleteStarterSession(session.id);
                      if (activeSessionId === session.id) {
                        handleContinueNextTask();
                      }
                    }}
                    title="Smazat rozpracovaný úkol"
                    aria-label={`Smazat úkol ${session.task}`}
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
          {starterSessions.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onClearAllStarterSessions();
                handleContinueNextTask();
              }}
              className="w-full inline-flex items-center justify-center gap-1.5 min-h-[32px] px-2.5 py-1 rounded-lg bg-[#DCEEE6] border border-[#BBDCD0] text-[11px] font-medium text-[#2A5849] hover:bg-red-50 hover:border-red-200 hover:text-red-700 transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              <span>Smazat všechny úkoly</span>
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
          aria-labelledby="starter-form-heading"
          className="lg:col-span-6 bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-6 sm:p-7"
        >
        <div className="mb-6">
          <h2
            id="starter-form-heading"
            className="text-xl font-semibold tracking-tight text-[#0E2B22]"
          >
            Začátek odkládaného úkolu
          </h2>
          <p className="mt-1.5 text-sm text-[#355A4E] leading-relaxed">
            Popište, co odkládáte a jak na tom teď jste. AI navrhne přesně 3
            drobné kroky, které zvládnete spustit bez velkého přemáhání.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          <div>
            <label
              htmlFor="procrastinated-task"
              className="block text-sm font-medium text-[#12382D] mb-2"
            >
              Jaký úkol teď odkládáte? (do práce, do školy i doma)
            </label>
            <textarea
              ref={taskInputRef}
              id="procrastinated-task"
              rows={3}
              value={task}
              onChange={(e) => {
                setTask(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Popište konkrétně úkol, např. seminární práce, úkol do školy, prezentace do práce, odpovězení na hromadu e-mailů…"
              className="w-full rounded-lg border border-[#B5D7C9] bg-[#F5FBF8] px-3.5 py-2.5 text-sm text-[#0E2B22] placeholder:text-[#6E9285] focus:border-[#62B596] focus:outline-none focus:ring-2 focus:ring-[#62B596]/25 transition-colors resize-none"
            />
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs text-[#3C6457]">
              <span className="mr-1">Příklady:</span>
              {EXAMPLE_TASKS.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => {
                    setTask(example);
                    if (error) setError(null);
                  }}
                  className="px-2.5 py-1 rounded-md bg-[#D5ECE2] hover:bg-[#C3E4D6] text-[#113D30] transition-colors text-left"
                >
                  {example}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <div>
              <span className="block text-sm font-medium text-[#12382D] mb-2">
                Čas na první rozjezd
              </span>
              <div
                role="radiogroup"
                aria-label="Dostupný čas"
                className="grid grid-cols-2 gap-2"
              >
                {TIME_OPTIONS.map((option) => {
                  const active = !isCustomTime && availableTime === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => {
                        setIsCustomTime(false);
                        setAvailableTime(option);
                      }}
                      className={`min-h-[42px] px-3 py-2 text-sm font-medium rounded-lg border transition-colors whitespace-nowrap ${
                        active
                          ? "bg-[#A4DEC7] border-[#6EBCA0] text-[#0A2B21] font-semibold"
                          : "bg-[#D5ECE2] border-[#B4DACB] text-[#123B2E] hover:bg-[#C3E4D6]"
                      }`}
                    >
                      {option}
                    </button>
                  );
                })}
                <button
                  type="button"
                  role="radio"
                  aria-checked={isCustomTime}
                  onClick={() => setIsCustomTime(true)}
                  className={`col-span-2 min-h-[38px] px-3 py-1.5 text-sm font-medium rounded-lg border transition-colors whitespace-nowrap ${
                    isCustomTime
                      ? "bg-[#A4DEC7] border-[#6EBCA0] text-[#0A2B21] font-semibold"
                      : "bg-[#D5ECE2] border-[#B4DACB] text-[#123B2E] hover:bg-[#C3E4D6]"
                  }`}
                >
                  Jiné
                </button>
              </div>
              {isCustomTime && (
                <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
                  <label
                    htmlFor="custom-duration-time"
                    className="text-xs font-medium text-[#184134] whitespace-nowrap"
                  >
                    Čas (hod:min):
                  </label>
                  <input
                    id="custom-duration-time"
                    type="time"
                    value={customTime}
                    onChange={(e) =>
                      setCustomTime(e.target.value || "00:30")
                    }
                    className="min-h-[38px] rounded-lg border border-[#B5D7C9] bg-[#F5FBF8] px-3 py-1.5 text-sm text-[#0E2B22] tabular-nums focus:border-[#62B596] focus:outline-none focus:ring-2 focus:ring-[#62B596]/25"
                  />
                  <span className="text-xs font-medium text-[#2A6350] tabular-nums">
                    ({formatCustomDuration(customTime)})
                  </span>
                </div>
              )}
            </div>

            <div>
              <span className="block text-sm font-medium text-[#12382D] mb-2">
                Aktuální energie
              </span>
              <div
                role="radiogroup"
                aria-label="Aktuální energie"
                className="grid grid-cols-3 gap-2"
              >
                {ENERGY_OPTIONS.map((option) => {
                  const active = energy === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setEnergy(option.value)}
                      className={`min-h-[42px] px-2.5 py-2 text-sm font-medium rounded-lg border transition-colors whitespace-nowrap ${
                        active
                          ? "bg-[#A4DEC7] border-[#6EBCA0] text-[#0A2B21] font-semibold"
                          : "bg-[#D5ECE2] border-[#B4DACB] text-[#123B2E] hover:bg-[#C3E4D6]"
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div>
            <span className="block text-sm font-medium text-[#12382D] mb-2">
              Proč se do úkolu nechce?
            </span>
            <div
              role="radiogroup"
              aria-label="Důvod odkládání"
              className="grid grid-cols-1 sm:grid-cols-2 gap-2.5"
            >
              {OBSTACLE_OPTIONS.map((option) => {
                const active = !isCustomObstacle && selectedObstacle === option;
                return (
                  <button
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => {
                      setIsCustomObstacle(false);
                      setSelectedObstacle(option);
                    }}
                    className={`min-h-[44px] px-3.5 py-2.5 text-left text-sm rounded-lg border transition-colors ${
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

            <div className="mt-2.5">
              <button
                type="button"
                onClick={() => setIsCustomObstacle((prev) => !prev)}
                className="inline-flex items-center px-3 py-1.5 rounded-lg bg-[#D5ECE2] border border-[#B4DACB] hover:bg-[#C3E4D6] text-xs font-medium text-[#123B2E] transition-colors"
              >
                {isCustomObstacle
                  ? "Skrýt vlastní důvod"
                  : "+ Napsat jiný vlastní důvod"}
              </button>

              {isCustomObstacle && (
                <input
                  type="text"
                  value={customObstacle}
                  onChange={(e) => setCustomObstacle(e.target.value)}
                  placeholder="Napište vlastní důvod, proč se do toho nechce…"
                  className="mt-2 w-full rounded-lg border border-[#B5D7C9] bg-[#F5FBF8] px-3.5 py-2 text-sm text-[#0E2B22] placeholder:text-[#6E9285] focus:border-[#62B596] focus:outline-none focus:ring-2 focus:ring-[#62B596]/25"
                />
              )}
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

          <div className="pt-1 flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={loading}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[44px] px-6 py-2.5 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-[#0A2B21] text-sm font-semibold hover:bg-[#8ED3B8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#57AC8C] disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {loading ? "Navrhuji první kroky…" : "Navrhnout první kroky"}
              </span>
            </button>

            {(task.trim() || result) && (
              <button
                type="button"
                onClick={handleContinueNextTask}
                disabled={loading}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2.5 rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[#123B2E] text-sm font-medium hover:bg-[#C3E4D6] transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Zadat nový úkol</span>
              </button>
            )}
          </div>
        </form>
      </section>

      <section
        aria-labelledby="steps-output-heading"
        className="lg:col-span-6 bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-6 sm:p-8"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-[#CBE3D8]">
          <div>
            <h2
              id="steps-output-heading"
              className="text-xl font-semibold tracking-tight text-[#0E2B22]"
            >
              Navržené první kroky
            </h2>
            <p className="mt-1 text-xs text-[#355A4E]">
              {result
                ? stepRound > 1
                  ? `${lastTaskLabel} · ${stepRound}. sada kroků (pokračování k dokončení úkolu)`
                  : `${lastTaskLabel} · úvodní čas ${lastTimeLabel || effectiveTime} · ${
                      lastEnergyLabel || energy
                    } energie`
                : "Přesně 3 malé konkrétní kroky — pak si můžete kdykoli přidávat další až do konce úkolu"}
            </p>
          </div>

          {result && (
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs text-[#264D40]">
                <span>Na den:</span>
                <input
                  type="date"
                  value={targetDate}
                  onChange={(e) => {
                    const nextDate = e.target.value || getTodayDateString();
                    setTargetDate(nextDate);
                    if (activeSessionId && result && stepHistory.length > 0) {
                      void onSaveStarterSession({
                        id: activeSessionId,
                        task: lastTaskLabel || task.trim(),
                        availableTime: lastTimeLabel || effectiveTime,
                        energy,
                        obstacle: effectiveObstacle,
                        encouragement: result.encouragement,
                        steps: stepHistory,
                        round: stepRound,
                        targetDate: nextDate,
                        completed: false,
                      });
                    }
                  }}
                  className="min-h-[36px] rounded-lg border border-[#B2D7C8] bg-[#F5FBF8] px-2.5 py-1 text-xs text-[#0E2B22] focus:border-[#62B596] focus:outline-none"
                />
              </label>

              <button
                type="button"
                onClick={handleAddAll}
                disabled={allAdded}
                className={`inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  allAdded
                    ? "bg-[#CFECE0] border-[#9CD0BC] text-[#114434] cursor-default"
                    : "bg-[#A4DEC7] border-[#72C0A2] text-[#0A2B21] hover:bg-[#8ED3B8]"
                }`}
              >
                {allAdded ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Vše přidáno</span>
                  </>
                ) : (
                  <>
                    <Plus className="w-3.5 h-3.5" />
                    <span>Přidat všechny 3</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>

        {loading && (
          <div className="divide-y divide-[#CBE3D8] pt-2" aria-busy="true">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="py-5 space-y-2.5 animate-pulse">
                <div className="h-4 w-2/3 bg-[#C8E4D8] rounded" />
                <div className="h-3.5 w-full bg-[#D8EEE5] rounded" />
                <div className="h-3.5 w-4/5 bg-[#D8EEE5] rounded" />
              </div>
            ))}
          </div>
        )}

        {!loading && !result && (
          <div className="py-12 text-center max-w-sm mx-auto">
            <p className="text-sm font-medium text-[#0E2B22]">
              Zatím tu žádné kroky nejsou
            </p>
            <p className="mt-2 text-sm text-[#355A4E] leading-relaxed">
              Popište vlevo konkrétní pracovní nebo osobní úkol, vyberte čas,
              energii a překážku a klikněte na{" "}
              <span className="font-semibold text-[#12382D]">
                Navrhnout první kroky
              </span>
              .
            </p>
          </div>
        )}

        {!loading && result && (
          <div className="pt-4">
            <p className="text-sm text-[#244B3F] leading-relaxed pb-4 border-b border-[#D2E8DF]">
              {result.encouragement}
            </p>

            {priorSteps.length > 0 && (
              <details className="mt-3 rounded-lg border border-[#C7E2D6] bg-[#DCEEE6] px-4 py-2.5">
                <summary className="cursor-pointer text-xs font-semibold text-[#134637] select-none">
                  Předchozí kroky ({priorSteps.length}) — klikněte pro zobrazení
                </summary>
                <ol className="mt-2.5 divide-y divide-[#CBE3D8] border-t border-[#CBE3D8]">
                  {priorSteps.map((prevStep, pIdx) => {
                    const added = isStepInTodo(prevStep.title);
                    return (
                      <li
                        key={`${prevStep.title}-${pIdx}`}
                        className="py-2 flex items-center justify-between gap-3 text-xs"
                      >
                        <span className="text-[#1A4639]">
                          <span className="font-semibold tabular-nums mr-1.5">
                            {String(pIdx + 1).padStart(2, "0")}.
                          </span>
                          {prevStep.title}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleAddStep(prevStep)}
                          disabled={added}
                          className={`shrink-0 px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap ${
                            added
                              ? "bg-[#CFECE0] border-[#9CD0BC] text-[#114434] cursor-default"
                              : "bg-[#F5FBF8] border-[#B2D7C8] text-[#123B2E] hover:bg-[#C3E4D6]"
                          }`}
                        >
                          {added ? "V To-do" : "+ To-do"}
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </details>
            )}

            <ol className="divide-y divide-[#CBE3D8]">
              {result.steps.map((step, index) => {
                const added = isStepInTodo(step.title);
                const numberLabel = String(stepStartOffset + index + 1).padStart(
                  2,
                  "0"
                );
                return (
                  <li key={`${stepStartOffset}-${step.title}-${index}`} className="py-5">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                      <div className="space-y-1.5">
                        <div className="flex items-baseline gap-2.5">
                          <span className="text-xs font-semibold text-[#1A634C] tabular-nums shrink-0">
                            {numberLabel}.
                          </span>
                          <h3 className="text-base font-semibold text-[#0E2B22] leading-snug">
                            {step.title}
                          </h3>
                        </div>
                        <p className="text-sm text-[#2D5246] leading-relaxed pl-6">
                          {step.detail}
                        </p>
                        <p className="text-xs text-[#477063] pl-6 tabular-nums">
                          Odhadovaný čas: {step.estimatedMinutes}
                        </p>
                      </div>

                      <div className="pl-6 sm:pl-0 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleAddStep(step)}
                          disabled={added}
                          className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap ${
                            added
                              ? "bg-[#CFECE0] border-[#9CD0BC] text-[#114434] cursor-default"
                              : "bg-[#A4DEC7] border-[#72C0A2] text-[#0A2B21] hover:bg-[#8ED3B8]"
                          }`}
                        >
                          {added ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>Přidáno do To-do</span>
                            </>
                          ) : (
                            <>
                              <Plus className="w-3.5 h-3.5" />
                              <span>Přidat do To-do listu</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>

            {error && (
              <div
                role="alert"
                className="mb-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
              >
                {error}
              </div>
            )}

            <div className="pt-5 border-t border-[#CBE3D8] space-y-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleGenerateFollowUp}
                  disabled={loading}
                  className="inline-flex items-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-[#0A2B21] text-xs font-semibold hover:bg-[#8ED3B8] disabled:opacity-60 transition-colors whitespace-nowrap"
                >
                  <span>Další 3 navazující kroky k tomuto úkolu</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={handleContinueNextTask}
                  disabled={loading}
                  className="inline-flex items-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[#123B2E] text-xs font-medium hover:bg-[#C3E4D6] transition-colors whitespace-nowrap"
                >
                  <span>Pokračovat se zadáním dalšího úkolu</span>
                </button>
              </div>

              <p className="text-[11px] text-[#436B5E] leading-relaxed">
                I když úvodní časový blok už vypršel, můžete si postupně
                klikat na „Další 3 navazující kroky k tomuto úkolu“ tak dlouho,
                dokud celý úkol nedotáhnete až do konce.
              </p>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  onClick={onGoToNotes}
                  className="text-xs font-medium text-[#175B46] hover:text-[#0B2B21] underline underline-offset-2 whitespace-nowrap"
                >
                  Zobrazit uložené podklady
                </button>
                <button
                  type="button"
                  onClick={onGoToTodo}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#175B46] hover:text-[#0B2B21] whitespace-nowrap"
                >
                  <span>Otevřít To-do kalendář</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}
        </section>
      </div>
    </div>
  );
};
