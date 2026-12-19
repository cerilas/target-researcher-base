import { Router, type Request, type Response } from "express";
import cron from "node-cron";
import {
  addSyncLog,
  createOrGetInviteToken,
  deleteResearcher,
  deleteSetting,
  getLatestResearcherCvWithData,
  getResearcherById,
  listPendingSyncResearchers,
  listRecentSyncLogs,
  listResearchers,
  saveScrapedProfile,
  setSetting,
  upsertPlaceholderResearcher,
} from "../db/repository.js";
import {
  normalizeAkbisUrl,
  parseAkbisHtml,
} from "../services/akbisScraper.js";
import {
  addOrSyncResearcherByUrl,
  getSchedulerState,
  startOrReloadScheduler,
  syncAllResearchers,
  syncExistingResearcher,
} from "../services/syncScheduler.js";
import {
  ALLOWED_GEMINI_MODELS,
  resolveGeminiConfig,
  testGeminiConnection,
} from "../services/geminiAnalyzer.js";
import {
  handleAdminLogin,
  handleAdminLogout,
  isAuthenticatedRequest,
  isAuthEnabled,
  requireAdminAuth,
} from "../middleware/adminAuth.js";

export const adminRouter = Router();

function buildPublicBaseUrl(req: Request): string {
  const configured = (process.env.PUBLIC_BASE_URL || "").trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  const proto =
    (req.headers["x-forwarded-proto"] as string)?.split(",")[0]?.trim() ||
    req.protocol ||
    "http";
  const host = req.get("host") || "localhost:3000";
  return `${proto}://${host}`;
}

adminRouter.get("/auth/status", (req: Request, res: Response) => {
  res.json({
    authEnabled: isAuthEnabled(),
    authenticated: isAuthenticatedRequest(req),
  });
});

adminRouter.post("/auth/login", handleAdminLogin);
adminRouter.post("/auth/logout", handleAdminLogout);

adminRouter.use(requireAdminAuth);

// Diagnostics: test whether this server can reach AKBİS (useful on Railway)
adminRouter.get("/diagnostics/akbis", async (_req: Request, res: Response) => {
  const started = Date.now();
  const testUrl =
    "https://akbis.gaziantep.edu.tr/detay/?A_ID=123199_profesor_halil-ibrahim-celik";
  try {
    const { fetchAkbisHtml } = await import("../services/akbisScraper.js");
    const html = await fetchAkbisHtml(testUrl);
    res.json({
      ok: true,
      ms: Date.now() - started,
      bytes: html.length,
      proxy: Boolean((process.env.AKBIS_PROXY_URL || "").trim()),
    });
  } catch (err: any) {
    res.status(502).json({
      ok: false,
      ms: Date.now() - started,
      proxy: Boolean((process.env.AKBIS_PROXY_URL || "").trim()),
      error: err?.message,
    });
  }
});

adminRouter.get("/overview", async (_req: Request, res: Response) => {
  try {
    const [researchers, gemini, recentLogs] = await Promise.all([
      listResearchers(),
      resolveGeminiConfig(),
      listRecentSyncLogs(25),
    ]);

    res.json({
      researchers,
      gemini: {
        configured: Boolean(gemini.apiKey),
        source: gemini.source,
        maskedKey: gemini.maskedKey,
        model: gemini.model,
        allowedModels: ALLOWED_GEMINI_MODELS,
      },
      scheduler: getSchedulerState(),
      recentLogs,
    });
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "Panel verileri alınırken hata oluştu.",
    });
  }
});

adminRouter.post("/researchers", async (req: Request, res: Response) => {
  try {
    const rawUrls = req.body?.urls ?? req.body?.url ?? "";
    const urlList: string[] = Array.isArray(rawUrls)
      ? rawUrls
      : String(rawUrls)
          .split(/[\n,;]+/)
          .map((s) => s.trim())
          .filter(Boolean);

    if (urlList.length === 0) {
      res.status(400).json({
        error: "Lütfen en az bir AKBİS profil linki girin.",
      });
      return;
    }

    const added = [];
    const errors: Array<{ url: string; error: string }> = [];

    for (const u of urlList) {
      try {
        const detail = await addOrSyncResearcherByUrl(u, "initial");
        added.push(detail);
      } catch (err: any) {
        errors.push({
          url: u,
          error: err?.message || "Profil çekilemedi.",
        });
      }
    }

    if (added.length === 0 && errors.length > 0) {
      res.status(400).json({
        error: errors[0].error,
        added,
        errors,
      });
      return;
    }

    const queuedCount = added.filter((r) => r.syncStatus === "pending").length;
    res.status(201).json({ added, queuedCount, errors });
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "Akademisyen eklenirken hata oluştu.",
    });
  }
});

adminRouter.get(
  "/researchers/pending-sync",
  async (_req: Request, res: Response) => {
    try {
      const researchers = await listPendingSyncResearchers();
      res.json({ researchers });
    } catch (err: any) {
      res.status(500).json({
        error: err?.message || "Bekleyen senkronizasyon listesi alınamadı.",
      });
    }
  }
);

adminRouter.get("/researchers/urls", async (_req: Request, res: Response) => {
  try {
    const list = await listResearchers();
    res.json({
      researchers: list.map((r) => ({
        id: r.id,
        akbisUrl: r.akbisUrl,
        fullName: r.fullName,
      })),
    });
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "Akademisyen listesi alınamadı.",
    });
  }
});

adminRouter.post(
  "/researchers/import-html",
  async (req: Request, res: Response) => {
    try {
      const rawUrl = String(req.body?.url || "").trim();
      const html = String(req.body?.html || "").trim();
      if (!rawUrl || !html) {
        res.status(400).json({
          error: "Lütfen hem AKBİS profil linkini hem de sayfa HTML kaynağını girin.",
        });
        return;
      }

      const { akbisUrl, akbisId } = normalizeAkbisUrl(rawUrl);
      const profile = parseAkbisHtml(html, akbisUrl);
      const { id } = await upsertPlaceholderResearcher(akbisUrl, akbisId);
      await saveScrapedProfile(id, profile);
      await addSyncLog({
        researcherId: id,
        triggerType: "manual",
        status: "success",
        message: `${profile.title ? profile.title + " " : ""}${profile.fullName} HTML kaynağından içe aktarıldı.`,
        itemsSummary: profile.stats,
      });

      const detail = await getResearcherById(id);
      res.status(201).json({ researcher: detail });
    } catch (err: any) {
      res.status(400).json({
        error: err?.message || "HTML kaynağı ayrıştırılamadı.",
      });
    }
  }
);

adminRouter.post(
  "/researchers/import-profile",
  async (req: Request, res: Response) => {
    try {
      const profile = req.body?.profile;
      if (!profile || !profile.akbisUrl || !profile.fullName || !profile.data) {
        res.status(400).json({
          error: "Geçersiz profil verisi (akbisUrl, fullName ve data zorunludur).",
        });
        return;
      }

      const { akbisUrl, akbisId } = normalizeAkbisUrl(String(profile.akbisUrl));
      const { id } = await upsertPlaceholderResearcher(akbisUrl, akbisId);
      await saveScrapedProfile(id, { ...profile, akbisUrl, akbisId: akbisId || "" });
      await addSyncLog({
        researcherId: id,
        triggerType: "manual",
        status: "success",
        message: `${profile.title ? profile.title + " " : ""}${profile.fullName} yerel senkronizasyon ile güncellendi.`,
        itemsSummary: profile.stats,
      });

      const detail = await getResearcherById(id);
      res.status(201).json({ researcher: detail });
    } catch (err: any) {
      res.status(400).json({
        error: err?.message || "Profil verisi kaydedilemedi.",
      });
    }
  }
);

adminRouter.get("/researchers/:id", async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Geçersiz akademisyen ID." });
      return;
    }
    const detail = await getResearcherById(id);
    if (!detail) {
      res.status(404).json({ error: "Akademisyen bulunamadı." });
      return;
    }
    res.json({
      researcher: detail,
      inviteUrl: detail.inviteToken
        ? `${buildPublicBaseUrl(req)}/davet/${detail.inviteToken}`
        : null,
    });
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "Akademisyen detayı okunamadı.",
    });
  }
});

adminRouter.post(
  "/researchers/:id/sync",
  async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: "Geçersiz akademisyen ID." });
        return;
      }
      const detail = await syncExistingResearcher(id, "manual");
      res.json({ researcher: detail });
    } catch (err: any) {
      res.status(500).json({
        error: err?.message || "AKBİS senkronizasyonu başarısız oldu.",
      });
    }
  }
);

adminRouter.post("/sync-all", async (_req: Request, res: Response) => {
  try {
    const summary = await syncAllResearchers("manual");
    res.json(summary);
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "Toplu senkronizasyon başarısız oldu.",
    });
  }
});

adminRouter.post(
  "/researchers/:id/invite",
  async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: "Geçersiz akademisyen ID." });
        return;
      }
      const regenerate = Boolean(req.body?.regenerate);
      const token = await createOrGetInviteToken(id, regenerate);
      if (!token) {
        res.status(404).json({ error: "Akademisyen bulunamadı." });
        return;
      }
      const inviteUrl = `${buildPublicBaseUrl(req)}/davet/${token}`;
      res.json({ inviteToken: token, inviteUrl });
    } catch (err: any) {
      res.status(500).json({
        error: err?.message || "Davet linki oluşturulamadı.",
      });
    }
  }
);

adminRouter.get("/researchers/:id/cv", async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Geçersiz akademisyen ID." });
      return;
    }
    const cv = await getLatestResearcherCvWithData(id);
    if (!cv) {
      res.status(404).json({ error: "Bu akademisyene ait yüklenmiş CV bulunamadı." });
      return;
    }
    const encodedName = encodeURIComponent(cv.filename);
    res.setHeader("Content-Type", cv.mimeType);
    res.setHeader("Content-Length", String(cv.fileData.length));
    res.setHeader(
      "Content-Disposition",
      `inline; filename*=UTF-8''${encodedName}`
    );
    res.send(cv.fileData);
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "CV dosyası okunamadı.",
    });
  }
});

adminRouter.delete("/researchers/:id", async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Geçersiz akademisyen ID." });
      return;
    }
    const deleted = await deleteResearcher(id);
    if (!deleted) {
      res.status(404).json({ error: "Akademisyen bulunamadı." });
      return;
    }
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "Akademisyen silinemedi.",
    });
  }
});

adminRouter.post("/settings", async (req: Request, res: Response) => {
  try {
    const {
      geminiApiKey,
      clearGeminiKey,
      geminiModel,
      syncCronSchedule,
    } = req.body ?? {};

    if (clearGeminiKey) {
      await deleteSetting("gemini_api_key");
    } else if (typeof geminiApiKey === "string" && geminiApiKey.trim()) {
      await setSetting("gemini_api_key", geminiApiKey.trim());
    }

    if (typeof geminiModel === "string" && geminiModel.trim()) {
      await setSetting("gemini_model", geminiModel.trim());
    }

    if (typeof syncCronSchedule === "string" && syncCronSchedule.trim()) {
      const expr = syncCronSchedule.trim();
      if (!cron.validate(expr)) {
        res.status(400).json({
          error:
            "Geçersiz Cron zamanlama ifadesi. Örnek: '0 */12 * * *' (12 saatte bir) veya '0 3 * * *' (her gece 03:00).",
        });
        return;
      }
      await setSetting("sync_cron_schedule", expr);
      await startOrReloadScheduler();
    }

    const gemini = await resolveGeminiConfig();
    res.json({
      ok: true,
      gemini: {
        configured: Boolean(gemini.apiKey),
        source: gemini.source,
        maskedKey: gemini.maskedKey,
        model: gemini.model,
        allowedModels: ALLOWED_GEMINI_MODELS,
      },
      scheduler: getSchedulerState(),
    });
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "Ayarlar kaydedilirken hata oluştu.",
    });
  }
});

adminRouter.post(
  "/settings/test-gemini",
  async (req: Request, res: Response) => {
    try {
      const overrideKey =
        typeof req.body?.geminiApiKey === "string"
          ? req.body.geminiApiKey
          : undefined;
      const overrideModel =
        typeof req.body?.geminiModel === "string"
          ? req.body.geminiModel
          : undefined;
      const result = await testGeminiConnection(overrideKey, overrideModel);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({
        error: err?.message || "Gemini API bağlantı testi başarısız oldu.",
      });
    }
  }
);

adminRouter.get("/export.csv", async (_req: Request, res: Response) => {
  try {
    const researchers = await listResearchers();
    const escapeCsv = (val: unknown): string => {
      const s = String(val ?? "").replace(/"/g, '""');
      return `"${s}"`;
    };

    const header = [
      "ID",
      "Unvan",
      "Ad Soyad",
      "Fakülte",
      "Bölüm",
      "E-posta",
      "Telefon",
      "Makale",
      "Proje",
      "Patent",
      "Bildiri",
      "Tez",
      "Süreç Durumu",
      "Onaylanan Sanayi Danışmanlık Alanları",
      "Hedef Sektörler",
      "Hoca Notu",
      "AKBİS Linki",
    ].join(",");

    const rows = researchers.map((r) => {
      const areaTitles = r.approvedConsultingAreas
        .map((a, i) => `${i + 1}) ${a.title}`)
        .join(" | ");
      const sectors = Array.from(
        new Set(r.approvedConsultingAreas.flatMap((a) => a.targetSectors))
      ).join(", ");

      return [
        r.id,
        r.title || "",
        r.fullName,
        r.faculty || "",
        r.department || "",
        r.email || "",
        r.phone || "",
        r.stats.articleCount,
        r.stats.projectCount,
        r.stats.patentCount,
        r.stats.proceedingCount,
        r.stats.thesisCount,
        r.workflowStatus,
        areaTitles,
        sectors,
        r.professorNotes || "",
        r.akbisUrl,
      ]
        .map(escapeCsv)
        .join(",");
    });

    // UTF-8 BOM for Excel Turkish character compatibility
    const csvContent = "\uFEFF" + [header, ...rows].join("\r\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="tto-akademisyen-danismanlik-listesi.csv"'
    );
    res.send(csvContent);
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "CSV dışa aktarma sırasında hata oluştu.",
    });
  }
});
