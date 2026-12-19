import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type Request, type Response, type NextFunction } from "express";
import { getDb, initDb } from "./db/index.js";
import { adminRouter } from "./routes/adminRoutes.js";
import { inviteRouter } from "./routes/inviteRoutes.js";
import { startOrReloadScheduler } from "./services/syncScheduler.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, "..", "public");

export function createApp() {
  const app = express();
  app.set("trust proxy", 1);

  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ extended: true }));

  // Healthcheck for Railway
  app.get("/api/health", async (_req: Request, res: Response) => {
    try {
      const db = getDb();
      await db.query("SELECT 1");
      res.json({
        status: "ok",
        db: db.mode,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      res.status(503).json({
        status: "error",
        error: err?.message || "Database unavailable",
      });
    }
  });

  // API routes
  app.use("/api/admin", adminRouter);
  app.use("/api/invite", inviteRouter);

  // Static assets with revalidation so Railway deploys never serve stale CSS/JS against new HTML
  app.use(
    express.static(publicDir, {
      etag: true,
      maxAge: 0,
      setHeaders(res) {
        res.setHeader("Cache-Control", "no-cache, must-revalidate");
      },
    })
  );

  // Professor invite HTML routes
  app.get(["/davet/:token", "/invite/:token"], (_req: Request, res: Response) => {
    res.sendFile(path.join(publicDir, "invite.html"));
  });

  // Admin dashboard root
  app.get("/", (_req: Request, res: Response) => {
    res.sendFile(path.join(publicDir, "index.html"));
  });

  // Error handler (including Multer file size errors)
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.code === "LIMIT_FILE_SIZE") {
      res.status(400).json({
        error: "Yüklenen dosya çok büyük. Maksimum dosya boyutu 20 MB'dır.",
      });
      return;
    }
    console.error("[Server Error]", err);
    res.status(500).json({
      error: err?.message || "Sunucu hatası oluştu.",
    });
  });

  return app;
}

async function bootstrap() {
  await initDb();
  const schedulerInfo = await startOrReloadScheduler();

  const app = createApp();
  const port = Number(process.env.PORT || 3000);
  const host = "0.0.0.0";

  app.listen(port, host, () => {
    console.log(
      `[TTO Researcher Platform] Sunucu çalışıyor: http://${host}:${port} (Cron: ${schedulerInfo.cronExpression})`
    );
  });
}

// Run server only when executed directly (not imported by tests)
if (process.env.VITEST === undefined && process.env.TEST_MODE !== "true") {
  bootstrap().catch((err) => {
    console.error("[Bootstrap Fatal]", err);
    process.exit(1);
  });
}
