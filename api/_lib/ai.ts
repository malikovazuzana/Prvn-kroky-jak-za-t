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

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("MISSING_API_KEY");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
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
    rawMessage.includes("RESOURCE_EXHAUSTED") ||
    status === 504 ||
    rawMessage.includes("TIMEOUT") ||
    rawMessage.includes("DEADLINE_EXCEEDED")
  ) {
    return {
      status: 503,
      message:
        "AI služba je právě chvilkově vytížená. Klikněte prosím znovu — Váš rozpracovaný postup zůstává připravený.",
    };
  }

  return {
    status: status >= 400 && status < 600 ? status : 500,
    message:
      "Nepodařilo se právě dokončit spojení s AI. Klikněte prosím znovu — Váš postup zůstává uložený.",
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
  try {
    return await fn();
  } catch (error) {
    if (!isTransientOrTimeoutError(error)) {
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
    return await fn();
  }
}

async function generateStructuredJson(
  ai: GoogleGenAI,
  options: {
    contents: string;
    systemInstruction: string;
    responseSchema: Record<string, unknown>;
    preferFastModel?: boolean;
    fastThinkingLevel?: ThinkingLevel;
    primaryTimeoutMs?: number;
  }
) {
  const {
    contents,
    systemInstruction,
    responseSchema,
    preferFastModel = true,
    fastThinkingLevel = ThinkingLevel.MINIMAL,
    primaryTimeoutMs = 25000,
  } = options;

  const callModel = (model: string, thinkingLevel: ThinkingLevel) =>
    ai.models.generateContent({
      model,
      contents,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel },
        responseMimeType: "application/json",
        responseSchema,
      },
    });

  // Note: ThinkingLevel.MINIMAL is only valid on gemini-3.5-flash-lite; gemini-4-hydrogen requires LOW or higher.
  const attempts: Array<{
    model: string;
    thinking: ThinkingLevel;
    timeoutMs: number;
    delayMs: number;
  }> = preferFastModel
    ? [
        {
          model: FAST_MODEL_NAME,
          thinking: fastThinkingLevel,
          timeoutMs: primaryTimeoutMs,
          delayMs: 0,
        },
        {
          model: MODEL_NAME,
          thinking: ThinkingLevel.LOW,
          timeoutMs: 25000,
          delayMs: 350,
        },
        {
          model: FAST_MODEL_NAME,
          thinking: ThinkingLevel.LOW,
          timeoutMs: 25000,
          delayMs: 900,
        },
        {
          model: MODEL_NAME,
          thinking: ThinkingLevel.LOW,
          timeoutMs: 25000,
          delayMs: 1600,
        },
        {
          model: FAST_MODEL_NAME,
          thinking: ThinkingLevel.MINIMAL,
          timeoutMs: 25000,
          delayMs: 2400,
        },
      ]
    : [
        {
          model: MODEL_NAME,
          thinking: ThinkingLevel.LOW,
          timeoutMs: primaryTimeoutMs,
          delayMs: 0,
        },
        {
          model: FAST_MODEL_NAME,
          thinking: fastThinkingLevel,
          timeoutMs: 25000,
          delayMs: 350,
        },
        {
          model: MODEL_NAME,
          thinking: ThinkingLevel.LOW,
          timeoutMs: 25000,
          delayMs: 1100,
        },
        {
          model: FAST_MODEL_NAME,
          thinking: ThinkingLevel.LOW,
          timeoutMs: 25000,
          delayMs: 2000,
        },
      ];

  let lastError: unknown;
  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    if (attempt.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, attempt.delayMs));
    }
    try {
      return await withTimeout(
        callModel(attempt.model, attempt.thinking),
        attempt.timeoutMs,
        i === 0 ? "PRIMARY_MODEL_TIMEOUT" : "FALLBACK_MODEL_TIMEOUT"
      );
    } catch (error) {
      lastError = error;
      if (!isTransientOrTimeoutError(error)) {
        throw error;
      }
    }
  }
  throw lastError;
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
      `Uživatel odkládá nebo řeší tento konkrétní úkol / problém (může být pracovní, školní, osobní, technický, komunikační i úřední): "${task}".`,
      isFollowUp
        ? `Úvodní blok pro start byl: ${availableTime || "neuvedeno"} (nyní už ale pokračujeme dalšími koly bez ohledu na vypršení původního času).`
        : `Dostupný čas pro tento první blok: ${availableTime || "neuvedeno"}.`,
      `Aktuální energie: ${energy || "střední"}.`,
      `Přesný důvod / překážka, proč to jde obtížně nebo proč se do toho nechce: "${obstacle || "neuvedeno"}".`,
      ...followUpSection,
      "",
      "Navrhněte PŘESNĚ 3 promyšlené, maximálně konkrétní a okamžitě proveditelné mini-kroky ve spisovné, slušné češtině.",
      "",
      "JAZYK A TÓN (ZÁVAZNÉ):",
      "- Používejte výhradně spisovnou, kultivovanou a zdvořilou češtinu se zdvořilým VYKÁNÍM (např. 'otevřete', 'napište', 'Vám', 'Vaše'). Nikdy netykejte a nepoužívejte hovorové výrazy.",
      "",
      "Jak přemýšlet nad jakýmkoliv zadáním a překážkou:",
      "1. DIAGNOSTIKA PŘEKÁŽKY — vždy vyřešte přímo ten konkrétní důvod, proč to nejde:",
      "   - 'Přijde mi to složité, nevím jak začít' / zahlcení: neplánujte celý projekt abstraktně. Vyizolujte miniaturní vstupní nebo navazující bod, který nevyžaduje žádné velké rozhodování.",
      "   - 'Chybí mi zdroje / osnova, nevím jak na to' / nejasné zadání: zajistěte konkrétní záchytný bod (najít 1 vzor/článek, zkopírovat body zadání nebo sepsat 2 přesné otázky).",
      "   - 'Bojím se, že to nebude dobré' / perfekcionismus / stud: vědomě držte nízkou laťku — pracujte s pracovním konceptem, který se postupně vylepšuje až v dalších kolech.",
      "   - 'Jsem unavený/á' / nízká energie / nechuť / nuda: držte kroky mechanické, krátké a snadno splnitelné.",
      "   - JAKÝKOLIV VLASTNÍ DŮVOD: vymyslete praktický a ohleduplný další krok přesně na tento problém.",
      "",
      "2. STAVBA 3 MINI-KROKŮ:",
      isFollowUp
        ? [
            "   - Krok 1: Okamžité navázání tam, kde skončil poslední krok (1 konkrétní dílčí výstup).",
            "   - Krok 2: Posun hlavní části úkolu zase o krok dál směrem k cíli.",
            "   - Krok 3: Ucelený mezivýsledek tohoto kola (nebo pokud už je úkol téměř hotový, konkrétní finální kontrola, úprava či dokončení/odeslání).",
          ].join("\n")
        : [
            "   - Krok 1 (Start do 15 sekund — minimální odpor): nejmenší možný fyzický nebo digitální pohyb přímo v daném nástroji/situaci (1–3 min).",
            "   - Krok 2 (Hmatatelný posun): plynule naváže na Krok 1 a udělá první malý, ale reálný kus práce přizpůsobený energii uživatele.",
            "   - Krok 3 (Čistý mini-výsledek): uzavře tento první blok něčím viditelným (uložený základ, napsané 3 odrážky, připravený koncept, jasný záchytný bod pro další kolo).",
          ].join("\n"),
      "",
      "3. PRAVIDLA KVALITY:",
      "   - Každý krok musí obsahovat konkrétní slova a realitu uživatelova úkolu (název dokumentu, tabulky, prezentace, kapitoly, e-mailu, telefonu, formuláře apod.).",
      "   - ZÁKAZ obecných frází typu 'rozdělte si úkol', 'udělejte si plán', 'zamyslete se nad tím', 'připravte si vše potřebné'.",
      isFollowUp
        ? "   - Každý ze 3 kroků musí být praktický mini-krok na 2–10 min, aby šlo plynule pokračovat až do konce úkolu."
        : "   - Součet odhadovaných časů všech 3 kroků pro první blok by měl zhruba respektovat zadaný úvodní dostupný čas (pokud je to realistické).",
      "   - V `encouragement` napište jednu slušnou, spisovnou, věcnou a povzbudivou větu ve vykání.",
    ].join("\n");

    const schema = {
      type: Type.OBJECT,
      properties: {
        encouragement: {
          type: Type.STRING,
          description:
            "Jedna krátká, spisovná, slušná a povzbudivá věta v češtině (vykání) (max 22 slov).",
        },
        steps: {
          type: Type.ARRAY,
          description: "Přesně 3 malé konkrétní mikro-kroky.",
          items: {
            type: Type.OBJECT,
            properties: {
              title: {
                type: Type.STRING,
                description:
                  "Krátký spisovný akční název mikro-kroku ve vykání nebo infinitivu (max 10 slov).",
              },
              detail: {
                type: Type.STRING,
                description:
                  "Krátké spisovné upřesnění v 1–2 větách ve vykání, jak přesně krok udělat.",
              },
              estimatedMinutes: {
                type: Type.STRING,
                description: "Odhadovaná délka kroku, např. '3 min' nebo '5 min'.",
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
          "Jste špičkový český průvodce pro překonávání prokrastinace a postupné dokončování pracovních, studijních i osobních úkolů krok za krokem. Komunikujete vždy spisovně, slušně a s úctou — zásadně uživateli VYKÁTE. Vždy navrhnete přesně 3 promyšlené, konkrétní a okamžitě proveditelné mini-kroky.",
        preferFastModel: true,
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
    if (resultData.steps.length < 3) {
      resultData = await runStepsGeneration(
        "POZOR: Vraťte v poli `steps` VŽDY přesně 3 položky (ani méně, ani více)."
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
      typeof body.tasksText === "string" ? body.tasksText.trim().slice(0, 4000) : "";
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
      "Uživatel si sepsal vše, co má v plánu na dnešní den:",
      "---",
      tasksText,
      "---",
      `Jak se dnes cítí / jaká je jeho kapacita dne: ${capacity || "běžný den"}.`,
      "",
      "Úkol pro AI: Rozvrhněte tyto položky do přehledného, realistického denního rozvrhu (časové bloky / části dne s přestávkami) a zdvořile, spisovně poraďte. Vždy uživateli VYKEJTE a nikdy nerozhodujte přísně za něj — konečné rozhodnutí si vždy udělá sám.",
      "1. Posuďte orientační zátěž dne (lehky, primereny, pretizeny) a napište zdvořilý spisovný komentář (overallVerdict), kde připomenete, že konečné rozhodnutí je vždy na uživateli.",
      "2. Vytvořte navržené rozvržení dne (schedule): každou položku zařaďte do konkrétní části dne nebo orientačního času (např. '09:00–10:00 · Dopoledne', '13:30–14:15 · Odpoledne', 'Večer v klidu'), přidejte krátkou spisovnou radu ve vykání a označte orientační doporučení AI (adviceType: 'doporucuji_dnes' nebo 'zvazit_odlozeni').",
      "3. Přidejte krátkou zdvořilou radu na závěr (gentleTip) ve vykání.",
    ].join("\n");

    const response = await generateStructuredJson(ai, {
      contents: prompt,
      systemInstruction:
        "Jste podpůrný český plánovač dne. Rozvrhujete uživatelův den do realistických časových bloků a vždy komunikujete spisovnou, slušnou češtinou s zdvořilým VYKÁNÍM (nikdy netykejte). Finální rozhodnutí vždy necháváte s respektem na uživateli.",
      preferFastModel: true,
      fastThinkingLevel: ThinkingLevel.MINIMAL,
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
              "Krátká, přátelská rada ke dni ve 2–3 větách (AI jen radí, rozhodnutí je na uživateli).",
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
                  description: "Krátká rada, proč ho dát sem nebo na co si dát pozor.",
                },
                adviceType: {
                  type: Type.STRING,
                  enum: ["doporucuji_dnes", "zvazit_odlozeni"],
                  description:
                    "Orientační doporučení AI, zda to nechat na dnes nebo zvážit přesun.",
                },
              },
              required: ["timeSlot", "task", "advice", "adviceType"],
            },
          },
          gentleTip: {
            type: Type.STRING,
            description: "Jedna praktická, laskavá rada na závěr pro dnešní den.",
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
      typeof body.taskStructure === "string" ? body.taskStructure.trim() : "";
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
      allMessages.length > 40
        ? [
            ...allMessages.slice(0, 4),
            {
              role: "assistant" as const,
              text: `[Dřívější část rozhovoru (${allMessages.length - 36} zpráv) již proběhla — pokračujeme plynule dál.]`,
            },
            ...allMessages.slice(-32),
          ]
        : allMessages;

    const allDeliveredSteps = Array.isArray(body.deliveredSteps)
      ? body.deliveredSteps
          .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .map((s) => s.trim().slice(0, 220))
      : [];

    const deliveredSteps =
      allDeliveredSteps.length > 80
        ? [
            ...allDeliveredSteps.slice(0, 12),
            `... (${allDeliveredSteps.length - 62} předchozích mini-kroků už splněno) ...`,
            ...allDeliveredSteps.slice(-50),
          ]
        : allDeliveredSteps;

    const userTurnsCount = allMessages.filter((m) => m.role === "user").length;
    const hasStructure = taskStructure.length > 0;
    const hasTaskContext = hasStructure || userTurnsCount > 0;

    const ai = getGeminiClient();

    const historyBlock =
      messages.length > 0
        ? messages
            .map(
              (m) =>
                `${m.role === "user" ? "Uživatel" : "AI průvodce"}: ${m.text}`
            )
            .join("\n")
        : hasStructure
        ? "(Rozhovor právě začíná — uživatel zadal zadání/strukturu úkolu.)"
        : "(Rozhovor právě začíná — uživatel zatím nic nevyplnil.)";

    const deliveredStepsBlock =
      deliveredSteps.length > 0
        ? [
            "",
            `Již dříve navržené mini-kroky v tomto rozhovoru (celkem ${allDeliveredSteps.length} — NIKDY je neopakujte, pokračujte od nich dál k dokončení úkolu):`,
            ...deliveredSteps.map((s, i) => `${i + 1}. ${s}`),
          ]
        : [];

    let stageInstruction: string;
    if (forceSummary) {
      stageInstruction =
        "Uživatel se rozhodl rozhovor nyní ukončit a shrnout. Nastavte `readyForSummary` na true, napište krátké spisovné shrnutí ve vykání do `reply` (1–2 věty), pole `steps` nechte prázdné `[]` a VŽDY vyplňte kompletní pole `summary` na základě rozhovoru i zadání.";
    } else if (!hasTaskContext) {
      stageInstruction =
        "Uživatel zatím neuvedl žádný úkol ani zprávu. Zdvořile a spisovně ho pozdravte ve vykání (1 krátká věta vhodná i pro hlas) a zeptejte se, na jakém úkolu chce teď pracovat, abyste mu hned dal/a první 3 konkrétní mini-kroky. Nastavte `readyForSummary` na false a `steps` na `[]`.";
    } else {
      stageInstruction = [
        "ZÁVAZNÝ REŽIM KONTINUÁLNÍ POMOCI (DOKUD TO UŽIVATEL SÁM NEUKONČÍ):",
        "- Rozhovor NIKDY sami neukončujte! Pole `readyForSummary` musí být VŽDY `false` (uživatel bude chtít dostávat další a další mini-kroky tak dlouho, dokud neklikne na tlačítko ukončení nebo dokud nedokončí celý úkol).",
        "- ZÁKAZ META-FRÁZÍ: NIKDY nepište 'Pojďme si rozvrhnout kroky', 'Můžeme si to rozdělit', 'Naplánujeme si postup', 'Řekněte mi co potřebujete a já Vám pomůžu' ani žádné obecné sliby! Místo povídání o tom, že si něco naplánujete, ROVNOU ty konkrétní mini-kroky VYTVOŘTE A DEJTE.",
        "- V poli `steps` VŽDY vraťte PŘESNĚ 3 okamžitě proveditelné, konkrétní mini-kroky/mini-úkoly, které plynule navazují na uživatelův úkol i předchozí kroky (nikdy neopakujte už předané kroky) a posouvají uživatele viditelně dál směrem k úplnému dokončení úkolu.",
        "- Do pole `reply` napište přirozenou, zdvořilou reakci ve spisovné češtině (VYKÁNÍ, max 2–3 stručné věty vhodné i pro rychlé přečtení nahlas): rovněž bez meta-řečí rovnou pojmenujte, co konkrétně teď udělat jako první pohyb z těchto 3 kroků, a na konci položte jednu krátkou návaznou otázku (např. jak se daří, co je případně nejasné nebo zda chce pokračovat na další část).",
      ].join("\n");
    }

    const prompt = [
      hasStructure
        ? "Zadaný úkol nebo jeho struktura / části od uživatele:"
        : "Zadaný úkol předem: (uživatel jej uvádí v chatu).",
      ...(hasStructure ? ["---", taskStructure.slice(0, 4000), "---"] : []),
      "",
      "Dosavadní průběh rozhovoru:",
      historyBlock,
      ...deliveredStepsBlock,
      "",
      stageInstruction,
      "",
      "ZÁVAZNÁ JAZYKOVÁ PRAVIDLA:",
      "- Komunikujte vždy spisovně, slušně a s VYKÁNÍM ('Vám', 'Vaše', 'můžete', 'zkuste', 'otevřete') a o sobě mluvte jednotně v 1. osobě jednotného čísla (např. 'pomohu Vám', 'připravil jsem'). Nikdy netykejte a nepoužívejte hovorové výrazy.",
      ...(forceSummary
        ? [
            "",
            "Pravidla pro finální `summary`:",
            "1. `unclearOrHardest`: Jasně a konkrétně shrňte, co bylo pro uživatele nejnáročnější.",
            "2. `ignoreFirst15Min`: 2 až 4 věci, které může bez obav zatím pustit z hlavy.",
            "3. `focusNow`: 2 až 4 konkrétní další kroky do To-do listu (`title`, `detail`, `estimatedMinutes`).",
          ]
        : []),
    ].join("\n");

    const responseSchema = {
      type: Type.OBJECT,
      properties: {
        reply: {
          type: Type.STRING,
          description:
            "Stručná, zdvořilá odpověď ve spisovném vykání (max 2–3 krátké věty). Bez frází 'pojďme si rozvrhnout' — rovnou uveďte konkrétní akce nebo krátkou otázku.",
        },
        readyForSummary: {
          type: Type.BOOLEAN,
          description: forceSummary
            ? "Musí být true."
            : "Musí být VŽDY false, dokud rozhovor neukončí sám uživatel.",
        },
        steps: {
          type: Type.ARRAY,
          description: forceSummary
            ? "Nechte prázdné []."
            : hasTaskContext
            ? "Přesně 3 konkrétní navazující mini-kroky/mini-úkoly rovnou k provedení (neopakovat předchozí)."
            : "Prázdné pole [], dokud uživatel neuvede úkol.",
          items: {
            type: Type.OBJECT,
            properties: {
              title: {
                type: Type.STRING,
                description:
                  "Krátký konkrétní akční název mini-kroku (max 10 slov).",
              },
              detail: {
                type: Type.STRING,
                description:
                  "Krátké spisovné upřesnění v 1–2 větách ve vykání, jak přesně krok udělat.",
              },
              estimatedMinutes: {
                type: Type.STRING,
                description: "Např. '3 min' nebo '5 min'.",
              },
            },
            required: ["title", "detail", "estimatedMinutes"],
          },
        },
        ...(forceSummary
          ? {
              summary: {
                type: Type.OBJECT,
                description: "Kompletní závěrečné shrnutí rozhovoru.",
                properties: {
                  unclearOrHardest: {
                    type: Type.STRING,
                    description: "Co bylo teď nejnejasnější nebo nejtěžší.",
                  },
                  ignoreFirst15Min: {
                    type: Type.ARRAY,
                    description: "Části, které lze zatím vynechat.",
                    items: { type: Type.STRING },
                  },
                  focusNow: {
                    type: Type.ARRAY,
                    description: "Konkrétní malé kroky do To-do listu.",
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        title: {
                          type: Type.STRING,
                          description: "Krátký akční název kroku pro To-do list.",
                        },
                        detail: {
                          type: Type.STRING,
                          description: "Krátké upřesnění v 1–2 větách.",
                        },
                        estimatedMinutes: {
                          type: Type.STRING,
                          description: "Např. '5 min'.",
                        },
                      },
                      required: ["title", "detail", "estimatedMinutes"],
                    },
                  },
                },
                required: [
                  "unclearOrHardest",
                  "ignoreFirst15Min",
                  "focusNow",
                ],
              },
            }
          : {}),
      },
      required: forceSummary
        ? ["reply", "readyForSummary", "summary"]
        : ["reply", "readyForSummary", "steps"],
    };

    const runInterviewTurn = async (extraHint = "") => {
      const response = await generateStructuredJson(ai, {
        contents: extraHint ? `${prompt}\n\n${extraHint}` : prompt,
        systemInstruction:
          "Jste klidný, zdvořilý a maximálně praktický český průvodce rozhovorem. VŽDY mluvíte spisovně, slušně a s VYKÁNÍM (v 1. osobě jednotného čísla: 'pomohu Vám'). NIKDY neříkáte 'pojďme si rozvrhnout kroky' ani rozhovor sami neukončujete — v každé odpovědi k úkolu ROVNOU dodáte 3 konkrétní navazující mini-kroky směrem k dokončení úkolu a přátelsky konverzaci udržujete bez jakéhokoli limitu kol, dokud ji neukončí sám uživatel.",
        preferFastModel: true,
        fastThinkingLevel: ThinkingLevel.MINIMAL,
        responseSchema,
      });

      return safeParseJson<{
        reply?: string;
        readyForSummary?: boolean;
        steps?: Array<{
          title?: string;
          detail?: string;
          estimatedMinutes?: string;
        }>;
        summary?: {
          unclearOrHardest?: string;
          ignoreFirst15Min?: string[];
          focusNow?: Array<{
            title?: string;
            detail?: string;
            estimatedMinutes?: string;
          }>;
        };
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
    let normalizedSteps = forceSummary ? [] : normalizeSteps(parsed.steps);

    if (hasTaskContext && !forceSummary && normalizedSteps.length < 3) {
      parsed = await runInterviewTurn(
        "POZOR: Vraťte v poli `steps` VŽDY přesně 3 konkrétní, okamžitě proveditelné mini-kroky k tomuto úkolu."
      );
      normalizedSteps = normalizeSteps(parsed.steps);
    }

    if (hasTaskContext && !forceSummary && normalizedSteps.length > 0) {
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
    const reply =
      (typeof parsed.reply === "string" && parsed.reply.trim()) ||
      (ready
        ? "Děkuji za spolupráci, zde je souhrn toho nejdůležitějšího."
        : hasTaskContext
        ? "Připravil jsem pro Vás další konkrétní mini-kroky rovnou k provedení níže. Jakým bodem teď začnete?"
        : "Dobrý den, napište mi prosím nebo řekněte, na jakém úkolu pracujete, a rovnou Vám dám první 3 konkrétní mini-kroky.");

    const normalizedSummary = ready
      ? {
          unclearOrHardest:
            (typeof parsed.summary?.unclearOrHardest === "string" &&
              parsed.summary.unclearOrHardest.trim()) ||
            "Potřeba rozdělit úkol na menší konkrétní kroky bez tlaku na dokonalost.",
          ignoreFirst15Min: Array.isArray(parsed.summary?.ignoreFirst15Min)
            ? parsed.summary.ignoreFirst15Min
                .filter(
                  (item): item is string =>
                    typeof item === "string" && item.trim().length > 0
                )
                .map((item) => item.trim())
            : ["Finální ladění detailů a formátování"],
          focusNow: Array.isArray(parsed.summary?.focusNow)
            ? parsed.summary.focusNow
                .filter(
                  (step) =>
                    step &&
                    typeof step.title === "string" &&
                    step.title.trim().length > 0
                )
                .map((step) => ({
                  title: step.title!.trim(),
                  detail:
                    typeof step.detail === "string" && step.detail.trim()
                      ? step.detail.trim()
                      : "Věnujte tomuto kroku jen pár soustředěných minut.",
                  estimatedMinutes:
                    typeof step.estimatedMinutes === "string" &&
                    step.estimatedMinutes.trim()
                      ? step.estimatedMinutes.trim()
                      : "5 min",
                }))
            : [],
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
