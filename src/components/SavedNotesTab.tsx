import React from "react";
import { ArrowRight, Check, Plus, Trash2 } from "lucide-react";
import { type SavedResource, type TodoItem, getTodayDateString } from "../types";

interface SavedNotesTabProps {
  notes: SavedResource[];
  todos: TodoItem[];
  isSignedIn: boolean;
  onAddTodo: (
    text: string,
    sourceTask?: string,
    meta?: string,
    dueDate?: string
  ) => void;
  onDeleteNote: (id: string) => void;
  onContinueWithTask: (taskTitle?: string) => void;
  onOpenAuth: () => void;
}

function formatCzechDate(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat("cs-CZ", {
      day: "numeric",
      month: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(timestamp));
  } catch {
    return "";
  }
}

export const SavedNotesTab: React.FC<SavedNotesTabProps> = ({
  notes,
  todos,
  isSignedIn,
  onAddTodo,
  onDeleteNote,
  onContinueWithTask,
  onOpenAuth,
}) => {
  const isTaskInTodo = (text: string) => {
    const normalized = text.trim().toLowerCase();
    return todos.some((t) => t.text.trim().toLowerCase() === normalized);
  };

  return (
    <section
      aria-labelledby="notes-heading"
      className="max-w-4xl mx-auto space-y-6"
    >
      <div className="bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-[#CBE3D8]">
          <div>
            <h2
              id="notes-heading"
              className="text-xl font-semibold tracking-tight text-[#0E2B22]"
            >
              Uložené podklady
            </h2>
            <p className="mt-1 text-xs text-[#355A4E] tabular-nums">
              {notes.length === 0
                ? "Zatím bez uložených podkladů"
                : `${notes.length} ${
                    notes.length === 1
                      ? "uložený podklad"
                      : notes.length < 5
                      ? "uložené podklady"
                      : "uložených podkladů"
                  }`}
              {" · "}
              {isSignedIn
                ? "Synchronizováno k vašemu účtu"
                : "Uloženo pouze v tomto prohlížeči"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!isSignedIn && (
              <button
                type="button"
                onClick={onOpenAuth}
                className="min-h-[40px] px-3.5 py-2 text-xs font-medium rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[#123B2E] hover:bg-[#C3E4D6] transition-colors whitespace-nowrap"
              >
                Přihlásit se a trvale uložit
              </button>
            )}
            <button
              type="button"
              onClick={() => onContinueWithTask()}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-[#0A2B21] hover:bg-[#8ED3B8] transition-colors whitespace-nowrap"
            >
              <span>Pokračovat se zadáním dalšího úkolu</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {notes.length === 0 ? (
          <div className="py-12 text-center max-w-md mx-auto">
            <p className="text-sm font-medium text-[#0E2B22]">
              Zatím tu nemáte žádné podklady
            </p>
            <p className="mt-2 text-sm text-[#355A4E] leading-relaxed">
              Jakmile si necháte navrhnout první mikro-kroky nebo vyhodnotit
              denní plán, výsledek se sem automaticky uloží, abyste se k němu
              mohli kdykoli vrátit.
            </p>
            <button
              type="button"
              onClick={() => onContinueWithTask()}
              className="mt-5 inline-flex items-center gap-1.5 min-h-[42px] px-4 py-2 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-[#0A2B21] text-xs font-semibold hover:bg-[#8ED3B8] transition-colors whitespace-nowrap"
            >
              <span>Začít prvním úkolem</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <div className="divide-y divide-[#CBE3D8]">
            {notes.map((note) => (
              <article key={note.id} className="py-6 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#355A4E]">
                      <span className="font-semibold text-[#165C46]">
                        {note.context === "Rozhovor" ||
                        note.context.startsWith("Mluvený rozhovor")
                          ? "Rozhovor"
                          : note.kind === "steps"
                          ? "Rozpad úkolu na 3 kroky"
                          : "Kontrola denního plánu"}
                      </span>
                      {note.context &&
                        note.context !== "Rozhovor" &&
                        !note.context.startsWith("Mluvený rozhovor") && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{note.context}</span>
                          </>
                        )}
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {formatCzechDate(note.createdAt)}
                      </span>
                    </div>
                    <h3 className="text-base font-semibold text-[#0E2B22]">
                      {note.title}
                    </h3>
                    {note.summary && (
                      <p className="text-sm text-[#2D5246] leading-relaxed">
                        {note.summary}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {note.kind === "steps" && (
                      <button
                        type="button"
                        onClick={() =>
                          onContinueWithTask(
                            note.title.replace(/\s*\(část \d+\)$/, "")
                          )
                        }
                        className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[#123B2E] text-xs font-medium hover:bg-[#C3E4D6] transition-colors whitespace-nowrap"
                      >
                        Navázat dalšími kroky
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDeleteNote(note.id)}
                      aria-label={`Smazat podklad "${note.title}"`}
                      className="flex items-center justify-center min-w-[36px] min-h-[36px] rounded-lg bg-[#D5ECE2] text-[#355A4E] hover:text-red-700 hover:bg-red-50 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <ul className="divide-y divide-[#D6EAE1] border-t border-[#D6EAE1]">
                  {note.items.map((item, idx) => {
                    const added = isTaskInTodo(item.title);
                    return (
                      <li
                        key={`${item.title}-${idx}`}
                        className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="space-y-0.5">
                          <p className="text-sm font-medium text-[#0E2B22]">
                            {note.kind === "steps" ? `${idx + 1}. ` : ""}
                            {item.title}
                          </p>
                          {item.detail && (
                            <p className="text-xs text-[#355A4E] leading-relaxed">
                              {item.detail}
                            </p>
                          )}
                          {item.extra && (
                            <p className="text-xs text-[#477063]">
                              {item.extra}
                            </p>
                          )}
                        </div>

                        {item.extra !== "Raději na jiný den" && (
                          <button
                            type="button"
                            onClick={() => {
                              if (!added) {
                                onAddTodo(
                                  item.title,
                                  note.title,
                                  item.extra,
                                  getTodayDateString()
                                );
                              }
                            }}
                            disabled={added}
                            className={`inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                              added
                                ? "bg-[#CFECE0] border-[#9CD0BC] text-[#114434] cursor-default"
                                : "bg-[#A4DEC7] border-[#72C0A2] text-[#0A2B21] hover:bg-[#8ED3B8]"
                            }`}
                          >
                            {added ? (
                              <>
                                <Check className="w-3.5 h-3.5" />
                                <span>V To-do listu</span>
                              </>
                            ) : (
                              <>
                                <Plus className="w-3.5 h-3.5" />
                                <span>Přidat do To-do</span>
                              </>
                            )}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
