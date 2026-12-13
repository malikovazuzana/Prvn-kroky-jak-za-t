import "dotenv/config";
import express from "express";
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
  if (error instanceof Error && error.message === "PRIMARY_MODEL_TIMEOUT") {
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
    msg.includes("high demand")
  );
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
      return await callModel(FAST_MODEL_NAME, fastThinkingLevel);
    } catch (error) {
      if (!isTransientOrTimeoutError(error)) {
        throw error;
      }
      return await callModel(MODEL_NAME, ThinkingLevel.LOW);
    }
  }

  let timerId: ReturnType<typeof setTimeout> | undefined;
  const primaryPromise = callModel(MODEL_NAME, ThinkingLevel.LOW);
  primaryPromise.catch(() => {});

  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timerId = setTimeout(
        () => reject(new Error("PRIMARY_MODEL_TIMEOUT")),
        primaryTimeoutMs
      );
    });
    return await Promise.race([primaryPromise, timeoutPromise]);
  } catch (error) {
    if (!isTransientOrTimeoutError(error)) {
      throw error;
    }
    return await callModel(FAST_MODEL_NAME, fastThinkingLevel);
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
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
  app.use(express.json({ limit: "8mb" }));
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err instanceof SyntaxError) {
        res.status(400).json({ error: "Neplatný formát požadavku." });
        return;
      }
      next(err);
    }
  );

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
        "Navrhni PŘESNĚ 3 mimořádně promyšlené, maximálně konkrétní a okamžitě proveditelné mini-kroky v češtině.",
        "",
        "Jak máš přemýšlet nad jakýmkoliv zadáním a překážkou:",
        "1. DIAGNOSTIKA PŘEKÁŽKY — vždy vyřeš přímo ten konkrétní důvod, proč to nejde:",
        "   - 'Přijde mi to složité, nevím jak začít' / zahlcení: neplánuj celý projekt. Vyizoluj jeden miniaturní vstupní bod, který nevyžaduje žádné velké rozhodování (např. otevřít soubor a napsat 3 hrubé nadpisy nebo vypsat 3 fakta, která už uživatel ví z hlavy).",
        "   - 'Chybí mi zdroje / osnova, nevím jak na to' / nejasné zadání: krok 1 musí sehnat konkrétní záchytný bod (najít 1 vzor/článek, zkopírovat body zadání do prázdného dokumentu nebo sepsat 2 přesné otázky tomu, kdo to zadal).",
        "   - 'Bojím se, že to nebude dobré' / perfekcionismus / stud: vědomě nastav nulovou laťku — pracuj s 'ošklivou nultou verzí', 'pracovním nástřelem pro nikoho' nebo 'konceptem, který se zatím neodesílá'.",
        "   - 'Jsem unavený/á' / nízká energie / nechuť / nuda: udělej první krok čistě mechanický a pasivní (jen otevřít okno/dokument, přichystat podklad, vybrat 1 snadnou drobnost bez přemýšlení).",
        "   - JAKÝKOLIV VLASTNÍ DŮVOD (např. strach z konfliktu, nepříjemný telefonát/e-mail, technický zásek, chybějící odpověď od kolegy, vztek, chaos v podkladech, bolest hlavy, moc lidí v kopii, termínový stres): vymysli chytrý psychologický i praktický obchvat přesně na tenhle problém (např. u nepříjemného hovoru napsat jen 3 odrážky na papírek, co chci říct; u technického problému zkopírovat přesnou chybu a vyzkoušet 1 nejjednodušší kontrolu; u čekání na kolegu poslat krátkou 2větnou zprávu a mezitím připravit kostru).",
        "",
        "2. STAVBA 3 MINI-KROKŮ (dokonalá postupná rampa):",
        "   - Krok 1 (Start do 15 sekund — téměř nulový odpor): nejmenší možný fyzický nebo digitální pohyb přímo v tom konkrétním nástroji/situaci (1–3 min).",
        "   - Krok 2 (Hmatatelný posun — jádro na rozhýbání): plynule naváže na Krok 1 a udělá první malý, ale reálný kus práce přizpůsobený energii uživatele.",
        "   - Krok 3 (Čistý mini-výsledek): uzavře tento časový blok něčím viditelným (uložený hrubý základ, napsané 3 odrážky, připravený koncept, odeslaný dotaz, jasný záchytný bod pro pokračování).",
        "",
        "3. PŘÍSNÁ PRAVIDLA KVALITY:",
        "   - Každý krok musí obsahovat konkrétní slova a realitu uživatelova úkolu (název dokumentu, tabulky, prezentace, kapitoly, e-mailu, telefonu, formuláře apod.).",
        "   - ZÁKAZ obecných frází typu 'rozděl si úkol', 'udělej si plán', 'zamysli se nad tím', 'připrav si vše potřebné', 'motivuj se'.",
        "   - Součet odhadovaných časů všech 3 kroků musí rozumně sedět do zadaného dostupného času.",
        "   - V `encouragement` napiš jednu lidskou, věcnou a trefnou větu bez klišé, která přesně pojmenuje, proč to s těmito 3 kroky půjde.",
      ].join("\n");

      const response = await generateStructuredJson(ai, {
        contents: prompt,
        systemInstruction:
          "Jsi špičkový český stratég pro překonávání prokrastinace a rozjezd jakýchkoliv pracovních, studijních i osobních úkolů. Dokážeš si poradit s každým typem problému i s jakýmkoliv vlastním důvodem, proč to nejde, a vždy navrhneš přesně 3 geniálně jednoduché, konkrétní a okamžitě spustitelné mini-kroky.",
        preferFastModel: false,
        fastThinkingLevel: ThinkingLevel.LOW,
        primaryTimeoutMs: 4200,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            encouragement: {
              type: Type.STRING,
              description:
                "Jedna krátká, věcná a uklidňující věta v češtině reagující na uživatelovu překážku (max 20 slov).",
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
                      "Krátký akční název mikro-kroku (začínající slovesem v infinitivu nebo rozkazovacím způsobu, max 10 slov).",
                  },
                  detail: {
                    type: Type.STRING,
                    description:
                      "Krátké upřesnění v 1–2 větách, jak přesně krok udělat bez zbytečného přemýšlení.",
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
        "Úkol pro AI: Rozvrhni tyto položky do přehledného, realistického denního rozvrhu (časové bloky / části dne s přestávkami) a pouze laskavě poraď. NEROZHODUJ za uživatele přísně, co nesmí dělat — uživatel si sám řekne, jestli to zvládne, ty mu jen zkusíš rozumně poradit a nabídnout variantu.",
        "1. Posuď orientační zátěž dne (lehky, primereny, pretizeny) a napiš přátelský komentář (overallVerdict), kde připomeneš, že konečné rozhodnutí je vždy na něm.",
        "2. Vytvoř navržené rozvržení dne (schedule): každou položku zařaď do konkrétní části dne nebo orientačního času (např. '09:00–10:00 · Dopoledne', '13:30–14:15 · Odpoledne', 'Večer v klidu'), přidej krátkou radu jak na to nebo proč v tento čas, a označ orientační doporučení AI (adviceType: 'doporucuji_dnes' nebo 'zvazit_odlozeni' pokud by to už mohlo být moc).",
        "3. Přidej krátkou laskavou radu na závěr (gentleTip), např. kde vložit pauzu nebo co pustit z hlavy, pokud to bude nad síly.",
      ].join("\n");

      const response = await generateStructuredJson(ai, {
        contents: prompt,
        systemInstruction:
          "Jsi podpůrný český plánovač dne. Rozvrhuješ uživatelův den do realistických časových bloků a jen jemně radíš, co může být náročné a jak to poskládat, přičemž finální rozhodnutí, zda to zvládne, vždy necháváš s respektem na uživateli.",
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
        })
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
                      "Svižný, přirozený a vstřícný český hlas v o něco rychlejším konverzačním tempu.",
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
        })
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
        ? "Uživatel chce nyní rozhovor vyhodnotit a vypsat finální přehled. Nastav readyForSummary na true, napiš krátké shrnutí do reply (1–2 věty) a VŽDY vyplň kompletní pole summary na základě rozhovoru i případné struktury."
        : userTurnsCount >= 3
        ? "Uživatel už odpověděl alespoň třikrát. Pokud už máš dost informací, nastav readyForSummary na true, napiš krátké uzavření do reply a vyplň kompletní pole summary. Pouze pokud je něco zásadního úplně nejasné, polož ještě jednu poslední krátkou otázku."
        : userTurnsCount === 0
        ? hasStructure
          ? "Rozhovor právě začíná. Pozdrav krátce, uznej rozsah zadaného úkolu/struktury a polož JEDNU krátkou, cílenou otázku (max 2 věty), co z té struktury uživateli připadá teď nejvíc nejasné nebo nejtěžší. Nastav readyForSummary na false."
          : "Rozhovor právě začíná a uživatel zatím žádné zadání dopředu nenapsal. Přivítej ho krátce a přirozeně (1–2 věty vhodné pro hlas) a zeptej se, co za úkol nebo věc teď odkládá a co mu na tom připadá nejtěžší nebo nejnejasnější. Nastav readyForSummary na false."
        : "Navazuj přirozeně na poslední odpověď uživatele (max 2–3 krátké věty vhodné i pro čtení nahlas) a polož JEDNU krátkou cílenou otázku — např. co z toho je nejvíc nejasné/nejtěžší, co stačí udělat jen nahrubo na prvních 15 minut, nebo co by se dalo teď úplně pustit z hlavy. Pokud už z odpovědí jasně znáš, co je nejasné/nejtěžší, co vynechat i na co se zaměřit, můžeš nastavit readyForSummary na true a vyplnit summary.";

      const prompt = [
        hasStructure
          ? "Zadaný úkol nebo jeho struktura / části od uživatele:"
          : "Zadaný úkol nebo struktura předem: (uživatel pole nevyplnil, vše vysvětluje přímo v rozhovoru).",
        ...(hasStructure ? ["---", taskStructure.slice(0, 4000), "---"] : []),
        "",
        "Dosavadní průběh mluveného rozhovoru:",
        historyBlock,
        "",
        stageInstruction,
        "",
        "Pravidla pro případ, že vyplňuješ finální `summary`:",
        "1. `unclearOrHardest`: Jasně a konkrétně shrň, co je podle samotného uživatele (z jeho odpovědí) teď nejnejasnější nebo nejtěžší.",
        "2. `ignoreFirst15Min`: Vypiš 2 až 4 konkrétní části z uživatelova úkolu/rozhovoru, které AI doporučuje na prvních 15 minut úplně ignorovat / vynechat, aby se uživatel nezasekl.",
        "3. `focusNow`: Navrhni 2 až 4 malé, konkrétní, okamžitě proveditelné kroky na teď (`title`, `detail`, `estimatedMinutes`), navázané přímo na úkol a rozhovor, aby si je uživatel mohl jedním kliknutím poslat do To-do listu.",
      ].join("\n");

      const isSummaryTurn = forceSummary || userTurnsCount >= 3;
      const response = await generateStructuredJson(ai, {
        contents: prompt,
        systemInstruction:
          "Jsi klidný, lidský a konkrétní český průvodce mluveným rozhovorem pro rozjezd větších nebo nepřehledných úkolů. Mluvíš přirozeně, svižně a stručně (1–2 krátké věty), aby se tvé otázky rychle četly i poslouchaly nahlas.",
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
          ? "Díky, tady je přehled toho, co je teď klíčové a co můžete na začátek pustit."
          : "Co z toho vám teď připadá nejvíc nejasné nebo nejtěžší?");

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

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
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
