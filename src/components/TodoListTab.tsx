import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Palette,
  Plus,
  Trash2,
} from "lucide-react";
import {
  DEFAULT_TODO_COLOR,
  TODO_COLORS,
  type TodoItem,
  getTodayDateString,
} from "../types";

interface TodoListTabProps {
  todos: TodoItem[];
  onAddTodo: (
    text: string,
    sourceTask?: string,
    meta?: string,
    dueDate?: string,
    time?: string,
    color?: string
  ) => void;
  onToggleTodo: (id: string) => void;
  onDeleteTodo: (id: string) => void;
  onUpdateTodoDate: (id: string, dueDate: string) => void;
  onUpdateTodoTime: (id: string, time: string) => void;
  onUpdateTodoColor: (id: string, color: string) => void;
  onClearCompleted: (dateFilter?: string) => void;
  onContinueWithTask: (taskTitle?: string) => void;
  onCheckDayWorkload: (tasks: string[]) => void;
}

const WEEKDAYS_CS = ["Po", "Út", "St", "Čt", "Pá", "So", "Ne"];

function toDateStr(year: number, monthIndex: number, day: number): string {
  const m = String(monthIndex + 1).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${year}-${m}-${d}`;
}

function parseDateStr(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return new Date();
  return new Date(y, m - 1, d);
}

function formatFullCzechDate(dateStr: string): string {
  const date = parseDateStr(dateStr);
  const formatted = new Intl.DateTimeFormat("cs-CZ", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

function formatShortCzechDate(dateStr: string): string {
  const date = parseDateStr(dateStr);
  return new Intl.DateTimeFormat("cs-CZ", {
    day: "numeric",
    month: "numeric",
  }).format(date);
}

function formatMonthYearCs(year: number, monthIndex: number): string {
  const formatted = new Intl.DateTimeFormat("cs-CZ", {
    month: "long",
    year: "numeric",
  }).format(new Date(year, monthIndex, 1));
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

export const TodoListTab: React.FC<TodoListTabProps> = ({
  todos,
  onAddTodo,
  onToggleTodo,
  onDeleteTodo,
  onUpdateTodoDate,
  onUpdateTodoTime,
  onUpdateTodoColor,
  onClearCompleted,
  onContinueWithTask,
  onCheckDayWorkload,
}) => {
  const todayStr = getTodayDateString();
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [viewMode, setViewMode] = useState<"day" | "all">("day");
  const [newTask, setNewTask] = useState("");
  const [selectedTime, setSelectedTime] = useState<string>("");
  const [selectedColor, setSelectedColor] = useState<string>(
    DEFAULT_TODO_COLOR
  );
  const [editingColorId, setEditingColorId] = useState<string | null>(null);

  const initialDateObj = parseDateStr(todayStr);
  const [viewYear, setViewYear] = useState<number>(
    initialDateObj.getFullYear()
  );
  const [viewMonth, setViewMonth] = useState<number>(initialDateObj.getMonth());

  const tasksByDate = useMemo(() => {
    const map = new Map<
      string,
      { items: TodoItem[]; activeCount: number; completedCount: number }
    >();
    for (const item of todos) {
      const dateKey = item.dueDate || todayStr;
      const entry = map.get(dateKey) || {
        items: [],
        activeCount: 0,
        completedCount: 0,
      };
      entry.items.push(item);
      if (item.completed) {
        entry.completedCount += 1;
      } else {
        entry.activeCount += 1;
      }
      map.set(dateKey, entry);
    }

    for (const entry of map.values()) {
      entry.items.sort((a, b) => {
        if (a.completed !== b.completed) {
          return Number(a.completed) - Number(b.completed);
        }
        const timeA = a.time || "99:99";
        const timeB = b.time || "99:99";
        if (timeA !== timeB) return timeA.localeCompare(timeB);
        return a.createdAt - b.createdAt;
      });
    }

    return map;
  }, [todos, todayStr]);

  const calendarCells = useMemo(() => {
    const firstDayOfMonth = new Date(viewYear, viewMonth, 1);
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const startOffset = (firstDayOfMonth.getDay() + 6) % 7;

    const cells: Array<{
      dateStr: string;
      dayNum: number;
      inCurrentMonth: boolean;
    }> = [];

    const prevMonthDays = new Date(viewYear, viewMonth, 0).getDate();
    for (let i = startOffset - 1; i >= 0; i--) {
      const d = prevMonthDays - i;
      const prevDate = new Date(viewYear, viewMonth - 1, d);
      cells.push({
        dateStr: toDateStr(
          prevDate.getFullYear(),
          prevDate.getMonth(),
          prevDate.getDate()
        ),
        dayNum: d,
        inCurrentMonth: false,
      });
    }

    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({
        dateStr: toDateStr(viewYear, viewMonth, d),
        dayNum: d,
        inCurrentMonth: true,
      });
    }

    const remaining = (7 - (cells.length % 7)) % 7;
    for (let d = 1; d <= remaining; d++) {
      const nextDate = new Date(viewYear, viewMonth + 1, d);
      cells.push({
        dateStr: toDateStr(
          nextDate.getFullYear(),
          nextDate.getMonth(),
          nextDate.getDate()
        ),
        dayNum: d,
        inCurrentMonth: false,
      });
    }

    return cells;
  }, [viewYear, viewMonth]);

  const displayedTodos = useMemo(() => {
    const base =
      viewMode === "all"
        ? [...todos]
        : todos.filter((t) => (t.dueDate || todayStr) === selectedDate);

    return base.sort((a, b) => {
      if (viewMode === "all") {
        const dateCmp = (a.dueDate || todayStr).localeCompare(
          b.dueDate || todayStr
        );
        if (dateCmp !== 0) return dateCmp;
      }
      const timeA = a.time || "99:99";
      const timeB = b.time || "99:99";
      if (timeA !== timeB) return timeA.localeCompare(timeB);
      return Number(a.completed) - Number(b.completed);
    });
  }, [todos, viewMode, selectedDate, todayStr]);

  const activeCount = displayedTodos.filter((t) => !t.completed).length;
  const completedCount = displayedTodos.filter((t) => t.completed).length;

  const totalActive = todos.filter((t) => !t.completed).length;
  const totalCompleted = todos.filter((t) => t.completed).length;

  const handlePrevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const handleJumpToday = () => {
    const t = parseDateStr(todayStr);
    setViewYear(t.getFullYear());
    setViewMonth(t.getMonth());
    setSelectedDate(todayStr);
    setViewMode("day");
  };

  const handleSelectDay = (dateStr: string) => {
    setSelectedDate(dateStr);
    setViewMode("day");
    const parsed = parseDateStr(dateStr);
    setViewYear(parsed.getFullYear());
    setViewMonth(parsed.getMonth());
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTask.trim();
    if (!trimmed) return;
    onAddTodo(
      trimmed,
      undefined,
      undefined,
      selectedDate,
      selectedTime,
      selectedColor
    );
    setNewTask("");
  };

  const activeTasksForSelectedDay = todos
    .filter((t) => (t.dueDate || todayStr) === selectedDate && !t.completed)
    .sort((a, b) => (a.time || "99:99").localeCompare(b.time || "99:99"))
    .map((t) => (t.time ? `${t.time} — ${t.text}` : t.text));

  const selectedColorInfo =
    TODO_COLORS.find((c) => c.hex === selectedColor) || TODO_COLORS[0];

  return (
    <div className="space-y-8">
      <section
        aria-labelledby="calendar-heading"
        className="bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#CBE3D8]">
          <div>
            <h2
              id="calendar-heading"
              className="text-lg font-semibold text-[#0E2B22]"
            >
              Kalendář povinností
            </h2>
            <p className="mt-0.5 text-xs text-[#355A4E] tabular-nums">
              Celkem: {totalActive} ke splnění · {totalCompleted} hotovo
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrevMonth}
              aria-label="Předchozí měsíc"
              className="flex items-center justify-center min-w-[34px] min-h-[34px] rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[#123B2E] hover:bg-[#C3E4D6] transition-colors"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <span className="min-w-[130px] text-center text-sm font-semibold text-[#0E2B22]">
              {formatMonthYearCs(viewYear, viewMonth)}
            </span>

            <button
              type="button"
              onClick={handleNextMonth}
              aria-label="Další měsíc"
              className="flex items-center justify-center min-w-[34px] min-h-[34px] rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[#123B2E] hover:bg-[#C3E4D6] transition-colors"
            >
              <ChevronRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handleJumpToday}
              className="ml-1 min-h-[34px] px-3 py-1 rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-xs font-medium text-[#123B2E] hover:bg-[#C3E4D6] transition-colors whitespace-nowrap"
            >
              Dnes
            </button>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto sm:overflow-visible pb-1 sm:pb-0">
          <div className="min-w-[600px] sm:min-w-0 grid grid-cols-7 gap-1.5">
            {WEEKDAYS_CS.map((day) => (
              <div
                key={day}
                className="py-1 text-center text-[11px] font-semibold text-[#477063]"
              >
                {day}
              </div>
            ))}

            {calendarCells.map((cell) => {
              const dayData = tasksByDate.get(cell.dateStr);
              const dayItems = dayData?.items ?? [];
              const visibleItems = dayItems.slice(0, 3);
              const extraCount = dayItems.length - visibleItems.length;
              const isSelected =
                viewMode === "day" && selectedDate === cell.dateStr;
              const isToday = cell.dateStr === todayStr;

              return (
                <button
                  key={cell.dateStr}
                  type="button"
                  onClick={() => handleSelectDay(cell.dateStr)}
                  aria-label={`${formatFullCzechDate(cell.dateStr)}${
                    dayData && dayData.activeCount > 0
                      ? `, ${dayData.activeCount} položek ke splnění`
                      : ", bez nesplněných položek"
                  }`}
                  className={`min-h-[88px] sm:min-h-[104px] rounded-lg p-1.5 flex flex-col items-stretch justify-start gap-1 border text-left transition-colors ${
                    isSelected
                      ? "bg-[#C2E9D8] border-[#5BB190] text-[#0A2B21] ring-1 ring-[#5BB190]"
                      : cell.inCurrentMonth
                      ? "bg-[#DCEEE6] border-[#C1DED2] text-[#0E2B22] hover:bg-[#CBE5DA]"
                      : "bg-[#E2F1EA] border-transparent text-[#6A9082] hover:bg-[#D5ECE2]"
                  } ${isToday && !isSelected ? "ring-1 ring-[#57AC8C]" : ""}`}
                >
                  <div className="flex items-center justify-between gap-1 px-0.5">
                    <span
                      className={`text-xs tabular-nums leading-none ${
                        isToday || isSelected ? "font-bold" : "font-semibold"
                      }`}
                    >
                      {cell.dayNum}
                    </span>
                    {dayData &&
                      dayData.activeCount === 0 &&
                      dayData.completedCount > 0 && (
                        <span className="text-[10px] font-bold text-[#1E6B51] leading-none">
                          ✓
                        </span>
                      )}
                  </div>

                  {visibleItems.length > 0 && (
                    <div className="flex flex-col gap-1 min-w-0">
                      {visibleItems.map((item) => {
                        const itemColor = item.color || DEFAULT_TODO_COLOR;
                        return (
                          <div
                            key={item.id}
                            title={
                              item.time
                                ? `${item.time} — ${item.text}`
                                : item.text
                            }
                            className={`flex items-center gap-1 rounded px-1.5 py-0.5 min-w-0 ${
                              item.completed ? "opacity-60" : ""
                            }`}
                            style={{
                              backgroundColor: item.completed
                                ? "#D4E8DF"
                                : `${itemColor}2E`,
                            }}
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{ backgroundColor: itemColor }}
                            />
                            <span
                              className={`text-[11px] leading-tight truncate ${
                                item.completed
                                  ? "line-through text-[#5A7F72]"
                                  : "text-[#0E2B22] font-medium"
                              }`}
                            >
                              {item.time ? `${item.time} ` : ""}
                              {item.text}
                            </span>
                          </div>
                        );
                      })}
                      {extraCount > 0 && (
                        <span className="px-1 text-[10px] font-medium text-[#2A6350] tabular-nums leading-none">
                          +{extraCount} další
                        </span>
                      )}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <p className="mt-4 text-xs text-[#436B5E] leading-relaxed">
          Kliknutím na libovolný den níže přidáte nebo upravíte povinnosti,
          doktory, schůzky i koníčky — zapsané položky se rovnou zobrazí přímo v
          kalendáři.
        </p>
      </section>

      <section
        aria-labelledby="todo-heading"
        className="bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-6 sm:p-8"
      >
        <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#CBE3D8]">
          <div>
            <h2
              id="todo-heading"
              className="text-xl font-semibold tracking-tight text-[#0E2B22]"
            >
              {viewMode === "day"
                ? formatFullCzechDate(selectedDate)
                : "Všechny naplánované dny"}
            </h2>
            <p className="mt-1 text-xs text-[#355A4E] tabular-nums">
              {displayedTodos.length === 0
                ? "Na tento výběr zatím nemáte žádné položky"
                : `${activeCount} ke splnění · ${completedCount} hotovo`}
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#D5ECE2] rounded-lg">
            <button
              type="button"
              onClick={() => setViewMode("day")}
              className={`min-h-[34px] px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                viewMode === "day"
                  ? "bg-[#A4DEC7] text-[#0A2B21] font-semibold"
                  : "text-[#174838] hover:bg-[#C6E5D7]"
              }`}
            >
              Vybraný den
            </button>
            <button
              type="button"
              onClick={() => setViewMode("all")}
              className={`min-h-[34px] px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                viewMode === "all"
                  ? "bg-[#A4DEC7] text-[#0A2B21] font-semibold"
                  : "text-[#174838] hover:bg-[#CBE5DA]"
              }`}
            >
              Všechny dny
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div className="flex flex-col sm:flex-row gap-3">
            <label htmlFor="new-todo-input" className="sr-only">
              Napsat povinnost, doktora, koníček nebo úkol
            </label>
            <input
              id="new-todo-input"
              type="text"
              value={newTask}
              onChange={(e) => setNewTask(e.target.value)}
              placeholder={`Napište cokoli na ${formatShortCzechDate(
                selectedDate
              )} (úkol, doktor, koníček, schůzka)…`}
              className="flex-1 min-h-[44px] rounded-lg border border-[#B5D7C9] bg-[#F5FBF8] px-3.5 py-2 text-sm text-[#0E2B22] placeholder:text-[#6E9285] focus:border-[#62B596] focus:outline-none focus:ring-2 focus:ring-[#62B596]/25 transition-colors"
            />
            <button
              type="submit"
              disabled={!newTask.trim()}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-5 py-2 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-[#0A2B21] text-sm font-semibold hover:bg-[#8ED3B8] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              <span>Přidat na den</span>
            </button>
          </div>

          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-center gap-3">
              <label
                htmlFor="new-todo-time"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#184134]"
              >
                <Clock className="w-3.5 h-3.5 text-[#356C5A]" />
                <span>Čas:</span>
              </label>
              <div className="inline-flex items-center gap-2">
                <input
                  id="new-todo-time"
                  type="time"
                  value={selectedTime}
                  onChange={(e) => setSelectedTime(e.target.value)}
                  className="min-h-[38px] rounded-lg border border-[#B4DACB] bg-[#F5FBF8] px-3 py-1.5 text-sm text-[#0E2B22] tabular-nums focus:border-[#62B596] focus:outline-none focus:ring-2 focus:ring-[#62B596]/25"
                />
                {selectedTime && (
                  <button
                    type="button"
                    onClick={() => setSelectedTime("")}
                    className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#D5ECE2] border border-[#B4DACB] text-xs font-medium text-[#123B2E] hover:bg-[#C3E4D6] transition-colors whitespace-nowrap"
                  >
                    Bez času
                  </button>
                )}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#184134]">
                  <Palette className="w-3.5 h-3.5 text-[#356C5A]" />
                  <span>
                    Barva pro orientaci ({selectedColorInfo.name}):
                  </span>
                </span>
              </div>
              <div
                role="radiogroup"
                aria-label="Výběr z 20 barev (světlé a tmavé odstíny)"
                className="grid grid-cols-10 gap-1.5"
              >
                {TODO_COLORS.map((c) => {
                  const active = selectedColor === c.hex;
                  return (
                    <button
                      key={c.hex}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      title={c.name}
                      aria-label={`Barva ${c.name}`}
                      onClick={() => setSelectedColor(c.hex)}
                      className={`h-7 rounded-md flex items-center justify-center border transition-transform ${
                        active
                          ? "scale-105 ring-2 ring-[#0E2B22] border-white"
                          : "border-black/15 hover:scale-105"
                      }`}
                      style={{ backgroundColor: c.hex }}
                    >
                      {active && (
                        <Check
                          className={`w-3.5 h-3.5 stroke-[2.75] ${
                            c.darkIcon
                              ? "text-[#0E2B22]"
                              : "text-white drop-shadow-xs"
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </form>

        <div className="mt-5 pt-4 border-t border-[#CBE3D8] flex flex-wrap items-center gap-2.5">
          {viewMode === "day" && activeTasksForSelectedDay.length > 0 && (
            <button
              type="button"
              onClick={() => onCheckDayWorkload(activeTasksForSelectedDay)}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[#123B2E] hover:bg-[#C3E4D6] transition-colors whitespace-nowrap"
            >
              <Calendar className="w-3.5 h-3.5" />
              <span>Rozvrhnout a poradit k tomuto dni</span>
            </button>
          )}

          {completedCount > 0 && (
            <button
              type="button"
              onClick={() =>
                onClearCompleted(viewMode === "day" ? selectedDate : undefined)
              }
              className="min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[#123B2E] hover:bg-[#C3E4D6] transition-colors whitespace-nowrap"
            >
              Vyčistit splněné úkoly
            </button>
          )}

          <button
            type="button"
            onClick={() => onContinueWithTask()}
            className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-[#0A2B21] hover:bg-[#8ED3B8] transition-colors whitespace-nowrap"
          >
            <span>Pokračovat se zadáním dalšího úkolu</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {displayedTodos.length === 0 ? (
          <div className="py-12 text-center max-w-md mx-auto">
            <p className="text-sm font-medium text-[#0E2B22]">
              {viewMode === "day"
                ? `Na den ${formatShortCzechDate(
                    selectedDate
                  )} zatím nemáte žádné položky`
                : "Zatím nemáte žádné naplánované položky"}
            </p>
            <p className="mt-2 text-sm text-[#355A4E] leading-relaxed">
              Zapište si sem cokoli potřebujete — úkoly, doktora, koníček nebo
              schůzku, nastavte čas a vyberte si barvu.
            </p>
          </div>
        ) : (
          <ul className="mt-6 space-y-2.5">
            {displayedTodos.map((item) => {
              const itemDate = item.dueDate || todayStr;
              const itemColor = item.color || DEFAULT_TODO_COLOR;
              const isRecoloring = editingColorId === item.id;

              return (
                <li
                  key={item.id}
                  className="rounded-lg border p-3.5 transition-colors"
                  style={{
                    backgroundColor: item.completed
                      ? "#E4EEEA"
                      : `${itemColor}24`,
                    borderColor: item.completed
                      ? "#C6DBD2"
                      : `${itemColor}59`,
                  }}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={item.completed}
                        aria-label={
                          item.completed
                            ? `Označit "${item.text}" jako nesplněné`
                            : `Označit "${item.text}" jako splněné`
                        }
                        onClick={() => onToggleTodo(item.id)}
                        className="mt-0.5 flex items-center justify-center w-6 h-6 rounded-md border transition-colors shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#57AC8C]"
                        style={{
                          borderColor: item.completed ? "#6EBCA0" : "#9AC6B6",
                          backgroundColor: item.completed
                            ? "#A4DEC7"
                            : "#F5FBF8",
                        }}
                      >
                        {item.completed && (
                          <Check className="w-3.5 h-3.5 text-[#0A2B21] stroke-[2.5]" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setEditingColorId(isRecoloring ? null : item.id)
                        }
                        title="Změnit barvu položky"
                        aria-label={`Změnit barvu položky "${item.text}"`}
                        className="mt-1 w-4 h-4 rounded-sm border border-black/20 shrink-0 hover:scale-110 transition-transform"
                        style={{ backgroundColor: itemColor }}
                      />

                      <div className="min-w-0 flex-1 pt-0.5">
                        <p
                          onClick={() => onToggleTodo(item.id)}
                          className={`text-sm leading-relaxed cursor-pointer select-none transition-colors ${
                            item.completed
                              ? "line-through text-[#668B7E]"
                              : "text-[#0E2B22] font-medium"
                          }`}
                        >
                          {item.time && (
                            <span className="mr-2 font-semibold tabular-nums text-[#154A39]">
                              {item.time}
                            </span>
                          )}
                          {item.text}
                        </p>
                        {(viewMode === "all" ||
                          item.sourceTask ||
                          item.meta) && (
                          <p className="mt-0.5 text-xs text-[#477063] truncate tabular-nums">
                            {viewMode === "all"
                              ? `${formatShortCzechDate(itemDate)}`
                              : ""}
                            {viewMode === "all" &&
                            (item.sourceTask || item.meta)
                              ? " · "
                              : ""}
                            {item.sourceTask
                              ? `K úkolu: ${item.sourceTask}`
                              : ""}
                            {item.sourceTask && item.meta ? " · " : ""}
                            {item.meta ? item.meta : ""}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pl-9 sm:pl-0 shrink-0">
                      <input
                        type="time"
                        aria-label={`Upravit čas položky "${item.text}"`}
                        value={item.time || ""}
                        onChange={(e) =>
                          onUpdateTodoTime(item.id, e.target.value)
                        }
                        className="min-h-[34px] rounded-lg border border-[#B4DACB] bg-[#D5ECE2] px-2 py-1 text-[11px] text-[#123B2E] tabular-nums focus:border-[#62B596] focus:outline-none"
                      />

                      <input
                        type="date"
                        aria-label={`Změnit datum položky "${item.text}"`}
                        value={itemDate}
                        onChange={(e) => {
                          if (e.target.value) {
                            onUpdateTodoDate(item.id, e.target.value);
                          }
                        }}
                        className="min-h-[34px] rounded-lg border border-[#B4DACB] bg-[#D5ECE2] px-2 py-1 text-[11px] text-[#123B2E] focus:border-[#62B596] focus:outline-none"
                      />

                      {!item.completed && (
                        <button
                          type="button"
                          onClick={() => onContinueWithTask(item.text)}
                          className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[11px] font-medium text-[#123B2E] hover:bg-[#C3E4D6] transition-colors whitespace-nowrap"
                        >
                          Rozdělit
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onDeleteTodo(item.id)}
                        aria-label={`Smazat položku "${item.text}"`}
                        className="flex items-center justify-center min-w-[34px] min-h-[34px] rounded-lg bg-[#D5ECE2] text-[#355A4E] hover:text-red-700 hover:bg-red-50 transition-colors shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {isRecoloring && (
                    <div className="mt-3 pt-2.5 border-t border-[#CBE3D8]">
                      <p className="text-[11px] text-[#355A4E] mb-1.5">
                        Vyberte barvu pro tuto položku:
                      </p>
                      <div className="grid grid-cols-10 gap-1.5">
                        {TODO_COLORS.map((c) => {
                          const active = itemColor === c.hex;
                          return (
                            <button
                              key={c.hex}
                              type="button"
                              title={c.name}
                              aria-label={`Změnit na ${c.name}`}
                              onClick={() => {
                                onUpdateTodoColor(item.id, c.hex);
                                setEditingColorId(null);
                              }}
                              className={`h-6 rounded-md flex items-center justify-center border ${
                                active
                                  ? "ring-2 ring-[#0E2B22] border-white"
                                  : "border-black/15"
                              }`}
                              style={{ backgroundColor: c.hex }}
                            >
                              {active && (
                                <Check
                                  className={`w-3 h-3 stroke-[2.75] ${
                                    c.darkIcon
                                      ? "text-[#0E2B22]"
                                      : "text-white"
                                  }`}
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
};
