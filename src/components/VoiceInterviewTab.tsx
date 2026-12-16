import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Circle,
  Loader2,
  MessageSquarePlus,
  Mic,
  MicOff,
  Plus,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { postApiJson } from "../lib/api";
import {
  DEFAULT_TODO_COLOR,
  type InterviewApiResponse,
  type InterviewFocusItem,
  type InterviewMessage,
  type InterviewSession,
  type InterviewSummary,
  type SavedResourceItem,
  type TodoItem,
  getTodayDateString,
} from "../types";

interface VoiceInterviewTabProps {
  todos: TodoItem[];
  interviews: InterviewSession[];
  isSignedIn: boolean;
  onSaveInterview: (session: {
    id?: string;
    title: string;
    taskStructure: string;
    messages: InterviewMessage[];
    completed: boolean;
    targetDate: string;
    summary?: InterviewSummary;
  }) => Promise<string>;
  onDeleteInterview: (id: string) => void;
  onClearAllInterviews: () => void;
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
  onOpenAuth: () => void;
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
    text: "Prezentace do školy:\n1. Úvod – představení tématu\n2. Cíl – na co se zaměřme\n3. Teorie / Základní pojmy – co je potřeba znát\n4. Hlavní část – rozvedení tématu\n5. Shrnutí – nejdůležitější myšlenky\n6. Závěr, zdroje a dotazy – vlastní pohled, použitá literatura, prostor pro otázky",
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

export const VoiceInterviewTab: React.FC<VoiceInterviewTabProps> = ({
  todos,
  interviews,
  isSignedIn,
  onSaveInterview,
  onDeleteInterview,
  onClearAllInterviews,
  onAddTodo,
  onSaveNote,
  onGoToTodo,
  onGoToNotes,
  onOpenAuth,
}) => {
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [taskStructure, setTaskStructure] = useState("");
  const [messages, setMessages] = useState<InterviewMessage[]>([]);
  const [replyInput, setReplyInput] = useState("");
  const [summary, setSummary] = useState<InterviewSummary | null>(null);
  const [targetDate, setTargetDate] = useState<string>(getTodayDateString);
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({});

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
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const ttsRequestIdRef = useRef(0);
  const sessionIdRef = useRef(0);
  const discardRecordingRef = useRef(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const hasUserInteractedRef = useRef(false);

  const stopAudioPlayback = () => {
    ttsRequestIdRef.current += 1;
    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current.src = "";
      activeAudioRef.current = null;
    }
    activeUtteranceRef.current = null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingIndex(null);
    setLoadingTtsIndex(null);
  };

  const stopMediaRecording = (discard = false) => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    discardRecordingRef.current = discard;
    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    } else if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    setRecordingTarget(null);
    setRecordingSeconds(0);
  };

  useEffect(() => {
    if (recordingTarget !== null && recordingSeconds >= 90) {
      stopMediaRecording(false);
    }
  }, [recordingTarget, recordingSeconds]);

  useEffect(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.getVoices();
    }
    return () => {
      sessionIdRef.current += 1;
      stopMediaRecording(true);
      stopAudioPlayback();
    };
  }, []);

  useEffect(() => {
    if (messages.length > 0) {
      chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [messages.length]);

  // Automatically restore latest ongoing/saved interview on load or login so user can continue across days
  useEffect(() => {
    if (
      !hasUserInteractedRef.current &&
      activeSessionId === null &&
      !interviewStarted &&
      messages.length === 0 &&
      interviews.length > 0
    ) {
      const latest = interviews[0];
      setActiveSessionId(latest.id);
      setTaskStructure(latest.taskStructure || "");
      setMessages(latest.messages || []);
      setSummary(latest.summary ?? null);
      setTargetDate(latest.targetDate || getTodayDateString());
      setInterviewStarted(latest.messages.length > 0 || Boolean(latest.taskStructure));
    }
  }, [interviews, activeSessionId, interviewStarted, messages.length]);

  const speakWithBrowserFallback = (text: string, msgIndex: number) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setSpeakingIndex(null);
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = "cs-CZ";
      utterance.rate = 1.25;
      const voices = window.speechSynthesis.getVoices();
      const czVoice = voices.find((v) =>
        v.lang.toLowerCase().startsWith("cs")
      );
      if (czVoice) {
        utterance.voice = czVoice;
      }
      activeUtteranceRef.current = utterance;
      utterance.onend = () => {
        if (activeUtteranceRef.current === utterance) {
          activeUtteranceRef.current = null;
        }
        setSpeakingIndex(null);
      };
      utterance.onerror = () => {
        if (activeUtteranceRef.current === utterance) {
          activeUtteranceRef.current = null;
        }
        setSpeakingIndex(null);
      };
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
      const ttsUrl =
        typeof window !== "undefined"
          ? new URL("/api/tts", window.location.origin).toString()
          : "/api/tts";
      const response = await fetch(ttsUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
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
      audio.defaultPlaybackRate = 1.28;
      audio.playbackRate = 1.28;
      audio.onloadedmetadata = () => {
        audio.playbackRate = 1.28;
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

  const deriveSessionTitle = (
    structureText: string,
    conversation: InterviewMessage[]
  ): string => {
    const firstLine = structureText.split("\n")[0]?.trim();
    if (firstLine) return firstLine.slice(0, 140);
    const firstUserMsg = conversation
      .find((m) => m.role === "user")
      ?.text.trim();
    if (firstUserMsg) return firstUserMsg.slice(0, 140);
    return "Rozpracovaný rozhovor";
  };

  const persistInterviewSession = async (
    structureText: string,
    nextMessages: InterviewMessage[],
    nextSummary: InterviewSummary | null,
    completed: boolean,
    explicitSessionId?: string | null,
    expectedSessionNonce?: number,
    explicitTargetDate?: string
  ) => {
    const title = deriveSessionTitle(structureText, nextMessages);
    const savedId = await onSaveInterview({
      id: explicitSessionId ?? activeSessionId ?? undefined,
      title,
      taskStructure: structureText,
      messages: nextMessages,
      completed,
      targetDate: explicitTargetDate ?? targetDate,
      ...(nextSummary ? { summary: nextSummary } : {}),
    });
    if (
      expectedSessionNonce === undefined ||
      sessionIdRef.current === expectedSessionNonce
    ) {
      setActiveSessionId(savedId);
    }
  };

  const saveInterviewSummaryNote = (
    structureText: string,
    conversation: InterviewMessage[],
    summaryData: InterviewSummary
  ) => {
    const title = deriveSessionTitle(structureText, conversation);
    const items: SavedResourceItem[] = [
      ...summaryData.focusNow.map((step) => ({
        title: step.title,
        detail: step.detail,
        extra: step.estimatedMinutes,
      })),
      ...summaryData.ignoreFirst15Min.map((ignored) => ({
        title: `Na 15 min vynechat: ${ignored}`,
        detail: "Doporučeno teď neřešit, abyste snadněji pokročili.",
        extra: "Raději na jiný den",
      })),
    ];

    if (items.length > 0) {
      onSaveNote({
        kind: "steps",
        title,
        summary: `Nejtěžší / nejasné: ${summaryData.unclearOrHardest}`,
        context: "Rozhovor",
        items: items.slice(0, 200),
      });
    }
  };

  const callInterviewApi = async (
    nextMessages: InterviewMessage[],
    forceSummary = false,
    speakReply = false,
    sessionOverrideId?: string | null
  ) => {
    hasUserInteractedRef.current = true;
    const trimmedStructure = taskStructure.trim();
    const requestSessionId = sessionIdRef.current;
    const deliveredSteps = nextMessages.flatMap((m) =>
      Array.isArray(m.steps) ? m.steps.map((s) => s.title) : []
    );

    setLoadingAI(true);
    setError(null);

    try {
      const data = await postApiJson<Partial<InterviewApiResponse>>(
        "/api/interview",
        {
          taskStructure: trimmedStructure,
          messages: nextMessages.map((m) => ({
            role: m.role,
            text: m.text,
          })),
          deliveredSteps,
          forceSummary,
        },
        "AI odpověď se nepodařilo načíst napoprvé. Zkuste prosím kliknout ještě jednou — Váš postup zůstává uložený."
      );

      if (sessionIdRef.current !== requestSessionId) return;

      const replyText =
        typeof data.reply === "string" && data.reply.trim()
          ? data.reply.trim()
          : "Můžeme pokračovat — co je pro Vás nyní nejdůležitější?";

      const returnedSteps = Array.isArray(data.steps)
        ? data.steps.filter(
            (s): s is InterviewFocusItem =>
              Boolean(s) &&
              typeof s.title === "string" &&
              s.title.trim().length > 0
          )
        : [];

      const assistantMsg: InterviewMessage = {
        role: "assistant",
        text: replyText,
        ...(returnedSteps.length > 0 ? { steps: returnedSteps } : {}),
      };

      const updatedMessages: InterviewMessage[] = [
        ...nextMessages,
        assistantMsg,
      ];
      setMessages(updatedMessages);
      setInterviewStarted(true);

      let nextSummary: InterviewSummary | null = summary;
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
        nextSummary = normalizedSummary;
        setSummary(normalizedSummary);
        if (forceSummary || data.readyForSummary === true) {
          saveInterviewSummaryNote(
            trimmedStructure,
            updatedMessages,
            normalizedSummary
          );
        }
      }

      void persistInterviewSession(
        trimmedStructure,
        updatedMessages,
        nextSummary,
        Boolean((forceSummary || data.readyForSummary === true) && nextSummary),
        sessionOverrideId,
        requestSessionId
      );

      if (speakReply && readAloud) {
        void playAssistantSpeech(replyText, updatedMessages.length - 1);
      }
    } catch (err) {
      if (sessionIdRef.current !== requestSessionId) return;
      setError(
        err instanceof Error
          ? err.message
          : "Došlo k chybě při spojení se serverem."
      );
    } finally {
      if (sessionIdRef.current === requestSessionId) {
        setLoadingAI(false);
      }
    }
  };

  const handleStartNewSession = () => {
    hasUserInteractedRef.current = true;
    sessionIdRef.current += 1;
    stopMediaRecording(true);
    stopAudioPlayback();
    setActiveSessionId(null);
    setTaskStructure("");
    setMessages([]);
    setSummary(null);
    setCheckedSteps({});
    setInterviewStarted(false);
    setLastInputWasVoice(false);
    setLoadingAI(false);
    setTranscribingTarget(null);
    setReplyInput("");
    setError(null);
    setMicNotice(null);
  };

  const handleSelectSavedSession = (session: InterviewSession) => {
    hasUserInteractedRef.current = true;
    sessionIdRef.current += 1;
    stopMediaRecording(true);
    stopAudioPlayback();
    setActiveSessionId(session.id);
    setTaskStructure(session.taskStructure || "");
    setMessages(session.messages || []);
    setSummary(session.summary ?? null);
    setTargetDate(session.targetDate || getTodayDateString());
    setCheckedSteps({});
    setInterviewStarted(
      session.messages.length > 0 || Boolean(session.taskStructure)
    );
    setLoadingAI(false);
    setError(null);
    setMicNotice(null);
  };

  const handleStartInterview = () => {
    hasUserInteractedRef.current = true;
    sessionIdRef.current += 1;
    stopMediaRecording(true);
    stopAudioPlayback();
    setLastInputWasVoice(false);
    setSummary(null);
    setCheckedSteps({});
    setMessages([]);
    setLoadingAI(false);
    void callInterviewApi([], false, false, activeSessionId);
  };

  const handleSendStructure = () => {
    hasUserInteractedRef.current = true;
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
    hasUserInteractedRef.current = true;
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

  const handleQuickNextSteps = () => {
    hasUserInteractedRef.current = true;
    if (loadingAI || transcribingTarget !== null) return;
    stopAudioPlayback();
    setInterviewStarted(true);
    const nextMessages: InterviewMessage[] = [
      ...messages,
      {
        role: "user",
        text: "Mám tyto kroky hotové — dejte mi prosím rovnou další 3 navazující mini-kroky k dokončení.",
      },
    ];
    setMessages(nextMessages);
    void callInterviewApi(nextMessages, false, lastInputWasVoice);
  };

  const handleRequestSummaryNow = () => {
    hasUserInteractedRef.current = true;
    if (loadingAI || transcribingTarget !== null) return;
    stopAudioPlayback();
    void callInterviewApi(messages, true, lastInputWasVoice);
  };

  const handleResetInterview = () => {
    hasUserInteractedRef.current = true;
    if (activeSessionId) {
      onDeleteInterview(activeSessionId);
    }
    handleStartNewSession();
  };

  const handleToggleRecording = async (target: "structure" | "reply") => {
    hasUserInteractedRef.current = true;
    setError(null);
    setMicNotice(null);

    if (recordingTarget === target) {
      stopMediaRecording(false);
      return;
    }

    if (recordingTarget !== null) {
      stopMediaRecording(true);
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

      const preferredMime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : MediaRecorder.isTypeSupported("audio/mp4")
        ? "audio/mp4"
        : MediaRecorder.isTypeSupported("audio/ogg")
        ? "audio/ogg"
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

      const recordingSessionId = sessionIdRef.current;
      discardRecordingRef.current = false;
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

        if (
          discardRecordingRef.current ||
          sessionIdRef.current !== recordingSessionId
        ) {
          discardRecordingRef.current = false;
          return;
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

        void transcribeAndApply(blob, mimeType, target, recordingSessionId);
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
    target: "structure" | "reply",
    requestSessionId = sessionIdRef.current
  ) => {
    setTranscribingTarget(target);
    setError(null);

    try {
      const audioBase64 = await blobToBase64(blob);
      const data = await postApiJson<{ text?: string }>(
        "/api/transcribe",
        { audioBase64, mimeType },
        "Přepis hlasu se nezdařil."
      );

      if (sessionIdRef.current !== requestSessionId) return;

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
      if (sessionIdRef.current !== requestSessionId) return;
      setMicNotice(
        err instanceof Error
          ? `${err.message} Můžete odpovědět i normálním psaním.`
          : "Přepis mikrofonu selhal. Použijte prosím textové pole."
      );
    } finally {
      if (sessionIdRef.current === requestSessionId) {
        setTranscribingTarget(null);
      }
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
  const totalDeliveredSteps = messages.reduce(
    (sum, m) => sum + (m.steps?.length || 0),
    0
  );

  let lastStepMsgIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "assistant" && (messages[i].steps?.length || 0) > 0) {
      lastStepMsgIndex = i;
      break;
    }
  }

  return (
    <div className="flex flex-col lg:flex-row gap-6 items-start">
      <aside
        aria-label="Panýlek uložených rozhovorů"
        className="w-full lg:w-64 xl:w-72 shrink-0 bg-[#E7F4EE] border border-[#C7E2D6] rounded-xl p-4 space-y-3.5 lg:sticky lg:top-6"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wide text-[#0E2B22]">
              Rozhovory ({interviews.length})
            </h2>
            <p className="text-[11px] text-[#355A4E] mt-0.5">
              {isSignedIn
                ? "Uloženo k Vašemu účtu"
                : "Uloženo jen v prohlížeči"}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleStartNewSession}
          className="w-full inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-xs font-semibold text-[#0A2B21] hover:bg-[#8ED3B8] transition-colors whitespace-nowrap"
        >
          <MessageSquarePlus className="w-3.5 h-3.5" />
          <span>+ Nový rozhovor</span>
        </button>

        {interviews.length === 0 ? (
          <p className="text-xs text-[#3D6558] leading-relaxed py-2">
            Zatím tu nemáte žádný rozhovor. Po odeslání první zprávy se tady
            vytvoří jeho panýlek.
          </p>
        ) : (
          <div className="space-y-2 max-h-[300px] lg:max-h-[520px] overflow-y-auto pr-0.5">
            {interviews.map((session) => {
              const isSelected = session.id === activeSessionId;
              const stepCount = session.messages.reduce(
                (sum, m) => sum + (m.steps?.length || 0),
                0
              );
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
                    onClick={() => handleSelectSavedSession(session)}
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
                      {stepCount}{" "}
                      {stepCount === 1
                        ? "krok"
                        : stepCount >= 2 && stepCount <= 4
                        ? "kroky"
                        : "kroků"}
                      {session.updatedAt
                        ? ` · ${formatShortDate(session.updatedAt)}`
                        : ""}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onDeleteInterview(session.id);
                      if (activeSessionId === session.id) {
                        handleStartNewSession();
                      }
                    }}
                    title="Smazat rozhovor"
                    aria-label={`Smazat rozhovor ${session.title}`}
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
          {interviews.length > 0 && (
            <button
              type="button"
              onClick={() => {
                onClearAllInterviews();
                handleStartNewSession();
              }}
              className="w-full inline-flex items-center justify-center gap-1.5 min-h-[32px] px-2.5 py-1 rounded-lg bg-[#DCEEE6] border border-[#BBDCD0] text-[11px] font-medium text-[#2A5849] hover:bg-red-50 hover:border-red-200 hover:text-red-700 transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              <span>Smazat všechny rozhovory</span>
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

      <div className="flex-1 min-w-0 w-full space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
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
              placeholder="Napište nebo nadiktujte úkol i jeho jednotlivé části (např. kapitoly práce, body prezentace, nebo co všechno Vás čeká)…"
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
                  <span>Smazat rozhovor</span>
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
                Bez jakýchkoliv limitů: až budete mít kroky hotové, jedním
                kliknutím dostanete další 3 a pokračujete až do úplného konce.
              </p>
            </div>

            {interviewStarted && (userTurns >= 1 || totalDeliveredSteps > 0) && (
              <button
                type="button"
                onClick={handleRequestSummaryNow}
                disabled={loadingAI || transcribingTarget !== null}
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#D5ECE2] border border-[#B2D7C8] text-xs font-semibold text-[#123B2E] hover:bg-[#C3E4D6] disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                Ukončit a shrnout rozhovor
              </button>
            )}
          </div>

          <div className="flex-1 flex flex-col justify-between gap-5 pt-4">
            {!interviewStarted && messages.length === 0 ? (
              <div className="py-6 text-center max-w-md mx-auto space-y-3.5">
                <div className="space-y-1.5">
                  <p className="text-sm font-medium text-[#0E2B22]">
                    Spusťte rozhovor nebo rovnou napište svůj úkol níže
                  </p>
                  <p className="text-xs text-[#355A4E] leading-relaxed">
                    AI hned začne konkrétními 3 mini-kroky a jakmile je budete
                    mít hotové, kliknutím si kdykoli vyžádáte další — třeba i v
                    průběhu několika dní.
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
              <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
                {messages.map((msg, idx) => {
                  const isUser = msg.role === "user";
                  const isThisSpeaking = speakingIndex === idx;
                  const isThisLoadingTts = loadingTtsIndex === idx;
                  const stepBaseOffset = messages
                    .slice(0, idx)
                    .reduce((sum, prev) => sum + (prev.steps?.length || 0), 0);
                  const msgSteps = msg.steps || [];
                  const allMsgStepsAdded =
                    msgSteps.length > 0 &&
                    msgSteps.every((s) => isStepInTodo(s.title));
                  const isLatestStepBubble = idx === lastStepMsgIndex;

                  return (
                    <div
                      key={`${msg.role}-${idx}`}
                      className={`flex flex-col ${
                        isUser ? "items-end" : "items-start"
                      }`}
                    >
                      <div
                        className={`max-w-[94%] rounded-xl px-4 py-3 text-sm leading-relaxed border ${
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

                        {!isUser && msgSteps.length > 0 && (
                          <div className="mt-3 pt-3 border-t border-[#D3EAE0] space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] font-semibold uppercase tracking-wide text-[#1A634C]">
                                Konkrétní mini-kroky k provedení:
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  for (const step of msgSteps) {
                                    handleAddFocusStep(step);
                                  }
                                }}
                                disabled={allMsgStepsAdded}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-semibold transition-colors whitespace-nowrap ${
                                  allMsgStepsAdded
                                    ? "bg-[#CFECE0] border-[#9CD0BC] text-[#114434] cursor-default"
                                    : "bg-[#A4DEC7] border-[#72C0A2] text-[#0A2B21] hover:bg-[#8ED3B8]"
                                }`}
                              >
                                {allMsgStepsAdded ? (
                                  <>
                                    <Check className="w-3 h-3" />
                                    <span>Vše v To-do</span>
                                  </>
                                ) : (
                                  <>
                                    <Plus className="w-3 h-3" />
                                    <span>Přidat vše do To-do</span>
                                  </>
                                )}
                              </button>
                            </div>

                            <ol className="space-y-2">
                              {msgSteps.map((step, sIdx) => {
                                const added = isStepInTodo(step.title);
                                const stepKey = `${idx}-${sIdx}`;
                                const doneChecked = Boolean(checkedSteps[stepKey]);
                                const stepNum = String(
                                  stepBaseOffset + sIdx + 1
                                ).padStart(2, "0");
                                return (
                                  <li
                                    key={`${idx}-${sIdx}-${step.title}`}
                                    className="rounded-lg bg-[#E7F4EE] border border-[#CCE4D9] px-3 py-2.5 flex flex-col sm:flex-row sm:items-start justify-between gap-2.5"
                                  >
                                    <div className="flex items-start gap-2 min-w-0">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setCheckedSteps((prev) => ({
                                            ...prev,
                                            [stepKey]: !prev[stepKey],
                                          }))
                                        }
                                        aria-label={
                                          doneChecked
                                            ? "Označit krok jako nesplněný"
                                            : "Označit krok jako hotový"
                                        }
                                        className="mt-0.5 shrink-0 text-[#1A634C] hover:text-[#0A2B21] transition-colors"
                                      >
                                        {doneChecked ? (
                                          <CheckCircle2 className="w-4 h-4 text-[#167052]" />
                                        ) : (
                                          <Circle className="w-4 h-4 text-[#6A9988]" />
                                        )}
                                      </button>
                                      <div className="space-y-0.5 min-w-0">
                                        <p
                                          className={`text-xs font-semibold ${
                                            doneChecked
                                              ? "line-through text-[#5B8073]"
                                              : "text-[#0E2B22]"
                                          }`}
                                        >
                                          <span className="text-[#1A634C] tabular-nums mr-1.5">
                                            {stepNum}.
                                          </span>
                                          {step.title}
                                        </p>
                                        <p className="text-xs text-[#2D5246] leading-relaxed">
                                          {step.detail}
                                        </p>
                                        <p className="text-[11px] text-[#477063] tabular-nums">
                                          Odhad: {step.estimatedMinutes}
                                        </p>
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => handleAddFocusStep(step)}
                                      disabled={added}
                                      className={`shrink-0 inline-flex items-center gap-1 min-h-[30px] px-2.5 py-1 rounded-md border text-[11px] font-semibold transition-colors whitespace-nowrap ${
                                        added
                                          ? "bg-[#CFECE0] border-[#9CD0BC] text-[#114434] cursor-default"
                                          : "bg-[#A4DEC7] border-[#72C0A2] text-[#0A2B21] hover:bg-[#8ED3B8]"
                                      }`}
                                    >
                                      {added ? (
                                        <>
                                          <Check className="w-3 h-3" />
                                          <span>V To-do</span>
                                        </>
                                      ) : (
                                        <>
                                          <Plus className="w-3 h-3" />
                                          <span>+ Do To-do</span>
                                        </>
                                      )}
                                    </button>
                                  </li>
                                );
                              })}
                            </ol>

                            {isLatestStepBubble && !loadingAI && (
                              <div className="pt-2 border-t border-[#D3EAE0] flex flex-wrap items-center justify-between gap-2">
                                <span className="text-[11px] text-[#355A4E]">
                                  Až tyto kroky dokončíte, stačí kliknout:
                                </span>
                                <button
                                  type="button"
                                  onClick={handleQuickNextSteps}
                                  disabled={transcribingTarget !== null}
                                  className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#A4DEC7] border border-[#6EBCA0] text-xs font-semibold text-[#0A2B21] hover:bg-[#8ED3B8] transition-colors whitespace-nowrap"
                                >
                                  <span>
                                    {stepBaseOffset === 0
                                      ? "Mám první kroky hotové — dejte další 3"
                                      : "Mám tyto kroky hotové — dejte další 3"}
                                  </span>
                                  <ArrowRight className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}

                {loadingAI && (
                  <div className="flex items-start">
                    <div className="rounded-xl px-4 py-3 bg-[#F5FBF8] border border-[#C7E2D6] text-xs text-[#355A4E] inline-flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D634C]" />
                      <span>AI připravuje další mini-kroky…</span>
                    </div>
                  </div>
                )}

                <div ref={chatEndRef} />
              </div>
            )}

            <div className="pt-4 border-t border-[#CBE3D8] space-y-3">
              {error && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
                >
                  {error}
                </div>
              )}

              <form
                onSubmit={handleSendTextReply}
                className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5"
              >
                <div className="flex-1 space-y-1">
                  <label
                    htmlFor="interview-reply-input"
                    className="block text-xs font-medium text-[#12382D]"
                  >
                    Napsat zprávu nebo dotaz do rozhovoru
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
                    placeholder="Napište, jaký úkol řešíte, co jste už udělali, nebo na čem jste se zastavili…"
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
                {interviewStarted &&
                  (userTurns > 0 || taskStructure.trim().length > 0) && (
                    <button
                      type="button"
                      onClick={handleQuickNextSteps}
                      disabled={loadingAI || transcribingTarget !== null}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-xs font-semibold text-[#0A2B21] hover:bg-[#8ED3B8] disabled:opacity-55 transition-colors whitespace-nowrap"
                    >
                      <span>Hotovo — další 3 mini-kroky</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}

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
                  Enter odešle zprávu · rozhovor pokračuje bez omezení, dokud jej
                  sami neukončíte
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
                Přehled k rozhovoru: čemu se vyhnout a plán
              </h2>
              <p className="mt-1 text-xs text-[#355A4E]">
                Živý přehled toho, co teď neřešit a jaký je Váš plán krok za
                krokem — kdykoli můžete pokračovat i další den.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleQuickNextSteps}
                disabled={loadingAI}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-[#A4DEC7] border border-[#72C0A2] text-[#0A2B21] hover:bg-[#8ED3B8] transition-colors whitespace-nowrap"
              >
                <span>Další 3 navazující kroky k tomuto úkolu</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>

              <label className="inline-flex items-center gap-1.5 text-xs text-[#264D40]">
                <span>Do kalendáře na den:</span>
                <input
                  type="date"
                  value={targetDate}
                  onChange={(e) => {
                    const nextDate = e.target.value || getTodayDateString();
                    setTargetDate(nextDate);
                    if (activeSessionId && (messages.length > 0 || taskStructure.trim())) {
                      void persistInterviewSession(
                        taskStructure.trim(),
                        messages,
                        summary,
                        Boolean(summary && messages.length > 0 && interviews.find((s) => s.id === activeSessionId)?.completed),
                        activeSessionId,
                        sessionIdRef.current,
                        nextDate
                      );
                    }
                  }}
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
                    : "bg-[#D5ECE2] border-[#B2D7C8] text-[#123B2E] hover:bg-[#C3E4D6]"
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
                1. Co je teď nejnejasnější / nejtěžší (podle Vás)
              </h3>
              <p className="text-sm text-[#1D483B] leading-relaxed">
                {summary.unclearOrHardest}
              </p>
            </div>

            <div className="rounded-xl bg-[#DCEEE6] border border-[#BDDCCF] p-5 space-y-2.5">
              <h3 className="text-sm font-semibold text-[#0E2B22]">
                2. Čemu se teď vyhnout (co na prvních 15 minut ignorovat)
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
              3. Plán — na co se teď zaměřit (pošlete vybraný krok do To-do listu)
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
    </div>
  );
};
