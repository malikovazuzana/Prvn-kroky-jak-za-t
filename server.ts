import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  handleDayCheck,
  handleHealth,
  handleInterview,
  handleSteps,
  handleTranscribe,
  handleTts,
  type ApiRequest,
  type ApiResponse,
} from "./api/_lib/ai.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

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
            error:
              "Odeslaná nahrávka nebo text je příliš velký. Zkuste prosím kratší záznam.",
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

  app.get("/api/health", (req, res) => {
    handleHealth(req as unknown as ApiRequest, res as unknown as ApiResponse);
  });

  app.post("/api/steps", async (req, res) => {
    await handleSteps(
      req as unknown as ApiRequest,
      res as unknown as ApiResponse
    );
  });

  app.post("/api/day-check", async (req, res) => {
    await handleDayCheck(
      req as unknown as ApiRequest,
      res as unknown as ApiResponse
    );
  });

  app.post("/api/transcribe", async (req, res) => {
    await handleTranscribe(
      req as unknown as ApiRequest,
      res as unknown as ApiResponse
    );
  });

  app.post("/api/tts", async (req, res) => {
    await handleTts(
      req as unknown as ApiRequest,
      res as unknown as ApiResponse
    );
  });

  app.post("/api/interview", async (req, res) => {
    await handleInterview(
      req as unknown as ApiRequest,
      res as unknown as ApiResponse
    );
  });

  app.all("/api/*", (_req, res) => {
    res
      .status(404)
      .json({ error: "Požadovaná služba na serveru nebyla nalezena." });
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
