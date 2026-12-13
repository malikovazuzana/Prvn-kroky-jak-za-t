import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  Loader2,
  Mic,
  MicOff,
  Plus,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  DEFAULT_TODO_COLOR,
  type InterviewApiResponse,
  type InterviewFocusItem,
  type InterviewMessage,
  type InterviewSummary,
  type SavedResourceItem,
  type TodoItem,
  getTodayDateString,
} from "../types";

interface VoiceInterviewTabProps {
  todos: TodoItem[];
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
  onGoToTodo: () => void;
  onGoToNotes: () => void;
}

const STRUCTURE_EXAMPLES = [
  {
    label: "Seminární práce",
    text: "Seminární práce:\n1. Úvod a cíl práce\n2. Teoretická část + hledání 6 zdrojů\n3. Praktická analýza dat v tabulce\n4. Shrnutí\n5. Závěr a formátování citací",
  },
  {
    label: "Prezentace do práce",
    text: "Prezentace do práce:\n1. Úvod – téma a proč ho řešíme\n2. Cíl / Zadání – co chceme vyřešit\n3. Analýza – fakta, data\n4. Návrh řešení – jak to udělat\n5. Realizace a zdroje – časový plán, rizika\n6. Shrnutí – co z toho plyne",
  },
  {
    label: "Prezentace do školy",
    text: "Prezentace do školy:\n1. Úvod – představení tématu\n2. Cíl – na co se zaměříme\n3. Teorie / Základní pojmy – co je potřeba znát\n4. Hlavní část – rozvedení tématu\n5. Shrnutí – nejdůležitější myšlenky\n6. Závěr, zdroje a dotazy – vlastní pohled, použitá literatura, prostor pro otázky",
  },
];

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error("Nepodařilo se přečíst nahrávku."));
    reader.readAsDataURL(blob);
  });
}

function formatRecordingSeconds(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export const VoiceInterviewTab: React.FC<VoiceInterviewTabProps> = ({
  todos,
  onAddTodo,
  onSaveNote,
  onGoToTodo,
  onGoToNotes,
}) => {
  const [taskStructure, setTaskStructure] = useState("");
  const [messages, setMessages] = useState<InterviewMessage[]>([]);
  const [replyInput, setReplyInput] = useState("");
  const [summary, setSummary] = useState<InterviewSummary | null>(null);
  const [targetDate, setTargetDate] = useState<string>(getTodayDateString);

  const [interviewStarted, setInterviewStarted] = useState(false);
  const [loadingAI, setLoadingAI] = useState(false);
  const [transcribingTarget, setTranscribingTarget] = useState<
    "structure" | "reply" | null
  >(null);
  const [recordingTarget, setRecordingTarget] = useState<
    "structure" | "reply" | null
  >(null);
  const [recordingSeconds, setRecordingSeconds] = useState(0);

  const [readAloud, setReadAloud] = useState(true);
  const [lastInputWasVoice, setLastInputWasVoice] = useState(false);
  const [speakingIndex, setSpeakingIndex] = useState<number | null>(null);
  const [loadingTtsIndex, setLoadingTtsIndex] = useState<number | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [micNotice, setMicNotice] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const ttsRequestIdRef = useRef(0);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const stopAudioPlayback = () => {
    ttsRequestIdRef.current += 1;
    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current.src = "";
      activeAudioRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingIndex(null);
    setLoadingTtsIndex(null);
  };

  const stopMediaRecording = (forceStopTracks = false) => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    } else if (forceStopTracks && mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    setRecordingTarget(null);
    setRecordingSeconds(0);
  };

  useEffect(() => {
    if (recordingTarget !== null && recordingSeconds >= 90) {
      stopMediaRecording();
    }
  }, [recordingTarget, recordingSeconds]);

  useEffect(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.getVoices();
    }
    return () => {
      stopMediaRecording(true);
      stopAudioPlayback();
    };
  }, []);

  useEffect(() => {
    if (messages.length > 0) {
      chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [messages.length]);

  const speakWithBrowserFallback = (text: string, msgIndex: number) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setSpeakingIndex(null);
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = "cs-CZ";
      utterance.rate = 1.15;
      const voices = window.speechSynthesis.getVoices();
      const czVoice = voices.find((v) =>
        v.lang.toLowerCase().startsWith("cs")
      );
      if (czVoice) {
        utterance.voice = czVoice;
      }
      utterance.onend = () => setSpeakingIndex(null);
      utterance.onerror = () => setSpeakingIndex(null);
      setSpeakingIndex(msgIndex);
      window.speechSynthesis.speak(utterance);
    } catch {
      setSpeakingIndex(null);
    }
  };

  const playAssistantSpeech = async (text: string, msgIndex: number) => {
    stopAudioPlayback();
    const requestId = ++ttsRequestIdRef.current;
    setLoadingTtsIndex(msgIndex);

    try {
      const response = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });

      if (ttsRequestIdRef.current !== requestId) return;

      if (!response.ok) {
        throw new Error("TTS fallback");
      }

      const data = (await response.json()) as {
        audioBase64?: string;
        mimeType?: string;
      };

      if (ttsRequestIdRef.current !== requestId) return;

      if (!data.audioBase64) {
        throw new Error("Empty TTS");
      }

      const audio = new Audio(
        `data:${data.mimeType || "audio/wav"};base64,${data.audioBase64}`
      );
      audio.defaultPlaybackRate = 1.15;
      audio.playbackRate = 1.15;
      audio.onloadedmetadata = () => {
        audio.playbackRate = 1.15;
      };
      activeAudioRef.current = audio;
      setLoadingTtsIndex(null);
      setSpeakingIndex(msgIndex);

      audio.onended = () => {
        if (activeAudioRef.current === audio) {
          activeAudioRef.current = null;
        }
        if (ttsRequestIdRef.current === requestId) {
          setSpeakingIndex(null);
        }
      };
      audio.onerror = () => {
        if (activeAudioRef.current === audio) {
          activeAudioRef.current = null;
        }
        if (ttsRequestIdRef.current === requestId) {
          speakWithBrowserFallback(text, msgIndex);
        }
      };

      await audio.play();
    } catch {
      if (ttsRequestIdRef.current !== requestId) return;
      setLoadingTtsIndex(null);
      speakWithBrowserFallback(text, msgIndex);
    }
  };

  const saveInterviewSummaryNote = (
    structureText: string,
    conversation: InterviewMessage[],
    summaryData: InterviewSummary
  ) => {
    const firstUserMsg = conversation
      .find((m) => m.role === "user")
      ?.text.trim();
    const firstLine =
      structureText.split("\n")[0]?.trim() ||
      firstUserMsg ||
      "Rozhovor";
    const items: SavedResourceItem[] = [
      ...summaryData.focusNow.map((step) => ({
        title: step.title,
        detail: step.detail,
        extra: step.estimatedMinutes,
      })),
      ...summaryData.ignoreFirst15Min.map((ignored) => ({
        title: `Na 15 min vynechat: ${ignored}`,
        detail: "Doporučeno teď neřešit, abyste se snadněji rozjel/a.",
        extra: "Raději na jiný den",
      })),
    ];

    if (items.length > 0) {
      onSaveNote({
        kind: "steps",
        title: firstLine.slice(0, 140),
        summary: `Nejtěžší / nejasné: ${summaryData.unclearOrHardest}`,
        context: "Rozhovor",
        items: items.slice(0, 15),
      });
    }
  };

  const callInterviewApi = async (
    nextMessages: InterviewMessage[],
    forceSummary = false,
    speakReply = false
  ) => {
    const trimmedStructure = taskStructure.trim();

    setLoadingAI(true);
    setError(null);

    try {
      const response = await fetch("/api/interview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskStructure: trimmedStructure,
          messages: nextMessages,
          forceSummary,
        }),
      });

      const rawText = await response.text();
      let data: Partial<InterviewApiResponse> & { error?: string } = {};
      try {
        data = JSON.parse(rawText || "{}");
      } catch {
        throw new Error("Server vrátil nečekanou odpověď. Zkuste to prosím znovu.");
      }

      if (!response.ok) {
        throw new Error(
          data?.error || "Nepodařilo se získat odpověď od AI. Zkuste to znovu."
        );
      }

      const replyText =
        typeof data.reply === "string" && data.reply.trim()
          ? data.reply.trim()
          : "Můžeme jít dál — co je pro vás teď nejdůležitější?";

      const updatedMessages: InterviewMessage[] = [
        ...nextMessages,
        { role: "assistant", text: replyText },
      ];
      setMessages(updatedMessages);
      setInterviewStarted(true);

      if (data.summary) {
        const normalizedSummary: InterviewSummary = {
          unclearOrHardest:
            data.summary.unclearOrHardest ||
            "Potřeba najít první nejmenší záchytný bod.",
          ignoreFirst15Min: Array.isArray(data.summary.ignoreFirst15Min)
            ? data.summary.ignoreFirst15Min
            : [],
          focusNow: Array.isArray(data.summary.focusNow)
            ? data.summary.focusNow
            : [],
        };
        setSummary(normalizedSummary);
        saveInterviewSummaryNote(
          trimmedStructure,
          updatedMessages,
          normalizedSummary
        );
      }

      if (speakReply && readAloud) {
        void playAssistantSpeech(replyText, updatedMessages.length - 1);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Došlo k chybě při spojení se serverem."
      );
    } finally {
      setLoadingAI(false);
    }
  };

  const handleStartInterview = () => {
    stopAudioPlayback();
    setLastInputWasVoice(false);
    setSummary(null);
    setMessages([]);
    void callInterviewApi([], false, false);
  };

  const handleSendStructure = () => {
    const trimmed = taskStructure.trim();
    if (!interviewStarted) {
      handleStartInterview();
      return;
    }
    if (!trimmed || loadingAI || transcribingTarget !== null) return;
    stopAudioPlayback();
    setLastInputWasVoice(false);
    const nextMessages: InterviewMessage[] = [
      ...messages,
      { role: "user", text: `Tady je zadání / struktura úkolu:\n${trimmed}` },
    ];
    setMessages(nextMessages);
    void callInterviewApi(nextMessages, false, false);
  };

  const handleSendTextReply = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = replyInput.trim();
    if (!trimmed || loadingAI || transcribingTarget !== null) return;
    stopAudioPlayback();
    setLastInputWasVoice(false);
    setInterviewStarted(true);
    const nextMessages: InterviewMessage[] = [
      ...messages,
      { role: "user", text: trimmed },
    ];
    setMessages(nextMessages);
    setReplyInput("");
    void callInterviewApi(nextMessages, false, false);
  };

  const handleRequestSummaryNow = () => {
    if (loadingAI || transcribingTarget !== null) return;
    stopAudioPlayback();
    void callInterviewApi(messages, true, lastInputWasVoice);
  };

  const handleResetInterview = () => {
    stopMediaRecording();
    stopAudioPlayback();
    setMessages([]);
    setSummary(null);
    setInterviewStarted(false);
    setLastInputWasVoice(false);
    setReplyInput("");
    setError(null);
    setMicNotice(null);
  };

  const handleToggleRecording = async (target: "structure" | "reply") => {
    setError(null);
    setMicNotice(null);

    if (recordingTarget === target) {
      stopMediaRecording();
      return;
    }

    if (recordingTarget !== null) {
      stopMediaRecording();
    }

    stopAudioPlayback();

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setMicNotice(
        "Tento prohlížeč nepodporuje nahrávání z mikrofonu. Můžete normálně psát do pole níže."
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];

      const preferredMime = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : MediaRecorder.isTypeSupported("audio/mp4")
        ? "audio/mp4"
        : "";

      let recorder: MediaRecorder;
      try {
        recorder = preferredMime
          ? new MediaRecorder(stream, {
              mimeType: preferredMime,
              audioBitsPerSecond: 32000,
            })
          : new MediaRecorder(stream, { audioBitsPerSecond: 32000 });
      } catch {
        recorder = preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime })
          : new MediaRecorder(stream);
      }

      mediaRecorderRef.current = recorder;
      setRecordingTarget(target);
      setRecordingSeconds(0);

      timerRef.current = window.setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const chunks = audioChunksRef.current;
        audioChunksRef.current = [];
        stream.getTracks().forEach((t) => t.stop());
        if (mediaStreamRef.current === stream) {
          mediaStreamRef.current = null;
        }

        if (chunks.length === 0) return;

        const mimeType = recorder.mimeType || "audio/webm";
        const blob = new Blob(chunks, { type: mimeType });
        if (blob.size < 400) {
          setMicNotice(
            "Nahrávka byla příliš krátká. Zkuste mluvit déle nebo napište text ručně."
          );
          return;
        }

        void transcribeAndApply(blob, mimeType, target);
      };

      recorder.start(250);
    } catch {
      setMicNotice(
        "Nepodařilo se získat přístup k mikrofonu (může být zablokovaný). Klidně pokračujte psaním do textového pole."
      );
      stopMediaRecording(true);
    }
  };

  const transcribeAndApply = async (
    blob: Blob,
    mimeType: string,
    target: "structure" | "reply"
  ) => {
    setTranscribingTarget(target);
    setError(null);

    try {
      const audioBase64 = await blobToBase64(blob);
      const response = await fetch("/api/transcribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ audioBase64, mimeType }),
      });

      const rawText = await response.text();
      let data: { text?: string; error?: string } = {};
      try {
        data = JSON.parse(rawText || "{}");
      } catch {
        throw new Error("Přepis hlasu se nezdařil.");
      }

      if (!response.ok) {
        throw new Error(data.error || "Přepis hlasu se nezdařil.");
      }

      const transcript = (data.text || "").trim();
      if (!transcript) {
        setMicNotice(
          "V nahrávce nebyla rozpoznána řeč. Zkuste to znovu nebo napište odpověď ručně."
        );
        return;
      }

      if (target === "structure") {
        setTaskStructure((prev) =>
          prev.trim() ? `${prev.trim()}\n${transcript}` : transcript
        );
      } else {
        setInterviewStarted(true);
        setLastInputWasVoice(true);
        const nextMessages: InterviewMessage[] = [
          ...messages,
          { role: "user", text: transcript },
        ];
        setMessages(nextMessages);
        void callInterviewApi(nextMessages, false, true);
      }
    } catch (err) {
      setMicNotice(
        err instanceof Error
          ? `${err.message} Můžete odpovědět i normálním psaním.`
          : "Přepis mikrofonu selhal. Použijte prosím textové pole."
      );
    } finally {
      setTranscribingTarget(null);
    }
  };

  const isStepInTodo = (stepTitle: string) => {
    const normalized = stepTitle.trim().toLowerCase();
    return todos.some((item) => item.text.trim().toLowerCase() === normalized);
  };

  const handleAddFocusStep = (step: InterviewFocusItem) => {
    if (isStepInTodo(step.title)) return;
    const firstUserMsg = messages.find((m) => m.role === "user")?.text.trim();
    const shortSource =
      taskStructure.split("\n")[0]?.trim().slice(0, 120) ||
      firstUserMsg?.slice(0, 120) ||
      "Rozhovor";
    onAddTodo(
      step.title,
      shortSource,
      step.estimatedMinutes,
      targetDate,
      undefined,
      DEFAULT_TODO_COLOR
    );
  };

  const handleAddAllFocusSteps = () => {
    if (!summary) return;
    for (const step of summary.focusNow) {
      handleAddFocusStep(step);
    }
  };

  const allFocusAdded =
    summary !== null &&
    summary.focusNow.length > 0 &&
    summary.focusNow.every((s) => isStepInTodo(s.title));

  const userTurns = messages.filter((m) => m.role === "user").length;

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <section
          aria-labelledby="interview-setup-heading"
          className="lg:col-span-5 bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-6 sm:p-7 space-y-5"
        >
          <div>
            <h2
              id="interview-setup-heading"
              className="text-xl font-semibold tracking-tight text-[#0E2B22]"
            >
              1. Zadání úkolu (volitelné)
            </h2>
            <p className="mt-1.5 text-sm text-[#355A4E] leading-relaxed">
              Můžete předem napsat nebo mikrofonem nadiktovat úkol či jeho
              osnovu — anebo nechte pole prázdné a vše AI řekněte rovnou v
              rozhovoru.
            </p>
          </div>

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="interview-task-structure"
                className="text-sm font-medium text-[#12382D]"
              >
                Úkol nebo celá jeho struktura / části
              </label>

              <button
                type="button"
                onClick={() => void handleToggleRecording("structure")}
                disabled={transcribingTarget === "structure" || loadingAI}
                className={`inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap ${
                  recordingTarget === "structure"
                    ? "bg-[#196B4F] border-[#13543E] text-white"
                    : "bg-[#D5ECE2] border-[#B2D7C8] text-[#123B2E] hover:bg-[#C3E4D6]"
                } disabled:opacity-60`}
              >
                {transcribingTarget === "structure" ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Přepisuji hlas…</span>
                  </>
                ) : recordingTarget === "structure" ? (
                  <>
                    <Square className="w-3 h-3 fill-current" />
                    <span className="tabular-nums">
                      Zastavit ({formatRecordingSeconds(recordingSeconds)})
                    </span>
                  </>
                ) : (
                  <>
                    <Mic className="w-3.5 h-3.5" />
                    <span>Nadiktovat mikrofonem</span>
                  </>
                )}
              </button>
            </div>

            <textarea
              id="interview-task-structure"
              rows={6}
              value={taskStructure}
              onChange={(e) => {
                setTaskStructure(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Napište nebo nadiktujte úkol i jeho jednotlivé části (např. kapitoly práce, body prezentace, nebo co všechno vás čeká)…"
              className="w-full rounded-lg border border-[#B5D7C9] bg-[#F5FBF8] px-3.5 py-2.5 text-sm text-[#0E2B22] placeholder:text-[#6E9285] focus:border-[#62B596] focus:outline-none focus:ring-2 focus:ring-[#62B596]/25 transition-colors resize-y leading-relaxed"
            />

            <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#3C6457]">
              <span className="mr-1">Ukázky struktury:</span>
              {STRUCTURE_EXAMPLES.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  onClick={() => {
                    setTaskStructure(ex.text);
                    if (error) setError(null);
                  }}
                  className="px-2.5 py-1 rounded-md bg-[#D5ECE2] hover:bg-[#C3E4D6] text-[#113D30] transition-colors text-left"
                >
                  {ex.label}
                </button>
              ))}
            </div>
          </div>

          <div className="pt-2 border-t border-[#CBE3D8] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={readAloud}
                onClick={() => {
                  const next = !readAloud;
                  setReadAloud(next);
                  if (!next) {
                    stopAudioPlayback();
                  }
                }}
                className={`inline-flex items-center gap-2 min-h-[38px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                  readAloud
                    ? "bg-[#A4DEC7] border-[#6EBCA0] text-[#0A2B21] font-semibold"
                    : "bg-[#D5ECE2] border-[#B4DACB] text-[#123B2E] hover:bg-[#C3E4D6]"
                }`}
              >
                {readAloud ? (
                  <Volume2 className="w-4 h-4" />
                ) : (
                  <VolumeX className="w-4 h-4" />
                )}
                <span>
                  {readAloud
                    ? "Předčítat při mluvení: zapnuto"
                    : "Předčítat při mluvení: vypnuto"}
                </span>
              </button>

              {speakingIndex !== null && (
                <button
                  type="button"
                  onClick={stopAudioPlayback}
                  className="inline-flex items-center gap-1 min-h-[34px] px-2.5 py-1 rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-xs font-medium text-[#123B2E] hover:bg-[#C3E4D6]"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Ztišit hlas</span>
                </button>
              )}
            </div>

            <p className="text-[11px] text-[#436B5E] leading-relaxed">
              Když píšete textem, AI odpovědi nahlas nepředčítá. Když mluvíte
              přes mikrofon, odpověď po přepsání automaticky přečte.
            </p>
          </div>

          {micNotice && (
            <div
              role="status"
              className="rounded-lg border border-[#B2D7C8] bg-[#DCEEE6] px-3.5 py-2.5 text-xs text-[#184437] leading-relaxed"
            >
              {micNotice}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            {!interviewStarted ? (
              <button
                type="button"
                onClick={handleSendStructure}
                disabled={loadingAI}
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-[#0A2B21] text-sm font-semibold hover:bg-[#8ED3B8] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
              >
                {loadingAI ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : taskStructure.trim() ? (
                  <Send className="w-4 h-4" />
                ) : (
                  <Sparkles className="w-4 h-4" />
                )}
                <span>
                  {taskStructure.trim()
                    ? "Odeslat úkol a začít rozhovor"
                    : "Zahájit rozhovor s AI"}
                </span>
              </button>
            ) : (
              <>
                {taskStructure.trim() && (
                  <button
                    type="button"
                    onClick={handleSendStructure}
                    disabled={loadingAI || transcribingTarget !== null}
                    className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-[#0A2B21] text-sm font-semibold hover:bg-[#8ED3B8] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
                  >
                    <Send className="w-4 h-4" />
                    <span>Odeslat úkol do rozhovoru</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleStartInterview}
                  disabled={loadingAI}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2.5 rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[#123B2E] text-xs font-medium hover:bg-[#C3E4D6] transition-colors whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Začít znovu</span>
                </button>

                <button
                  type="button"
                  onClick={handleResetInterview}
                  disabled={loadingAI}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2.5 rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-[#123B2E] text-xs font-medium hover:bg-[#C3E4D6] transition-colors whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Vymazat rozhovor</span>
                </button>
              </>
            )}
          </div>
        </section>

        <section
          aria-labelledby="interview-chat-heading"
          className="lg:col-span-7 bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-6 sm:p-7 flex flex-col justify-between"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#CBE3D8]">
            <div>
              <h2
                id="interview-chat-heading"
                className="text-xl font-semibold tracking-tight text-[#0E2B22]"
              >
                2. Rozhovor s AI
              </h2>
              <p className="mt-0.5 text-xs text-[#355A4E]">
                AI se krátce doptá, co vás nejvíc brzdí. Můžete psát normálně do
                textového pole níže nebo odpovídat hlasem (stačí 2–3 krátké
                odpovědi).
              </p>
            </div>

            {interviewStarted && userTurns >= 1 && !summary && (
              <button
                type="button"
                onClick={handleRequestSummaryNow}
                disabled={loadingAI || transcribingTarget !== null}
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-xs font-semibold text-[#123B2E] hover:bg-[#C3E4D6] disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                Vyhodnotit rozhovor teď
              </button>
            )}
          </div>

          <div className="flex-1 flex flex-col justify-between gap-5 pt-4">
            {!interviewStarted && messages.length === 0 ? (
              <div className="py-6 text-center max-w-md mx-auto space-y-3.5">
                <div className="space-y-1.5">
                  <p className="text-sm font-medium text-[#0E2B22]">
                    Rozhovor můžete spustit kliknutím nebo rovnou napsat zprávu
                  </p>
                  <p className="text-xs text-[#355A4E] leading-relaxed">
                    Pokud nechcete mluvit, stačí napsat níže do textového pole.
                    Nebo klikněte sem a AI se vás na úvod zeptá sama.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleStartInterview}
                  disabled={loadingAI}
                  className="inline-flex items-center justify-center gap-2 min-h-[42px] px-5 py-2 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-[#0A2B21] text-sm font-semibold hover:bg-[#8ED3B8] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
                >
                  {loadingAI ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  <span>Zahájit rozhovor s AI</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3 max-h-[360px] overflow-y-auto pr-1">
                {messages.map((msg, idx) => {
                  const isUser = msg.role === "user";
                  const isThisSpeaking = speakingIndex === idx;
                  const isThisLoadingTts = loadingTtsIndex === idx;

                  return (
                    <div
                      key={`${msg.role}-${idx}`}
                      className={`flex flex-col ${
                        isUser ? "items-end" : "items-start"
                      }`}
                    >
                      <div
                        className={`max-w-[90%] rounded-xl px-4 py-3 text-sm leading-relaxed border ${
                          isUser
                            ? "bg-[#C7EAE0] border-[#8ECBB6] text-[#0A2B21]"
                            : "bg-[#F5FBF8] border-[#C7E2D6] text-[#0E2B22]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3 mb-1">
                          <span className="text-[11px] font-semibold text-[#2A6350]">
                            {isUser ? "Vy" : "AI průvodce"}
                          </span>

                          {!isUser && (
                            <button
                              type="button"
                              onClick={() => {
                                if (isThisSpeaking) {
                                  stopAudioPlayback();
                                } else {
                                  void playAssistantSpeech(msg.text, idx);
                                }
                              }}
                              disabled={isThisLoadingTts}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D634C] hover:text-[#0A2B21] transition-colors"
                            >
                              {isThisLoadingTts ? (
                                <>
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                  <span>Načítám…</span>
                                </>
                              ) : isThisSpeaking ? (
                                <>
                                  <Square className="w-3 h-3 fill-current" />
                                  <span>Zastavit</span>
                                </>
                              ) : (
                                <>
                                  <Volume2 className="w-3.5 h-3.5" />
                                  <span>Přečíst</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                        <p className="whitespace-pre-line">{msg.text}</p>
                      </div>
                    </div>
                  );
                })}

                {loadingAI && (
                  <div className="flex items-start">
                    <div className="rounded-xl px-4 py-3 bg-[#F5FBF8] border border-[#C7E2D6] text-xs text-[#355A4E] inline-flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D634C]" />
                      <span>AI připravuje odpověď…</span>
                    </div>
                  </div>
                )}

                <div ref={chatEndRef} />
              </div>
            )}

            <div className="pt-4 border-t border-[#CBE3D8] space-y-3">
              <form
                onSubmit={handleSendTextReply}
                className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5"
              >
                <div className="flex-1 space-y-1">
                  <label
                    htmlFor="interview-reply-input"
                    className="block text-xs font-medium text-[#12382D]"
                  >
                    Napsat zprávu do rozhovoru
                  </label>
                  <textarea
                    id="interview-reply-input"
                    rows={2}
                    value={replyInput}
                    onChange={(e) => setReplyInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        handleSendTextReply();
                      }
                    }}
                    disabled={loadingAI || recordingTarget === "reply"}
                    placeholder="Napište sem, co potřebujete vyřešit nebo odpovězte na otázku AI…"
                    className="w-full rounded-lg border border-[#B5D7C9] bg-[#F5FBF8] px-3.5 py-2 text-sm text-[#0E2B22] placeholder:text-[#6E9285] focus:border-[#62B596] focus:outline-none focus:ring-2 focus:ring-[#62B596]/25 resize-y leading-relaxed"
                  />
                </div>
                <button
                  type="submit"
                  disabled={
                    !replyInput.trim() ||
                    loadingAI ||
                    transcribingTarget !== null
                  }
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 py-2 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-sm font-semibold text-[#0A2B21] hover:bg-[#8ED3B8] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Odeslat text</span>
                </button>
              </form>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleToggleRecording("reply")}
                  disabled={loadingAI || transcribingTarget === "reply"}
                  className={`inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 py-2 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap ${
                    recordingTarget === "reply"
                      ? "bg-[#196B4F] border-[#13543E] text-white"
                      : "bg-[#D5ECE2] border-[#B2D7C8] text-[#123B2E] hover:bg-[#C3E4D6]"
                  } disabled:opacity-55`}
                >
                  {transcribingTarget === "reply" ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Přepisuji a odesílám…</span>
                    </>
                  ) : recordingTarget === "reply" ? (
                    <>
                      <MicOff className="w-3.5 h-3.5" />
                      <span className="tabular-nums">
                        Dokončit hlasovou odpověď (
                        {formatRecordingSeconds(recordingSeconds)})
                      </span>
                    </>
                  ) : (
                    <>
                      <Mic className="w-3.5 h-3.5" />
                      <span>Odpovědět hlasem přes mikrofon</span>
                    </>
                  )}
                </button>

                <span className="text-xs text-[#436B5E]">
                  Odeslání textu klávesou Enter · po mluvené odpovědi AI přečte
                  reakci nahlas
                </span>
              </div>
            </div>
          </div>
        </section>
      </div>

      {summary && (
        <section
          aria-labelledby="interview-summary-heading"
          className="bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-6 sm:p-8 space-y-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#CBE3D8]">
            <div>
              <h2
                id="interview-summary-heading"
                className="text-xl font-semibold tracking-tight text-[#0E2B22]"
              >
                Výsledek rozhovoru a plán na prvních 15 minut
              </h2>
              <p className="mt-1 text-xs text-[#355A4E]">
                Shrnutí podle toho, co jste řekl/a, s konkrétním doporučením co
                teď vynechat a do čeho se pustit.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs text-[#264D40]">
                <span>Do kalendáře na den:</span>
                <input
                  type="date"
                  value={targetDate}
                  onChange={(e) =>
                    setTargetDate(e.target.value || getTodayDateString())
                  }
                  className="min-h-[36px] rounded-lg border border-[#B2D7C8] bg-[#F5FBF8] px-2.5 py-1 text-xs text-[#0E2B22] focus:border-[#62B596] focus:outline-none"
                />
              </label>

              <button
                type="button"
                onClick={handleAddAllFocusSteps}
                disabled={allFocusAdded}
                className={`inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap ${
                  allFocusAdded
                    ? "bg-[#CFECE0] border-[#9CD0BC] text-[#114434] cursor-default"
                    : "bg-[#A4DEC7] border-[#72C0A2] text-[#0A2B21] hover:bg-[#8ED3B8]"
                }`}
              >
                {allFocusAdded ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Vše v To-do listu</span>
                  </>
                ) : (
                  <>
                    <Plus className="w-3.5 h-3.5" />
                    <span>Poslat vše do To-do</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl bg-[#DCEEE6] border border-[#BDDCCF] p-5 space-y-2">
              <h3 className="text-sm font-semibold text-[#0E2B22]">
                1. Co je teď nejnejasnější / nejtěžší (podle vás)
              </h3>
              <p className="text-sm text-[#1D483B] leading-relaxed">
                {summary.unclearOrHardest}
              </p>
            </div>

            <div className="rounded-xl bg-[#DCEEE6] border border-[#BDDCCF] p-5 space-y-2.5">
              <h3 className="text-sm font-semibold text-[#0E2B22]">
                2. Co na prvních 15 minut ignorovat (AI doporučuje teď vynechat)
              </h3>
              <ul className="space-y-1.5 text-sm text-[#1D483B] leading-relaxed list-disc pl-5">
                {summary.ignoreFirst15Min.map((item, idx) => (
                  <li key={`${item}-${idx}`}>{item}</li>
                ))}
              </ul>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-base font-semibold text-[#0E2B22]">
              3. Na co se teď zaměřit (pošlete vybraný krok do To-do listu)
            </h3>

            <ol className="divide-y divide-[#CBE3D8] rounded-xl bg-[#F5FBF8] border border-[#C7E2D6] px-5">
              {summary.focusNow.map((step, index) => {
                const added = isStepInTodo(step.title);
                const numberLabel = String(index + 1).padStart(2, "0");
                return (
                  <li
                    key={`${step.title}-${index}`}
                    className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <div className="flex items-baseline gap-2.5">
                        <span className="text-xs font-semibold text-[#1A634C] tabular-nums shrink-0">
                          {numberLabel}.
                        </span>
                        <h4 className="text-sm font-semibold text-[#0E2B22]">
                          {step.title}
                        </h4>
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
                        onClick={() => handleAddFocusStep(step)}
                        disabled={added}
                        className={`inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap ${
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
                            <span>Přidat do To-do listu</span>
                          </>
                        )}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>

          <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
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
        </section>
      )}
    </div>
  );
};
