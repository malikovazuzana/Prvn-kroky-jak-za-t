import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { Buffer } from "node:buffer";
import type { IncomingMessage, ServerResponse } from "node:http";

const MODEL_NAME = "gemini-4-hydrogen";
const FAST_MODEL_NAME = "gemini-3.5-flash-lite";
const MAX_BODY_BYTES = 15 * 1024 * 1024;

export type ApiRequest = IncomingMessage & {
  method?: string;
  url?: string;
  body?: unknown;
  headers: IncomingMessage["headers"];
};

export type ApiResponse = ServerResponse & {
  status?: (code: number) => ApiResponse;
  json?: (data: unknown) => void;
  send?: (data: unknown) => void;
};

class HttpRequestError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function sendJson(res: ApiResponse, statusCode: number, data: unknown): void {
  if (res.headersSent) return;
  if (typeof res.status === "function" && typeof res.json === "function") {
    const nextRes = res.status(statusCode);
    if (typeof nextRes.json === "function") {
      nextRes.json(data);
      return;
    }
  }
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

export function sendNoContent(res: ApiResponse): void {
  if (res.headersSent) return;
  res.writeHead(204);
  res.end();
}

export async function readJsonBody<T = Record<string, unknown>>(
  req: ApiRequest
): Promise<T> {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "string") {
      const trimmed = req.body.trim();
      if (!trimmed) return {} as T;
      try {
        return JSON.parse(trimmed) as T;
      } catch {
        throw new HttpRequestError(400, "Neplatný formát požadavku.");
      }
    }
    if (Buffer.isBuffer(req.body)) {
      const trimmed = req.body.toString("utf8").trim();
      if (!trimmed) return {} as T;
      try {
        return JSON.parse(trimmed) as T;
      } catch {
        throw new HttpRequestError(400, "Neplatný formát požadavku.");
      }
    }
    if (typeof req.body === "object") {
      return req.body as T;
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  await new Promise<void>((resolve, reject) => {
    req.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(
          new HttpRequestError(
            413,
            "Odeslaná nahrávka nebo text je příliš velký. Zkuste prosím kratší záznam."
          )
        );
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => resolve());
    req.on("error", (err) => reject(err));
  });

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpRequestError(400, "Neplatný formát požadavku.");
  }
}

let cachedMainClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("MISSING_API_KEY");
  }
  if (!cachedMainClient) {
    cachedMainClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return cachedMainClient;
}

let cachedBetaClient: GoogleGenAI | null = null;
function getBetaClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("MISSING_API_KEY");
  }
  if (!cachedBetaClient) {
    cachedBetaClient = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return cachedBetaClient;
}

export function mapGeminiError(error: unknown): { status: number; message: string } {
  if (error instanceof HttpRequestError) {
    return { status: error.status, message: error.message };
  }

  if (error instanceof Error && error.message === "MISSING_API_KEY") {
    return {
      status: 500,
      message:
        "Chybí nastavený GEMINI_API_KEY na serveru. Doplňte jej prosím v nastavení prostředí (Settings > Secrets nebo Environment Variables ve Vercelu).",
    };
  }

  const errObj = error as { status?: number; message?: string };
  const status = typeof errObj?.status === "number" ? errObj.status : 500;
  const rawMessage = errObj?.message || "";

  if (
    status === 403 ||
    rawMessage.includes("PERMISSION_DENIED") ||
    rawMessage.includes("API_KEY_INVALID")
  ) {
    return {
      status: 403,
      message:
        "Přístup k AI modelu byl zamítnut. Ověřte prosím platnost klíče GEMINI_API_KEY v nastavení prostředí.",
    };
  }

  if (
    status === 429 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    rawMessage.includes("RESOURCE_EXHAUSTED") ||
    rawMessage.includes("UNAVAILABLE") ||
    rawMessage.includes("high demand") ||
    rawMessage.includes("TIMEOUT") ||
    rawMessage.includes("DEADLINE_EXCEEDED") ||
    rawMessage.includes("fetch failed") ||
    rawMessage.includes("ECONNRESET") ||
    rawMessage.includes("ETIMEDOUT")
  ) {
    return {
      status: 503,
      message:
        "AI odpověď se právě chvilkově načítá déle. Zkuste prosím kliknout ještě jednou — Váš postup zůstává uložený.",
    };
  }

  return {
    status: status >= 400 && status < 600 ? status : 503,
    message:
      "AI odpověď se nepodařilo načíst napoprvé. Zkuste prosím kliknout ještě jednou — Váš postup zůstává uložený.",
  };
}

function safeParseJson<T>(rawText: string | undefined): T {
  const cleaned = (rawText ?? "{}")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned || "{}") as T;
}

function isTransientOrTimeoutError(error: unknown): boolean {
  if (
    error instanceof Error &&
    (error.message === "PRIMARY_MODEL_TIMEOUT" ||
      error.message === "FALLBACK_MODEL_TIMEOUT")
  ) {
    return true;
  }
  const errObj = error as { status?: number; message?: string };
  const status = typeof errObj?.status === "number" ? errObj.status : 0;
  const msg = errObj?.message || "";
  return (
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    msg.includes("DEADLINE_EXCEEDED") ||
    msg.includes("high demand")
  );
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutCode = "PRIMARY_MODEL_TIMEOUT"
): Promise<T> {
  promise.catch(() => {});
  let timerId: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timerId = setTimeout(() => reject(new Error(timeoutCode)), timeoutMs);
    });
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
  }
}

async function withTransientRetry<T>(fn: () => Promise<T>): Promise<T> {
  const retryDelays = [250, 550, 1000];
  let lastError: unknown;
  for (let i = 0; i <= retryDelays.length; i++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isTransientOrTimeoutError(error) || i >= retryDelays.length) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, retryDelays[i]));
    }
  }
  throw lastError;
}

function toLowercaseJsonSchema(node: unknown): unknown {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) {
    return node.map((item) => toLowercaseJsonSchema(item));
  }
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === "type" && typeof v === "string") {
      out[k] = v.toLowerCase();
    } else {
      out[k] = toLowercaseJsonSchema(v);
    }
  }
  return out;
}

async function generateStructuredJson(
  ai: GoogleGenAI,
  options: {
    contents: string;
    systemInstruction: string;
    responseSchema: Record<string, unknown>;
    maxOutputTokens?: number;
    fastThinkingLevel?: ThinkingLevel;
    primaryTimeoutMs?: number;
  }
): Promise<{ text: string }> {
  const {
    contents,
    systemInstruction,
    responseSchema,
    maxOutputTokens = 1200,
    fastThinkingLevel = ThinkingLevel.MINIMAL,
    primaryTimeoutMs = 12000,
  } = options;

  const callLite = async (
    thinkingLevel: ThinkingLevel,
    timeoutMs: number
  ): Promise<{ text: string }> => {
    const res = await withTimeout(
      ai.models.generateContent({
        model: FAST_MODEL_NAME,
        contents,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel },
          maxOutputTokens,
          responseMimeType: "application/json",
          responseSchema,
        },
      }),
      timeoutMs,
      "PRIMARY_MODEL_TIMEOUT"
    );
    const txt = (res.text ?? "").trim();
    if (!txt) {
      throw new Error("EMPTY_AI_RESPONSE");
    }
    return { text: txt };
  };

  const lowerSchema = toLowercaseJsonSchema(responseSchema) as Record<
    string,
    unknown
  >;

  const callHydrogenInteraction = async (
    timeoutMs: number
  ): Promise<{ text: string }> => {
    const interaction = await withTimeout(
      ai.interactions.create({
        model: MODEL_NAME,
        input: contents,
        system_instruction: systemInstruction,
        store: false,
        generation_config: {
          thinking_level: "low",
        },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: lowerSchema,
        },
      }),
      timeoutMs,
      "FALLBACK_MODEL_TIMEOUT"
    );
    const txt = (interaction.output_text ?? "").trim();
    if (!txt) {
      throw new Error("EMPTY_AI_RESPONSE");
    }
    return { text: txt };
  };

  return await new Promise<{ text: string }>((resolve, reject) => {
    let settled = false;
    let inflight = 0;
    let backupStarted = false;
    let wave2Started = false;
    let wave3Started = false;
    let lastError: unknown = new Error("PRIMARY_MODEL_TIMEOUT");

    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const clearTimers = () => {
      while (timers.length > 0) {
        const t = timers.pop();
        if (t !== undefined) clearTimeout(t);
      }
    };

    const finishSuccess = (result: { text: string }) => {
      if (settled) return;
      settled = true;
      clearTimers();
      resolve(result);
    };

    const finishError = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearTimers();
      reject(err);
    };

    const isRetryable = (err: unknown): boolean => {
      const msg = err instanceof Error ? err.message : "";
      return isTransientOrTimeoutError(err) || msg === "EMPTY_AI_RESPONSE";
    };

    const launch = (fn: () => Promise<{ text: string }>, onFail?: () => void) => {
      if (settled) return;
      inflight += 1;
      fn().then(
        (res) => {
          inflight -= 1;
          finishSuccess(res);
        },
        (err) => {
          inflight -= 1;
          if (settled) return;
          if (!isRetryable(err)) {
            finishError(err);
            return;
          }
          lastError = err;
          if (onFail) onFail();
          if (inflight === 0 && backupStarted && wave2Started && wave3Started) {
            finishError(lastError);
          }
        }
      );
    };

    const startWave3 = () => {
      if (settled || wave3Started) return;
      wave3Started = true;
      launch(() => callLite(ThinkingLevel.MINIMAL, 11500));
    };

    const startWave2 = () => {
      if (settled || wave2Started) return;
      wave2Started = true;
      launch(() => callLite(ThinkingLevel.MINIMAL, 12000), () => {
        if (!wave3Started && inflight === 0) {
          startWave3();
        }
      });
      launch(() => callHydrogenInteraction(14000));
    };

    const startBackup = () => {
      if (settled || backupStarted) return;
      backupStarted = true;
      launch(() => callLite(ThinkingLevel.MINIMAL, primaryTimeoutMs), () => {
        if (!wave2Started && inflight === 0) {
          startWave2();
        }
      });
    };

    // Wave 1 primary: responds in ~1.1-2.5s when healthy with zero extra calls
    launch(() => callLite(fastThinkingLevel, primaryTimeoutMs), () => {
      if (!backupStarted) {
        startBackup();
      } else if (!wave2Started && inflight === 0) {
        startWave2();
      }
    });

    // Hedge #1 at 0.9s so slow queues are overtaken by a 1.1s fast lane
    timers.push(setTimeout(startBackup, 900));
    // Escalate at 2.2s to flash-lite #3 + secondary gemini-4-hydrogen pool
    timers.push(setTimeout(startWave2, 2200));
    // Fresh fast probe at 4.2s if prior slots hit transient high-demand
    timers.push(setTimeout(startWave3, 4200));
  });
}

interface StepsRequestBody {
  task?: string;
  availableTime?: string;
  energy?: string;
  obstacle?: string;
  previousSteps?: string[];
}

interface DayCheckRequestBody {
  tasksText?: string;
  capacity?: string;
}

interface TranscribeRequestBody {
  audioBase64?: string;
  mimeType?: string;
}

interface TtsRequestBody {
  text?: string;
}

interface InterviewMessageInput {
  role?: string;
  text?: string;
}

interface InterviewRequestBody {
  taskStructure?: string;
  messages?: InterviewMessageInput[];
  deliveredSteps?: string[];
  forceSummary?: boolean;
}

const ALLOWED_AUDIO_MIME_TYPES = new Set([
  "audio/webm",
  "audio/mp4",
  "audio/ogg",
  "audio/wav",
  "audio/mpeg",
  "audio/mp3",
  "audio/aac",
  "audio/x-m4a",
]);

function checkMethod(
  req: ApiRequest,
  res: ApiResponse,
  expectedMethod: "GET" | "POST"
): boolean {
  if (req.method === "OPTIONS") {
    sendNoContent(res);
    return false;
  }
  if (req.method !== expectedMethod) {
    sendJson(res, 405, { error: "Nepovolená metoda požadavku." });
    return false;
  }
  return true;
}

export function handleHealth(req: ApiRequest, res: ApiResponse): void {
  if (!checkMethod(req, res, "GET")) return;
  sendJson(res, 200, { ok: true });
}

export async function handleSteps(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!checkMethod(req, res, "POST")) return;

  try {
    const body = await readJsonBody<StepsRequestBody>(req);
    const task =
      typeof body.task === "string" ? body.task.trim().slice(0, 1500) : "";
    const availableTime =
      typeof body.availableTime === "string"
        ? body.availableTime.trim().slice(0, 60)
        : "";
    const energy =
      typeof body.energy === "string" ? body.energy.trim().slice(0, 40) : "";
    const obstacle =
      typeof body.obstacle === "string"
        ? body.obstacle.trim().slice(0, 500)
        : "";
    const allPreviousSteps = Array.isArray(body.previousSteps)
      ? body.previousSteps
          .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .map((s) => s.trim().slice(0, 260))
      : [];

    if (!task) {
      sendJson(res, 400, { error: "Zadejte prosím úkol, se kterým chcete začít." });
      return;
    }

    const ai = getGeminiClient();
    const isFollowUp = allPreviousSteps.length > 0;
    const roundNumber = Math.floor(allPreviousSteps.length / 3) + 1;

    const displayedSteps =
      allPreviousSteps.length > 75
        ? [
            ...allPreviousSteps.slice(0, 12),
            `... (${allPreviousSteps.length - 62} mezikroků již hotovo) ...`,
            ...allPreviousSteps.slice(-50),
          ]
        : allPreviousSteps;

    const followUpSection = isFollowUp
      ? [
          "",
          `NAVAZUJÍCÍ KOLO ${roundNumber} — NEOMEZENÉ POKRAČOVÁNÍ AŽ DO KONCE ÚKOLU:`,
          `Uživatel už má u tohoto úkolu za sebou těchto ${allPreviousSteps.length} předchozích kroků:`,
          ...displayedSteps.map((step, i) => `${i + 1}. ${step}`),
          "",
          "DŮLEŽITÉ PRAVIDLO PRO POKRAČOVÁNÍ:",
          "- Původní úvodní dostupný čas sloužil jen pro první rozjezd a už může být vyčerpán. IGNORUJTE úvodní časový limit!",
          "- NIKDY neukončujte postup, NIKDY nepište, že čas vypršel, a NIKDY neomezujte počet kol. Uživatel bude dostávat další a další mini-kroky tak dlouho, dokud sám nerozhodne, že je hotovo.",
          "- Navrhněte PŘESNĚ 3 DALŠÍ navazující mini-kroky (každý na cca 3–10 minut podle energie), které přímo navazují na poslední krok, NIKDY neopakují předchozí kroky a posouvají úkol o znatelný kus blíže k úplnému dokončení.",
        ]
      : [];

    const prompt = [
      `Úkol uživatele: "${task}".`,
      isFollowUp
        ? `Úvodní blok: ${availableTime || "neuvedeno"} (už pokračujeme dalšími koly bez časového omezení).`
        : `Úvodní čas: ${availableTime || "neuvedeno"}.`,
      `Energie: ${energy || "střední"}.`,
      `Překážka: "${obstacle || "neuvedeno"}".`,
      ...followUpSection,
      "",
      "Pravidla:",
      "- Vždy používejte zdvořilé VYKÁNÍ ve spisovné češtině.",
      "- Navrhněte PŘESNĚ 3 maximálně konkrétní mini-kroky navázané na slova z úkolu (nikdy obecné 'rozdělte si úkol').",
      isFollowUp
        ? "- Krok 1 naváže na předchozí krok, Krok 2 posune jádro úkolu, Krok 3 dá jasný mezivýsledek nebo finální úpravu."
        : "- Krok 1 (start do 15 s), Krok 2 (malý posun dle energie), Krok 3 (viditelný první výsledek).",
      "- Popis `detail` napište stručně v 1 větě.",
      "- `encouragement`: 1 stručná, slušná povzbudivá věta ve vykání.",
    ].join("\n");

    const schema = {
      type: Type.OBJECT,
      properties: {
        encouragement: {
          type: Type.STRING,
          description: "1 krátká zdvořilá věta ve vykání (max 18 slov).",
        },
        steps: {
          type: Type.ARRAY,
          description: "Přesně 3 malé konkrétní mini-kroky.",
          items: {
            type: Type.OBJECT,
            properties: {
              title: {
                type: Type.STRING,
                description: "Krátký akční název (max 8 slov).",
              },
              detail: {
                type: Type.STRING,
                description: "Stručná 1 věta ve vykání, jak krok udělat.",
              },
              estimatedMinutes: {
                type: Type.STRING,
                description: "Např. '3 min' nebo '5 min'.",
              },
            },
            required: ["title", "detail", "estimatedMinutes"],
          },
        },
      },
      required: ["encouragement", "steps"],
    };

    const runStepsGeneration = async (extraHint = "") => {
      const response = await generateStructuredJson(ai, {
        contents: extraHint ? `${prompt}\n\n${extraHint}` : prompt,
        systemInstruction:
          "Jste rychlý český průvodce proti odkládání. Spisovně a slušně VYKÁTE. Vracíte stručně a věcně přesně 3 konkrétní mini-kroky bez limitu počtu kol.",
        maxOutputTokens: 750,
        fastThinkingLevel: ThinkingLevel.MINIMAL,
        responseSchema: schema,
      });

      const parsed = safeParseJson<{
        encouragement?: string;
        steps?: Array<{
          title?: string;
          detail?: string;
          estimatedMinutes?: string;
        }>;
      }>(response.text);

      const rawSteps = Array.isArray(parsed.steps) ? parsed.steps : [];
      const normalized = rawSteps
        .filter((step) => step && typeof step.title === "string" && step.title.trim())
        .slice(0, 3)
        .map((step, idx) => ({
          title: step.title!.trim(),
          detail:
            typeof step?.detail === "string" && step.detail.trim()
              ? step.detail.trim()
              : `Plynule udělejte tento ${idx + 1}. konkrétní krok bez zbytečného odkládání.`,
          estimatedMinutes:
            typeof step?.estimatedMinutes === "string" &&
            step.estimatedMinutes.trim()
              ? step.estimatedMinutes.trim()
              : "5 min",
        }));

      return {
        encouragement:
          (typeof parsed.encouragement === "string" &&
            parsed.encouragement.trim()) ||
          (isFollowUp
            ? "Výborně, pokračujeme dalšími třemi konkrétními kroky blíž k dokončení."
            : "Stačí udělat jen ten první malý pohyb."),
        steps: normalized,
      };
    };

    let resultData = await runStepsGeneration();
    if (resultData.steps.length === 0) {
      resultData = await runStepsGeneration(
        "POZOR: Vraťte v poli `steps` VŽDY přesně 3 konkrétní mini-kroky."
      );
    }

    if (resultData.steps.length === 0) {
      sendJson(res, 502, {
        error:
          "Nepodařilo se navrhnout kroky. Zkuste prosím zadání upřesnit a spustit znovu.",
      });
      return;
    }

    while (resultData.steps.length < 3) {
      const n = resultData.steps.length + 1;
      resultData.steps.push({
        title: `Zkontrolujte a uložte dosavadní výsledek (${n}. krok)`,
        detail:
          "Projděte krátce to, co už máte rozpracované u tohoto úkolu, uložte změny a připravte si bod pro další pokračování.",
        estimatedMinutes: "3 min",
      });
    }

    sendJson(res, 200, resultData);
  } catch (error) {
    console.error("Error in /api/steps:", error);
    const mapped = mapGeminiError(error);
    sendJson(res, mapped.status, { error: mapped.message });
  }
}

export async function handleDayCheck(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!checkMethod(req, res, "POST")) return;

  try {
    const body = await readJsonBody<DayCheckRequestBody>(req);
    const tasksText =
      typeof body.tasksText === "string" ? body.tasksText.trim().slice(0, 15000) : "";
    const capacity =
      typeof body.capacity === "string" ? body.capacity.trim().slice(0, 120) : "";

    if (!tasksText) {
      sendJson(res, 400, {
        error: "Napište prosím alespoň jeden úkol nebo aktivitu ze svého dne.",
      });
      return;
    }

    const ai = getGeminiClient();

    const prompt = [
      "Položky dnešního plánu:",
      tasksText,
      `Kapacita: ${capacity || "běžný den"}.`,
      "",
      "Pravidla pro rozvržení a tón:",
      "- Rozvrhněte VŠECHNY zadané položky do přehledných časových bloků bez omezení počtu.",
      "- Nebuďte přísní ani odrazující — lidé toho mívají přes den hodně a je to normální.",
      "- NIKDY nepište věty typu 'tohle určitě nedáte', 'to se nedá stihnout', 'je to nemožné' nebo 'nereálné'.",
      "- Pokud je toho hodně, jen klidně a věcně podotkněte, že je toho dnes poměrně dost, poctivě vše poskládejte na čas a nechte to otevřené (v duchu 'uvidíte během dne, co půjde, a případně si některý bod přesunete').",
      "- U položek typu `zvazit_odlozeni` jen jemně nadhoďte, co by šlo v případě potřeby odložit na jindy — konečné rozhodnutí má vždy uživatel.",
      "- Pište stručně, lidsky, spisovně a v rodově neutrálním VYKÁNÍ (např. „máte“, „stihnete“, „uvidíte“, vyhněte se mužskému příčestí typu „udělal jste“).",
    ].join("\n");

    const response = await generateStructuredJson(ai, {
      contents: prompt,
      systemInstruction:
        "Jste laskavý, realistický a nestrojeně podpůrný český plánovač dne. Nikdy nejste přísní ani neodrazujete. Všechny položky poctivě rozvrhnete do časových bloků, u nabitých dnů jen klidně zmíníte, že je toho hodně a uvidí se, co se stihne, vždy spisovně VYKÁTE a rozhodnutí necháváte na uživateli.",
      maxOutputTokens: 2600,
      fastThinkingLevel: ThinkingLevel.MINIMAL,
      primaryTimeoutMs: 12000,
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          workloadLevel: {
            type: Type.STRING,
            enum: ["lehky", "primereny", "pretizeny"],
            description: "Orientační vyhodnocení zátěže dne.",
          },
          overallVerdict: {
            type: Type.STRING,
            description:
              "Krátká, přátelská a nestrohá rada ke dni ve 2–3 větách ve vykání (pokud je toho hodně, jen klidně zmínit, že je toho dost, rozvrhnout to a uvidí se — nikdy nepsat, že to uživatel nezvládne).",
          },
          schedule: {
            type: Type.ARRAY,
            description: "Navržené časové rozvržení všech úkolů a povinností během dne.",
            items: {
              type: Type.OBJECT,
              properties: {
                timeSlot: {
                  type: Type.STRING,
                  description:
                    "Orientační časový blok nebo část dne, např. '09:00–10:00' nebo 'Odpoledne (cca 30 min)'.",
                },
                task: {
                  type: Type.STRING,
                  description: "Název úkolu nebo povinnosti.",
                },
                advice: {
                  type: Type.STRING,
                  description:
                    "Krátká podpůrná rada ve vykání (případně jemný tip, že pokud nebude čas, dá se bod bez výčitek posunout).",
                },
                adviceType: {
                  type: Type.STRING,
                  enum: ["doporucuji_dnes", "zvazit_odlozeni"],
                  description:
                    "Orientační tip AI, zda to nechat na dnes nebo zvážit případný přesun.",
                },
              },
              required: ["timeSlot", "task", "advice", "adviceType"],
            },
          },
          gentleTip: {
            type: Type.STRING,
            description: "Jedna praktická, laskavá a povzbudivá rada na závěr dne ve vykání.",
          },
        },
        required: ["workloadLevel", "overallVerdict", "schedule", "gentleTip"],
      },
    });

    const parsed = safeParseJson<{
      workloadLevel?: string;
      overallVerdict?: string;
      schedule?: Array<{
        timeSlot?: string;
        task?: string;
        advice?: string;
        adviceType?: string;
      }>;
      gentleTip?: string;
    }>(response.text);

    const workloadLevel =
      parsed.workloadLevel === "lehky" || parsed.workloadLevel === "pretizeny"
        ? parsed.workloadLevel
        : "primereny";

    const schedule = Array.isArray(parsed.schedule)
      ? parsed.schedule
          .filter((item) => item && typeof item.task === "string" && item.task.trim())
          .map((item) => ({
            timeSlot:
              typeof item.timeSlot === "string" && item.timeSlot.trim()
                ? item.timeSlot.trim()
                : "Během dne",
            task: item.task!.trim(),
            advice:
              typeof item.advice === "string" && item.advice.trim()
                ? item.advice.trim()
                : "Dejte si k tomuto bodu rozumné tempo.",
            adviceType:
              item.adviceType === "zvazit_odlozeni"
                ? "zvazit_odlozeni"
                : "doporucuji_dnes",
          }))
      : [];

    sendJson(res, 200, {
      workloadLevel,
      overallVerdict:
        (typeof parsed.overallVerdict === "string" &&
          parsed.overallVerdict.trim()) ||
        "Den je rozvržený do bloků — konečné rozhodnutí, co dnes stihnete, je vždy na Vás.",
      schedule,
      gentleTip:
        (typeof parsed.gentleTip === "string" && parsed.gentleTip.trim()) ||
        "Nechte si mezi bloky krátkou pauzu na vydechnutí.",
    });
  } catch (error) {
    console.error("Error in /api/day-check:", error);
    const mapped = mapGeminiError(error);
    sendJson(res, mapped.status, { error: mapped.message });
  }
}

export async function handleTranscribe(
  req: ApiRequest,
  res: ApiResponse
): Promise<void> {
  if (!checkMethod(req, res, "POST")) return;

  try {
    const body = await readJsonBody<TranscribeRequestBody>(req);
    const rawBase64 =
      typeof body.audioBase64 === "string" ? body.audioBase64.trim() : "";
    const rawMime =
      typeof body.mimeType === "string"
        ? body.mimeType.split(";")[0].trim().toLowerCase()
        : "audio/webm";

    if (!rawBase64 || rawBase64.length > 7_000_000) {
      sendJson(res, 400, {
        error: "Zvuková nahrávka je prázdná nebo příliš dlouhá.",
      });
      return;
    }

    const mimeType = ALLOWED_AUDIO_MIME_TYPES.has(rawMime)
      ? rawMime
      : "audio/webm";

    const ai = getBetaClient();
    const response = await withTransientRetry(() =>
      withTimeout(
        ai.models.generateContent({
          model: "gemini-3.5-transcribe",
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType,
                  data: rawBase64,
                },
              },
              {
                text: "Přepiš tuto českou řeč přesně do textu s interpunkcí. Vrať jen samotný přepis.",
              },
            ],
          },
        }),
        9500,
        "PRIMARY_MODEL_TIMEOUT"
      )
    );

    const text = (response.text ?? "").trim();
    sendJson(res, 200, { text });
  } catch (error) {
    console.error("Error in /api/transcribe:", error);
    const mapped = mapGeminiError(error);
    sendJson(res, mapped.status, { error: mapped.message });
  }
}

export async function handleTts(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!checkMethod(req, res, "POST")) return;

  try {
    const body = await readJsonBody<TtsRequestBody>(req);
    const text = typeof body.text === "string" ? body.text.trim() : "";

    if (!text) {
      sendJson(res, 400, { error: "Chybí text pro přečtení." });
      return;
    }

    const safeText = text.slice(0, 1200);
    const ttsAi = getBetaClient();
    const response = await withTransientRetry(() =>
      withTimeout(
        ttsAi.models.generateContent({
          model: "gemini-3.8-flash-lite-tts",
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: safeText,
                  speechMetadata: {
                    style:
                      "Svižný, spisovný, zdvořilý a dobře srozumitelný český hlas v rychlejším konverzačním tempu.",
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: "Kore" },
              },
            },
          },
        }),
        9000,
        "PRIMARY_MODEL_TIMEOUT"
      )
    );

    const base64Audio =
      response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

    if (!base64Audio) {
      sendJson(res, 502, {
        error: "Nepodařilo se vygenerovat hlasový výstup.",
      });
      return;
    }

    sendJson(res, 200, {
      audioBase64: base64Audio,
      mimeType: "audio/wav",
    });
  } catch (error) {
    console.error("Error in /api/tts:", error);
    const mapped = mapGeminiError(error);
    sendJson(res, mapped.status, { error: mapped.message });
  }
}

export async function handleInterview(
  req: ApiRequest,
  res: ApiResponse
): Promise<void> {
  if (!checkMethod(req, res, "POST")) return;

  try {
    const body = await readJsonBody<InterviewRequestBody>(req);
    const taskStructure =
      typeof body.taskStructure === "string"
        ? body.taskStructure.trim().slice(0, 12000)
        : "";
    const forceSummary = Boolean(body.forceSummary);
    const allMessages = Array.isArray(body.messages)
      ? body.messages
          .filter(
            (m): m is { role: "user" | "assistant"; text: string } =>
              Boolean(m) &&
              (m.role === "user" || m.role === "assistant") &&
              typeof m.text === "string" &&
              m.text.trim().length > 0
          )
          .map((m) => ({
            role: m.role,
            text: m.text.trim().slice(0, 1500),
          }))
      : [];

    const messages =
      allMessages.length > 16
        ? [
            ...allMessages.slice(0, 2),
            {
              role: "assistant" as const,
              text: `[Předchozí část (${allMessages.length - 12} zpráv) hotová — pokračujeme dál.]`,
            },
            ...allMessages.slice(-10),
          ]
        : allMessages;

    const allDeliveredSteps = Array.isArray(body.deliveredSteps)
      ? body.deliveredSteps
          .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .map((s) => s.trim().slice(0, 160))
      : [];

    const deliveredSteps =
      allDeliveredSteps.length > 24
        ? allDeliveredSteps.slice(-24)
        : allDeliveredSteps;

    const userTurnsCount = allMessages.filter((m) => m.role === "user").length;
    const hasStructure = taskStructure.length > 0;
    const hasTaskContext = hasStructure || userTurnsCount > 0;
    const alreadyHasDeliveredSteps = allDeliveredSteps.length > 0;
    const needsTaskCheck =
      !forceSummary && hasTaskContext && !alreadyHasDeliveredSteps;
    const includeSummary = forceSummary || hasTaskContext;

    const stripDiacritics = (value: string): string =>
      value
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();

    const isPureGreetingOrHelpAsk = (value: string): boolean => {
      const normalized = stripDiacritics(value).replace(/\s+/g, " ");
      if (!normalized) return true;
      return /^(ahoj+|cau+|nazdar|zdar|dobry den|dobre rano|dobry vecer|dobry podvecer|zdravim|halo|hej+|prosim|mam ukol|potrebuji pomoc|potrebuju pomoc|potrebuji poradit|potrebuju poradit)([\s,!?.]*(jak se mas|jak je|muzes mi pomoct|muzete mi pomoct|pomuzes mi|pomuzete mi|poradis mi|poradite mi|mam dotaz|chci zacit|potrebuji pomoc|potrebuju pomoc)?(\s*(prosim|moc))?(\s*(s|se)?\s*(ukolem|tim|necim|jednim ukolem))?[\s,!?.]*)*$/.test(
        normalized
      );
    };

    const userTextCombined = [
      taskStructure,
      ...allMessages.filter((m) => m.role === "user").map((m) => m.text),
    ]
      .filter((s) => s.trim().length > 0)
      .join(" ");

    const deterministicNoTask =
      needsTaskCheck && isPureGreetingOrHelpAsk(userTextCombined);

    const ai = getGeminiClient();

    const historyBlock =
      messages.length > 0
        ? messages
            .map(
              (m) =>
                `${m.role === "user" ? "Uživatel" : "AI"}: ${m.text}`
            )
            .join("\n")
        : hasStructure
        ? "(Start s úkolem.)"
        : "(Start bez zadaného úkolu.)";

    const deliveredStepsBlock =
      deliveredSteps.length > 0
        ? [
            "",
            `Hotové mini-kroky (${allDeliveredSteps.length} — neopakovat): ${deliveredSteps.join(" | ")}`,
          ]
        : [];

    let stageInstruction: string;
    if (forceSummary) {
      stageInstruction =
        "Uživatel ukončil rozhovor. `readyForSummary`=true, `reply`=1-2 věty ve vykání, `steps`=[], vyplňte `unclearOrHardest`, `ignoreFirst15Min` (2-3 položky) a `focusNow` (3 kroky plánu).";
    } else if (!hasTaskContext) {
      stageInstruction =
        "Zdvořile pozdravte ve vykání (1 věta) a zeptejte se na konkrétní úkol. `readyForSummary`=false, `steps`=[].";
    } else if (needsTaskCheck) {
      stageInstruction = [
        "- NEJPRVE určete `hasConcreteTask` (true/false):",
        "  • `hasConcreteTask` = false, pokud uživatel zatím jen pozdravil nebo obecně požádal o pomoc BEZ uvedení konkrétního úkolu či činnosti (např. 'Ahoj', 'Ahoj, pomůžeš mi s úkolem?', 'Potřebuji poradit', 'Mám úkol').",
        "  • `hasConcreteTask` = true, jakmile je v zadání nebo zprávě zmíněn alespoň trochu konkrétní úkol nebo téma (např. 'seminární práce', 'úklid pokoje', 'napsat e-mail', 'prezentace', 'učení na zkoušku').",
        "- POKUD je `hasConcreteTask` = false: v `steps` vraťte PRÁZDNÉ pole `[]`! V `reply` mile a zdvořile ve vykání odpovězte, že rádi pomůžete, a poproste, aby Vám uživatel napsal nebo řekl, o jaký konkrétní úkol jde, abyste věděli, na co navázat.",
        "- POKUD je `hasConcreteTask` = true: NIKDY rozhovor neukončujte (`readyForSummary`=false) a nepoužívejte fráze 'pojďme si rozvrhnout'. V `steps` vraťte PŘESNĚ 3 konkrétní mini-kroky rovnou k úkolu, v `reply` napište max 2 zdvořilé věty ve vykání a vyplňte `unclearOrHardest` (1 věta) + `ignoreFirst15Min` (2-3 věci, čemu se teď vyhnout).",
      ].join("\n");
    } else {
      stageInstruction = [
        "- NIKDY rozhovor sami neukončujte (`readyForSummary`=false) a NIKDY nepoužívejte fráze 'pojďme si rozvrhnout'.",
        "- `steps`: vraťte PŘESNĚ 3 navazující mini-kroky (každý s krátkým názvem a 1 stručnou větou `detail`).",
        "- `reply`: max 2 zdvořilé věty ve vykání.",
        "- `unclearOrHardest` (1 stručná věta) + `ignoreFirst15Min` (2-3 krátké věci, čemu se teď vyhnout).",
      ].join("\n");
    }

    const prompt = [
      hasStructure ? `Úkol:\n${taskStructure.slice(0, 4000)}` : "Úkol: v chatu.",
      "",
      "Rozhovor:",
      historyBlock,
      ...deliveredStepsBlock,
      "",
      stageInstruction,
    ].join("\n");

    const responseSchema = {
      type: Type.OBJECT,
      properties: {
        ...(needsTaskCheck
          ? {
              hasConcreteTask: {
                type: Type.BOOLEAN,
                description:
                  "true pouze pokud už uživatel uvedl konkrétní úkol nebo činnost; false pokud jen pozdravil nebo obecně požádal o pomoc bez zadání úkolu.",
              },
            }
          : {}),
        reply: {
          type: Type.STRING,
          description: "Max 2 stručné věty ve spisovném vykání.",
        },
        readyForSummary: {
          type: Type.BOOLEAN,
          description: forceSummary ? "true" : "false",
        },
        steps: {
          type: Type.ARRAY,
          description: forceSummary
            ? "Prázdné []."
            : needsTaskCheck
            ? "Prázdné [] pokud hasConcreteTask=false; přesně 3 konkrétní mini-kroky pokud hasConcreteTask=true."
            : hasTaskContext
            ? "Přesně 3 konkrétní navazující mini-kroky."
            : "Prázdné [].",
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING, description: "Max 8 slov." },
              detail: { type: Type.STRING, description: "1 stručná věta ve vykání." },
              estimatedMinutes: { type: Type.STRING, description: "Např. '5 min'." },
            },
            required: ["title", "detail", "estimatedMinutes"],
          },
        },
        ...(includeSummary
          ? {
              unclearOrHardest: {
                type: Type.STRING,
                description: "Co je teď nejtěžší / nejasné (1 věta).",
              },
              ignoreFirst15Min: {
                type: Type.ARRAY,
                description: "2-3 konkrétní věci, čemu se teď vyhnout.",
                items: { type: Type.STRING },
              },
              ...(forceSummary
                ? {
                    focusNow: {
                      type: Type.ARRAY,
                      description: "3 závěrečné kroky plánu.",
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          title: { type: Type.STRING },
                          detail: { type: Type.STRING },
                          estimatedMinutes: { type: Type.STRING },
                        },
                        required: ["title", "detail", "estimatedMinutes"],
                      },
                    },
                  }
                : {}),
            }
          : {}),
      },
      required: includeSummary
        ? forceSummary
          ? [
              "reply",
              "readyForSummary",
              "steps",
              "unclearOrHardest",
              "ignoreFirst15Min",
              "focusNow",
            ]
          : needsTaskCheck
          ? ["hasConcreteTask", "reply", "readyForSummary", "steps"]
          : [
              "reply",
              "readyForSummary",
              "steps",
              "unclearOrHardest",
              "ignoreFirst15Min",
            ]
        : ["reply", "readyForSummary", "steps"],
    };

    const runInterviewTurn = async (extraHint = "") => {
      const response = await generateStructuredJson(ai, {
        contents: extraHint ? `${prompt}\n\n${extraHint}` : prompt,
        systemInstruction:
          "Jste rychlý, zdvořilý český průvodce. Vždy VYKÁTE. Pokud uživatel ještě neuvedl žádný konkrétní úkol (jen pozdravil nebo požádal o pomoc), NEVYMÝŠLEJTE kroky a mile požádejte o upřesnění úkolu. Jakmile úkol znáte, bez meta-frází rovnou dáte 3 konkrétní mini-kroky + nejtěžší bod + čemu se vyhnout.",
        maxOutputTokens: forceSummary ? 1000 : 850,
        fastThinkingLevel: ThinkingLevel.MINIMAL,
        responseSchema,
      });

      return safeParseJson<{
        hasConcreteTask?: boolean;
        reply?: string;
        readyForSummary?: boolean;
        steps?: Array<{
          title?: string;
          detail?: string;
          estimatedMinutes?: string;
        }>;
        unclearOrHardest?: string;
        ignoreFirst15Min?: string[];
        focusNow?: Array<{
          title?: string;
          detail?: string;
          estimatedMinutes?: string;
        }>;
      }>(response.text);
    };

    const normalizeSteps = (
      raw?: Array<{
        title?: string;
        detail?: string;
        estimatedMinutes?: string;
      }>
    ) =>
      Array.isArray(raw)
        ? raw
            .filter(
              (s) => s && typeof s.title === "string" && s.title.trim().length > 0
            )
            .slice(0, 3)
            .map((s) => ({
              title: s.title!.trim(),
              detail:
                typeof s.detail === "string" && s.detail.trim()
                  ? s.detail.trim()
                  : "Udělejte rovnou tento malý konkrétní krok bez zbytečného přemýšlení.",
              estimatedMinutes:
                typeof s.estimatedMinutes === "string" &&
                s.estimatedMinutes.trim()
                  ? s.estimatedMinutes.trim()
                  : "5 min",
            }))
        : [];

    let parsed = await runInterviewTurn();
    const awaitingConcreteTask =
      !forceSummary &&
      hasTaskContext &&
      !alreadyHasDeliveredSteps &&
      (deterministicNoTask || parsed.hasConcreteTask === false);

    let normalizedSteps =
      forceSummary || awaitingConcreteTask ? [] : normalizeSteps(parsed.steps);

    if (
      hasTaskContext &&
      !forceSummary &&
      !awaitingConcreteTask &&
      normalizedSteps.length === 0
    ) {
      parsed = await runInterviewTurn(
        "POZOR: Úkol je již zadaný — vraťte `hasConcreteTask`=true a v poli `steps` VŽDY 3 konkrétní mini-kroky k tomuto úkolu."
      );
      if (parsed.hasConcreteTask !== false || alreadyHasDeliveredSteps) {
        normalizedSteps = normalizeSteps(parsed.steps);
      }
    }

    if (
      hasTaskContext &&
      !forceSummary &&
      !awaitingConcreteTask &&
      normalizedSteps.length > 0
    ) {
      while (normalizedSteps.length < 3) {
        const idx = normalizedSteps.length + 1;
        normalizedSteps.push({
          title: `Uložte a zkontrolujte dosavadní posun (${idx}. krok)`,
          detail:
            "Krátce si projděte to, co už máte hotové, uložte změny a označte si bod, na který navážete dál.",
          estimatedMinutes: "3 min",
        });
      }
    }

    const ready = forceSummary;
    const reply = awaitingConcreteTask
      ? (typeof parsed.reply === "string" && parsed.reply.trim()) ||
        "Ano, určitě Vám rád pomohu! Napište mi prosím nebo řekněte, o jaký konkrétní úkol jde, abych věděl, na co navázat."
      : (typeof parsed.reply === "string" && parsed.reply.trim()) ||
        (ready
          ? "Děkuji za spolupráci, zde je souhrn toho nejdůležitějšího."
          : hasTaskContext
          ? "Připravil jsem pro Vás další konkrétní mini-kroky rovnou k provedení níže. Jakým bodem teď začnete?"
          : "Dobrý den, napište mi prosím nebo řekněte, na jakém úkolu pracujete, a rovnou Vám dám první 3 konkrétní mini-kroky.");

    const rawFocusNow = normalizeSteps(parsed.focusNow);
    const rawIgnore = Array.isArray(parsed.ignoreFirst15Min)
      ? parsed.ignoreFirst15Min
          .filter(
            (item): item is string =>
              typeof item === "string" && item.trim().length > 0
          )
          .map((item) => item.trim())
      : [];

    const normalizedSummary =
      includeSummary && !awaitingConcreteTask
        ? {
            unclearOrHardest:
              (typeof parsed.unclearOrHardest === "string" &&
                parsed.unclearOrHardest.trim()) ||
              "Překonat počáteční zahlcení a držet se jen jednoho konkrétního malého úseku bez tlaku na dokonalost.",
            ignoreFirst15Min:
              rawIgnore.length > 0
                ? rawIgnore
                : [
                    "Finální vzhled, formátování a dokonalé formulace",
                    "Řešení celého úkolu najednou místo jednoho dílčího kroku",
                  ],
            focusNow:
              forceSummary && rawFocusNow.length > 0
                ? rawFocusNow
                : normalizedSteps.slice(0, 3),
          }
        : undefined;

    sendJson(res, 200, {
      reply,
      readyForSummary: ready,
      steps: normalizedSteps,
      summary: normalizedSummary,
    });
  } catch (error) {
    console.error("Error in /api/interview:", error);
    const mapped = mapGeminiError(error);
    sendJson(res, mapped.status, { error: mapped.message });
  }
}
