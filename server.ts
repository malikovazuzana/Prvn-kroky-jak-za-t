import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MODEL_NAME = "gemini-4-hydrogen";
const FAST_MODEL_NAME = "gemini-3.5-flash-lite";

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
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
  const apiKey = process.env.GEMINI_API_KEY;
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

function mapGeminiError(error: unknown): { status: number; message: string } {
  if (error instanceof Error && error.message === "MISSING_API_KEY") {
    return {
      status: 500,
      message:
        "Chybí nastavený GEMINI_API_KEY. Zkontrolujte prosím nastavení klíče v panelu Settings > Secrets.",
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
        "Přístup k AI modelu byl zamítnut. Ověřte prosím platnost klíče v panelu Settings > Secrets.",
    };
  }

  if (status === 429 || rawMessage.includes("RESOURCE_EXHAUSTED")) {
    return {
      status: 429,
      message:
        "Byl překročen limit požadavků AI služby. Zkuste to prosím za chvilku znovu.",
    };
  }

  if (status === 504 || rawMessage.includes("TIMEOUT") || rawMessage.includes("DEADLINE_EXCEEDED")) {
    return {
      status: 504,
      message:
        "AI odpověď trvala příliš dlouho. Zkuste to prosím znovu.",
    };
  }

  return {
    status: status >= 400 && status < 600 ? status : 500,
    message: "Nepodařilo se získat odpověď od AI. Zkuste to prosím znovu.",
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
    preferFastModel = false,
    fastThinkingLevel = ThinkingLevel.MINIMAL,
    primaryTimeoutMs = 4200,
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

  if (preferFastModel) {
    try {
      return await withTimeout(
        callModel(FAST_MODEL_NAME, fastThinkingLevel),
        8500,
        "PRIMARY_MODEL_TIMEOUT"
      );
    } catch (error) {
      if (!isTransientOrTimeoutError(error)) {
        throw error;
      }
      return await withTimeout(
        callModel(MODEL_NAME, ThinkingLevel.LOW),
        12000,
        "FALLBACK_MODEL_TIMEOUT"
      );
    }
  }

  try {
    return await withTimeout(
      callModel(MODEL_NAME, ThinkingLevel.LOW),
      primaryTimeoutMs,
      "PRIMARY_MODEL_TIMEOUT"
    );
  } catch (error) {
    if (!isTransientOrTimeoutError(error)) {
      throw error;
    }
    return await withTimeout(
      callModel(FAST_MODEL_NAME, fastThinkingLevel),
      9500,
      "FALLBACK_MODEL_TIMEOUT"
    );
  }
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

async function startServer(): Promise<void> {
  const app = express();
  app.set("trust proxy", 1);
  app.use(
    express.json({
      limit: "15mb",
      type: ["application/json", "text/plain", "application/*+json"],
    })
  );
  app.use((req, res, next) => {
    if (req.path.startsWith("/api/")) {
      const startedAt = Date.now();
      res.on("finish", () => {
        console.log(
          `[API] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${
            Date.now() - startedAt
          }ms)`
        );
      });
    }
    next();
  });
  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err) {
        const errObj = err as { type?: string; status?: number };
        if (errObj.type === "entity.too.large" || errObj.status === 413) {
          res.status(413).json({
            error: "Odeslaná nahrávka nebo text je příliš velký. Zkuste prosím kratší záznam.",
          });
          return;
        }
        if (err instanceof SyntaxError) {
          res.status(400).json({ error: "Neplatný formát požadavku." });
          return;
        }
        if (req.path.startsWith("/api/")) {
          res.status(500).json({
            error: "Došlo k chybě na serveru. Zkuste to prosím znovu.",
          });
          return;
        }
      }
      next(err);
    }
  );

  app.options("/api/*", (_req, res) => {
    res.sendStatus(204);
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.post("/api/steps", async (req, res) => {
    const body = (req.body || {}) as StepsRequestBody;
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
    const previousSteps = Array.isArray(body.previousSteps)
      ? body.previousSteps
          .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .slice(0, 12)
          .map((s) => s.trim().slice(0, 300))
      : [];

    if (!task) {
      res.status(400).json({ error: "Zadejte prosím úkol, se kterým chcete začít." });
      return;
    }

    try {
      const ai = getGeminiClient();

      const followUpSection =
        previousSteps.length > 0
          ? [
              "",
              "Uživatel už u tohoto úkolu má nebo udělal tyto předchozí kroky:",
              ...previousSteps.map((step, i) => `${i + 1}. ${step}`),
              "Navrhni PŘESNĚ 3 DALŠÍ navazující malé mikro-kroky, které se neopakují, plynule navazují na předchozí a posunou ho zase o kousek dál.",
            ]
          : [];

      const prompt = [
        `Uživatel odkládá nebo řeší tento konkrétní úkol / problém (může být pracovní, školní, osobní, technický, komunikační i úřední): "${task}".`,
        `Dostupný čas právě teď: ${availableTime || "neuvedeno"}.`,
        `Aktuální energie: ${energy || "střední"}.`,
        `Přesný důvod / překážka, proč mu to nejde nebo proč se mu nechce začít: "${obstacle || "neuvedeno"}".`,
        ...followUpSection,
        "",
        "Navrhněte PŘESNĚ 3 promyšlené, maximálně konkrétní a okamžitě proveditelné mini-kroky ve spisovné, slušné češtině.",
        "",
        "JAZYK A TÓN (ZÁVAZNÉ):",
        "- Používejte výhradně spisovnou, kultivovanou a zdvořilou češtinu se zdvořilým VYKÁNÍM (např. 'otevřete', 'napište', 'Vám', 'Vaše'). Nikdy netykejte a nepoužívejte hovorové výrazy.",
        "",
        "Jak přemýšlet nad jakýmkoliv zadáním a překážkou:",
        "1. DIAGNOSTIKA PŘEKÁŽKY — vždy vyřešte přímo ten konkrétní důvod, proč to nejde:",
        "   - 'Přijde mi to složité, nevím jak začít' / zahlcení: neplánujte celý projekt. Vyizolujte jeden miniaturní vstupní bod, který nevyžaduje žádné velké rozhodování (např. otevřít soubor a napsat 3 hrubé nadpisy nebo vypsat 3 fakta, která uživatel zná z hlavy).",
        "   - 'Chybí mi zdroje / osnova, nevím jak na to' / nejasné zadání: krok 1 musí sehnat konkrétní záchytný bod (najít 1 vzor/článek, zkopírovat body zadání do prázdného dokumentu nebo sepsat 2 přesné otázky tomu, kdo to zadal).",
        "   - 'Bojím se, že to nebude dobré' / perfekcionismus / stud: vědomě nastavte nízkou úvodní laťku — pracujte s pracovním nástřelem nebo konceptem, který se zatím neodesílá.",
        "   - 'Jsem unavený/á' / nízká energie / nechuť / nuda: udělejte první krok čistě mechanický a snadný (jen otevřít okno/dokument, přichystat podklad, vybrat 1 jednoduchou drobnost).",
        "   - JAKÝKOLIV VLASTNÍ DŮVOD (např. strach z konfliktu, nepříjemný telefonát/e-mail, technický problém, chybějící odpověď od kolegy, nepořádek v podkladech, únava, termínový stres): vymyslete praktický a ohleduplný první krok přesně na tento problém.",
        "",
        "2. STAVBA 3 MINI-KROKŮ (postupná rampa):",
        "   - Krok 1 (Start do 15 sekund — minimální odpor): nejmenší možný fyzický nebo digitální pohyb přímo v daném nástroji/situaci (1–3 min).",
        "   - Krok 2 (Hmatatelný posun): plynule naváže na Krok 1 a udělá první malý, ale reálný kus práce přizpůsobený energii uživatele.",
        "   - Krok 3 (Čistý mini-výsledek): uzavře tento časový blok něčím viditelným (uložený základ, napsané 3 odrážky, připravený koncept, odeslaný dotaz, jasný záchytný bod pro pokračování).",
        "",
        "3. PRAVIDLA KVALITY:",
        "   - Každý krok musí obsahovat konkrétní slova a realitu uživatelova úkolu (název dokumentu, tabulky, prezentace, kapitoly, e-mailu, telefonu, formuláře apod.).",
        "   - ZÁKAZ obecných frází typu 'rozdělte si úkol', 'udělejte si plán', 'zamyslete se nad tím', 'připravte si vše potřebné'.",
        "   - Součet odhadovaných časů všech 3 kroků musí rozumně sedět do zadaného dostupného času.",
        "   - V `encouragement` napište jednu slušnou, spisovnou, věcnou a povzbudivou větu ve vykání, proč to s těmito 3 kroky půjde.",
      ].join("\n");

      const response = await generateStructuredJson(ai, {
        contents: prompt,
        systemInstruction:
          "Jste špičkový český průvodce pro překonávání prokrastinace a rozjezd pracovních, studijních i osobních úkolů. Komunikujete vždy spisovně, slušně a s úctou — zásadně uživateli VYKÁTE. Vždy navrhnete přesně 3 promyšlené, konkrétní a okamžitě proveditelné mini-kroky.",
        preferFastModel: true,
        fastThinkingLevel: ThinkingLevel.LOW,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            encouragement: {
              type: Type.STRING,
              description:
                "Jedna krátká, spisovná, slušná a uklidňující věta v češtině (vykání) reagující na uživatelovu překážku (max 20 slov).",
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
                    description: "Odhadovaná délka kroku, např. '2 min' nebo '5 min'.",
                  },
                },
                required: ["title", "detail", "estimatedMinutes"],
              },
            },
          },
          required: ["encouragement", "steps"],
        },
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
      const steps = rawSteps
        .slice(0, 3)
        .map((step, idx) => ({
          title:
            typeof step?.title === "string" && step.title.trim()
              ? step.title.trim()
              : `Krok ${idx + 1}`,
          detail:
            typeof step?.detail === "string" && step.detail.trim()
              ? step.detail.trim()
              : "Začněte tím nejmenším konkrétním pohybem bez odkládání.",
          estimatedMinutes:
            typeof step?.estimatedMinutes === "string" &&
            step.estimatedMinutes.trim()
              ? step.estimatedMinutes.trim()
              : "5 min",
        }));

      if (steps.length !== 3) {
        res.status(502).json({
          error:
            "AI nevrátila očekávané 3 kroky. Zkuste prosím zadání upřesnit a spustit znovu.",
        });
        return;
      }

      res.json({
        encouragement:
          (typeof parsed.encouragement === "string" &&
            parsed.encouragement.trim()) ||
          "Stačí udělat jen ten první malý pohyb.",
        steps,
      });
    } catch (error) {
      console.error("Error in /api/steps:", error);
      const mapped = mapGeminiError(error);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  app.post("/api/day-check", async (req, res) => {
    const body = (req.body || {}) as DayCheckRequestBody;
    const tasksText =
      typeof body.tasksText === "string" ? body.tasksText.trim() : "";
    const capacity =
      typeof body.capacity === "string" ? body.capacity.trim() : "";

    if (!tasksText) {
      res.status(400).json({
        error: "Napište prosím alespoň jeden úkol nebo aktivitu ze svého dne.",
      });
      return;
    }

    try {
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
        fastThinkingLevel: ThinkingLevel.LOW,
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
                    description: "Orientační časový blok nebo část dne, např. '09:00–10:00' nebo 'Odpoledne (cca 30 min)'.",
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
                    description: "Orientační doporučení AI, zda to nechat na dnes nebo zvážit přesun.",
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
          required: [
            "workloadLevel",
            "overallVerdict",
            "schedule",
            "gentleTip",
          ],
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
        parsed.workloadLevel === "lehky" ||
        parsed.workloadLevel === "pretizeny"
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

      res.json({
        workloadLevel,
        overallVerdict:
          (typeof parsed.overallVerdict === "string" &&
            parsed.overallVerdict.trim()) ||
          "Den je rozvržený do bloků — konečné rozhodnutí, co dnes stihnete, je vždy na vás.",
        schedule,
        gentleTip:
          (typeof parsed.gentleTip === "string" && parsed.gentleTip.trim()) ||
          "Nechte si mezi bloky krátkou pauzu na vydechnutí.",
      });
    } catch (error) {
      console.error("Error in /api/day-check:", error);
      const mapped = mapGeminiError(error);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  app.post("/api/transcribe", async (req, res) => {
    const body = (req.body || {}) as TranscribeRequestBody;
    const rawBase64 =
      typeof body.audioBase64 === "string" ? body.audioBase64.trim() : "";
    const rawMime =
      typeof body.mimeType === "string"
        ? body.mimeType.split(";")[0].trim().toLowerCase()
        : "audio/webm";

    if (!rawBase64 || rawBase64.length > 7_000_000) {
      res.status(400).json({
        error: "Zvuková nahrávka je prázdná nebo příliš dlouhá.",
      });
      return;
    }

    const mimeType = ALLOWED_AUDIO_MIME_TYPES.has(rawMime)
      ? rawMime
      : "audio/webm";

    try {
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
          15000,
          "PRIMARY_MODEL_TIMEOUT"
        )
      );

      const text = (response.text ?? "").trim();
      res.json({ text });
    } catch (error) {
      console.error("Error in /api/transcribe:", error);
      const mapped = mapGeminiError(error);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  app.post("/api/tts", async (req, res) => {
    const body = (req.body || {}) as TtsRequestBody;
    const text = typeof body.text === "string" ? body.text.trim() : "";

    if (!text) {
      res.status(400).json({ error: "Chybí text pro přečtení." });
      return;
    }

    const safeText = text.slice(0, 1200);

    try {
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
          12000,
          "PRIMARY_MODEL_TIMEOUT"
        )
      );

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

      if (!base64Audio) {
        res.status(502).json({
          error: "Nepodařilo se vygenerovat hlasový výstup.",
        });
        return;
      }

      res.json({
        audioBase64: base64Audio,
        mimeType: "audio/wav",
      });
    } catch (error) {
      console.error("Error in /api/tts:", error);
      const mapped = mapGeminiError(error);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  app.post("/api/interview", async (req, res) => {
    const body = (req.body || {}) as InterviewRequestBody;
    const taskStructure =
      typeof body.taskStructure === "string" ? body.taskStructure.trim() : "";
    const forceSummary = Boolean(body.forceSummary);
    const messages = Array.isArray(body.messages)
      ? body.messages
          .filter(
            (m): m is { role: "user" | "assistant"; text: string } =>
              Boolean(m) &&
              (m.role === "user" || m.role === "assistant") &&
              typeof m.text === "string" &&
              m.text.trim().length > 0
          )
          .slice(-20)
          .map((m) => ({
            role: m.role,
            text: m.text.trim().slice(0, 1500),
          }))
      : [];

    const userTurnsCount = messages.filter((m) => m.role === "user").length;

    try {
      const ai = getGeminiClient();

      const hasStructure = taskStructure.length > 0;
      const historyBlock =
        messages.length > 0
          ? messages
              .map(
                (m) =>
                  `${m.role === "user" ? "Uživatel" : "AI průvodce"}: ${m.text}`
              )
              .join("\n")
          : hasStructure
          ? "(Rozhovor právě začíná — uživatel zadal strukturu úkolu.)"
          : "(Rozhovor právě začíná — uživatel zatím nic předem nevyplnil a chce začít mluvit rovnou.)";

      const stageInstruction = forceSummary
        ? "Uživatel chce nyní rozhovor vyhodnotit a vypsat finální přehled. Nastavte readyForSummary na true, napište krátké spisovné shrnutí ve vykání do reply (1–2 věty) a VŽDY vyplňte kompletní pole summary na základě rozhovoru i případné struktury."
        : userTurnsCount >= 3
        ? "Uživatel už odpověděl alespoň třikrát. Pokud už máte dost informací, nastavte readyForSummary na true, napište krátké spisovné uzavření ve vykání do reply a vyplňte kompletní pole summary. Pouze pokud je něco zásadního zcela nejasné, položte ještě jednu poslední krátkou zdvořilou otázku."
        : userTurnsCount === 0
        ? hasStructure
          ? "Rozhovor právě začíná. Zdvořile a spisovně pozdravte (bez tykání, např. 'Dobrý den'), krátce uznejte rozsah zadaného úkolu a položte JEDNU krátkou, cílenou otázku ve vykání (max 2 věty), co z té struktury uživateli připadá nyní nejvíce nejasné nebo nejtěžší. Nastavte readyForSummary na false."
          : "Rozhovor právě začíná a uživatel zatím žádné zadání dopředu nenapsal. Zdvořile ho přivítejte spisovnou češtinou ve vykání (1–2 krátké věty vhodné pro hlas) a zeptejte se, jaký úkol nyní odkládá a co mu na něm připadá nejtěžší nebo nejnejasnější. Nastavte readyForSummary na false."
        : "Navazujte zdvořile a spisovně ve vykání na poslední odpověď uživatele (max 2 krátké věty vhodné i pro čtení nahlas) a položte JEDNU krátkou cílenou otázku — např. co z toho je nejvíce nejasné/nejtěžší, co stačí udělat jen nahrubo na prvních 15 minut, nebo co lze nyní úplně vynechat. Pokud už z odpovědí jasně znáte, co je nejasné/nejtěžší, co vynechat i na co se zaměřit, nastavte readyForSummary na true a vyplňte summary.";

      const prompt = [
        hasStructure
          ? "Zadaný úkol nebo jeho struktura / části od uživatele:"
          : "Zadaný úkol nebo struktura předem: (uživatel pole nevyplnil, vše vysvětluje přímo v rozhovoru).",
        ...(hasStructure ? ["---", taskStructure.slice(0, 4000), "---"] : []),
        "",
        "Dosavadní průběh rozhovoru:",
        historyBlock,
        "",
        stageInstruction,
        "",
        "ZÁVAZNÁ JAZYKOVÁ PRAVIDLA: Komunikujte vždy spisovně, slušně a s VYKÁNÍM ('Vám', 'Vaše', 'můžete', 'zkuste'). Nikdy netykejte a nepoužívejte hovorové výrazy.",
        "",
        "Pravidla pro případ, že vyplňujete finální `summary`:",
        "1. `unclearOrHardest`: Jasně, spisovně a konkrétně shrňte, co je podle samotného uživatele (z jeho odpovědí) nyní nejnejasnější nebo nejtěžší.",
        "2. `ignoreFirst15Min`: Vypište 2 až 4 konkrétní části z uživatelova úkolu/rozhovoru, které doporučujete na prvních 15 minut úplně vynechat, aby se uživatel nezasekl.",
        "3. `focusNow`: Navrhněte 2 až 4 malé, konkrétní, okamžitě proveditelné kroky na teď (`title`, `detail`, `estimatedMinutes`), psané spisovně ve vykání nebo infinitivu, aby si je uživatel mohl jedním kliknutím poslat do To-do listu.",
      ].join("\n");

      const isSummaryTurn = forceSummary || userTurnsCount >= 3;
      const response = await generateStructuredJson(ai, {
        contents: prompt,
        systemInstruction:
          "Jste klidný, zdvořilý a věcný český průvodce rozhovorem pro rozjezd větších nebo nepřehledných úkolů. VŽDY mluvíte spisovně, slušně a s VYKÁNÍM (nikdy netykáte a nepoužíváte hovorové výrazy). Vyjadřujete se stručně (1–2 krátké věty), aby se Vaše otázky dobře četly i poslouchaly nahlas.",
        preferFastModel: true,
        fastThinkingLevel: isSummaryTurn
          ? ThinkingLevel.LOW
          : ThinkingLevel.MINIMAL,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            reply: {
              type: Type.STRING,
              description:
                "Krátká, přirozená reakce a jedna cílená otázka v češtině (nebo krátké uzavření, když je readyForSummary true).",
            },
            readyForSummary: {
              type: Type.BOOLEAN,
              description:
                "True, pokud už bylo z rozhovoru zjištěno dost pro jasné shrnutí a doporučení; jinak false.",
            },
            summary: {
              type: Type.OBJECT,
              description:
                "Vyplň vždy, když je readyForSummary true.",
              properties: {
                unclearOrHardest: {
                  type: Type.STRING,
                  description:
                    "Co je teď nejnejasnější nebo nejtěžší podle uživatele.",
                },
                ignoreFirst15Min: {
                  type: Type.ARRAY,
                  description:
                    "Konkrétní části úkolu, které AI doporučuje na prvních 15 minut ignorovat/vynechat.",
                  items: { type: Type.STRING },
                },
                focusNow: {
                  type: Type.ARRAY,
                  description:
                    "Konkrétní malé kroky, na které se teď zaměřit (lze poslat do To-do listu).",
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      title: {
                        type: Type.STRING,
                        description:
                          "Krátký akční název kroku pro To-do list (max 10 slov).",
                      },
                      detail: {
                        type: Type.STRING,
                        description:
                          "Krátké upřesnění v 1–2 větách, jak na tento krok hned teď.",
                      },
                      estimatedMinutes: {
                        type: Type.STRING,
                        description: "Např. '5 min' nebo '10 min'.",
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
          },
          required: ["reply", "readyForSummary"],
        },
      });

      const parsed = safeParseJson<{
        reply?: string;
        readyForSummary?: boolean;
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

      const ready = forceSummary ? true : Boolean(parsed.readyForSummary);
      const reply =
        (typeof parsed.reply === "string" && parsed.reply.trim()) ||
        (ready
          ? "Děkuji, zde je přehled toho, co je nyní klíčové a co můžete pro začátek vynechat."
          : "Co z toho Vám nyní připadá nejvíce nejasné nebo nejtěžší?");

      const normalizedSummary = ready
        ? {
            unclearOrHardest:
              (typeof parsed.summary?.unclearOrHardest === "string" &&
                parsed.summary.unclearOrHardest.trim()) ||
              "Uživatel potřebuje najít nejmenší jasný vstupní bod, od kterého se odpíchnout.",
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
                        : "Věnujte tomuto kroku jen pár soustředěných minut bez řešení zbytku.",
                    estimatedMinutes:
                      typeof step.estimatedMinutes === "string" &&
                      step.estimatedMinutes.trim()
                        ? step.estimatedMinutes.trim()
                        : "5 min",
                  }))
              : [],
          }
        : undefined;

      res.json({
        reply,
        readyForSummary: ready,
        summary: normalizedSummary,
      });
    } catch (error) {
      console.error("Error in /api/interview:", error);
      const mapped = mapGeminiError(error);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  app.all("/api/*", (_req, res) => {
    res.status(404).json({ error: "Požadovaná služba na serveru nebyla nalezena." });
  });

  const distDir = path.resolve(__dirname, "dist");
  const hasBuiltDist = fs.existsSync(path.join(distDir, "index.html"));

  if (process.env.NODE_ENV !== "production" || !hasBuiltDist) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server běží na http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
