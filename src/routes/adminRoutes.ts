import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Router, type Request, type Response } from "express";
import cron from "node-cron";
import { z } from "zod";
import {
  addSyncLog,
  adminUpdateConsultingAreas,
  bulkDeleteResearchers,
  createOrGetInviteToken,
  deleteAllResearchers,
  deleteResearcher,
  deleteSetting,
  getLatestResearcherCvWithData,
  getResearcherById,
  getSetting,
  listPendingSyncResearchers,
  listRecentSyncLogs,
  listResearchers,
  saveScrapedProfile,
  setSetting,
  upsertPlaceholderResearcher,
} from "../db/repository.js";
import type { ConsultingArea } from "../shared/types.js";
import {
  discoverAllAkbisProfileUrls,
  fetchAkbisHtml,
  normalizeAkbisUrl,
  parseAkbisHtml,
  scrapeAkbisProfile,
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

// Publicly downloadable bundled local-agent script (contains no secrets or DB data)
adminRouter.get("/agent/local-agent.cjs", (_req: Request, res: Response) => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const agentPath = path.resolve(__dirname, "..", "..", "dist-agent", "local-agent.cjs");
  if (!fs.existsSync(agentPath)) {
    res.status(404).send("Ajan paketi henüz derlenmedi (npm run build:agent).");
    return;
  }
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="local-agent.cjs"');
  res.sendFile(agentPath);
});

adminRouter.use(requireAdminAuth);

adminRouter.get("/agent/download/mac", (req: Request, res: Response) => {
  const baseUrl = buildPublicBaseUrl(req);
  const pwd = String(req.query.password || "").replace(/'/g, "'\\''");
  const script = `#!/bin/bash
set -e

echo "=================================================="
echo "  GAUN TargeT TTO - Turkiye AKBIS Ajani (macOS)"
echo "=================================================="
echo ""

REMOTE_URL="${baseUrl}"
AGENT_DIR="$HOME/.gaun-target-agent"
PLIST_PATH="$HOME/Library/LaunchAgents/com.gaun.target.local-sync.plist"
LOG_PATH="$HOME/Library/Logs/gaun-target-local-agent.log"

mkdir -p "$AGENT_DIR" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  for p in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [ -x "$p" ]; then NODE_BIN="$p"; break; fi
  done
fi

if [ -z "$NODE_BIN" ]; then
  if command -v brew >/dev/null 2>&1; then
    echo "Node.js kuruluyor (Homebrew)..."
    brew install node
    NODE_BIN="$(command -v node)"
  else
    echo "Node.js bulunamadi. Resmi Node.js kurulum sayfasi aciliyor..."
    open "https://nodejs.org/en/download"
    echo "Lutfen Node.js'i kurduktan sonra bu dosyayi tekrar calistirin."
    read -p "Kapatmak icin Enter'a basin..."
    exit 1
  fi
fi

echo "1/3 Ajan dosyasi indiriliyor..."
curl -fsSL "$REMOTE_URL/api/admin/agent/local-agent.cjs" -o "$AGENT_DIR/local-agent.cjs"

echo "2/3 Arka plan servisi olusturuluyor..."
cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.gaun.target.local-sync</string>
  <key>WorkingDirectory</key>
  <string>$AGENT_DIR</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$AGENT_DIR/local-agent.cjs</string>
    <string>--watch</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$(dirname "$NODE_BIN"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>REMOTE_PANEL_URL</key>
    <string>$REMOTE_URL</string>${pwd ? `\n    <key>REMOTE_ADMIN_PASSWORD</key>\n    <string>${pwd}</string>` : ""}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$LOG_PATH</string>
  <key>StandardErrorPath</key>
  <string>$LOG_PATH</string>
</dict>
</plist>
EOF

echo "3/3 Servis baslatiliyor..."
launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || true
launchctl load -w "$PLIST_PATH"

echo ""
echo "KURULUM TAMAMLANDI!"
echo "Bu bilgisayar artik $REMOTE_URL uzerindeki AKBIS isteklerini arka planda otomatik ceker."
echo "Log dosyasi: $LOG_PATH"
echo ""
read -p "Pencereyi kapatmak icin Enter'a basin..."
`;

  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="GAUN-TargeT-Ajan-Mac.command"'
  );
  res.send(script);
});

adminRouter.get("/agent/download/windows", (req: Request, res: Response) => {
  const baseUrl = buildPublicBaseUrl(req);
  const pwd = String(req.query.password || "").replace(/"/g, "");
  const bat = `@echo off
setlocal
chcp 65001 >nul
echo ==================================================
echo   GAUN TargeT TTO - Turkiye AKBIS Ajani (Windows)
echo ==================================================
echo.

set "REMOTE_URL=${baseUrl}"
set "AGENT_DIR=%USERPROFILE%\\.gaun-target-agent"
set "STARTUP_DIR=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"

if not exist "%AGENT_DIR%" mkdir "%AGENT_DIR%"

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo Node.js bulunamadi. Winget ile otomatik kuruluyor...
  winget install -e --id OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements
  set "PATH=%ProgramFiles%\\nodejs;%PATH%"
)

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo Node.js otomatik kurulamadi. Lutfen https://nodejs.org adresinden indirip kurun ve bu dosyayi tekrar calistirin.
  start https://nodejs.org/en/download
  pause
  exit /b 1
)

echo 1/3 Ajan dosyasi indiriliyor...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Invoke-WebRequest -Uri '%REMOTE_URL%/api/admin/agent/local-agent.cjs' -OutFile '%AGENT_DIR%\\local-agent.cjs'"

echo 2/3 Baslangic ve arka plan baslaticisi olusturuluyor...
(
  echo @echo off
  echo set "REMOTE_PANEL_URL=%REMOTE_URL%"
  ${pwd ? `echo set "REMOTE_ADMIN_PASSWORD=${pwd}"` : "rem no password"}
  echo cd /d "%AGENT_DIR%"
  echo node "%AGENT_DIR%\\local-agent.cjs" --watch ^> "%AGENT_DIR%\\agent.log" 2^>^&1
) > "%AGENT_DIR%\\run-agent.bat"

(
  echo Set WshShell = CreateObject("WScript.Shell"^)
  echo WshShell.Run chr(34^) ^& "%AGENT_DIR%\\run-agent.bat" ^& chr(34^), 0
  echo Set WshShell = Nothing
) > "%STARTUP_DIR%\\GAUN-TargeT-AKBIS-Ajani.vbs"

echo 3/3 Ajan arka planda baslatiliyor...
wscript.exe "%STARTUP_DIR%\\GAUN-TargeT-AKBIS-Ajani.vbs"

echo.
echo KURULUM TAMAMLANDI!
echo Ajan su anda arka planda calisiyor ve Windows acildiginda otomatik baslayacak.
echo Log dosyasi: %AGENT_DIR%\\agent.log
echo.
pause
`;

  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="GAUN-TargeT-Ajan-Windows.bat"'
  );
  res.send(bat.replace(/\r?\n/g, "\r\n"));
});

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

export interface CrawlAllState {
  status: "idle" | "queued" | "discovering" | "running" | "completed" | "cancelled" | "error";
  total: number;
  completed: number;
  failed: number;
  currentName: string;
  message: string;
  updatedAt: string;
}

const DEFAULT_CRAWL_STATE: CrawlAllState = {
  status: "idle",
  total: 0,
  completed: 0,
  failed: 0,
  currentName: "",
  message: "",
  updatedAt: new Date(0).toISOString(),
};

async function readCrawlState(): Promise<CrawlAllState> {
  const raw = await getSetting("crawl_all_state");
  if (!raw) return DEFAULT_CRAWL_STATE;
  try {
    return { ...DEFAULT_CRAWL_STATE, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_CRAWL_STATE;
  }
}

async function writeCrawlState(patch: Partial<CrawlAllState>): Promise<CrawlAllState> {
  const prev = await readCrawlState();
  const next: CrawlAllState = {
    ...prev,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  await setSetting("crawl_all_state", JSON.stringify(next));
  return next;
}

let inProcessCrawlCancelled = false;

async function runDirectServerCrawl(): Promise<void> {
  inProcessCrawlCancelled = false;
  try {
    await writeCrawlState({
      status: "discovering",
      total: 0,
      completed: 0,
      failed: 0,
      currentName: "",
      message: "AKBİS fakülte ve birim listesi taranıyor...",
    });

    const urls = await discoverAllAkbisProfileUrls(async (done, total) => {
      await writeCrawlState({
        message: `AKBİS birimleri taranıyor (${done}/${total})...`,
      });
    });

    await writeCrawlState({
      status: "running",
      total: urls.length,
      completed: 0,
      failed: 0,
      message: `${urls.length} akademisyen bulundu, profiller çekiliyor...`,
    });

    let completed = 0;
    let failed = 0;
    const queue = [...urls];

    const workers = Array.from({ length: 4 }, async () => {
      while (queue.length > 0 && !inProcessCrawlCancelled) {
        const u = queue.shift();
        if (!u) break;
        let lastName = "";
        try {
          const profile = await scrapeAkbisProfile(u);
          lastName = `${profile.title} ${profile.fullName}`.trim();
          const { id } = await upsertPlaceholderResearcher(profile.akbisUrl, profile.akbisId);
          await saveScrapedProfile(id, profile);
          completed++;
        } catch {
          failed++;
        }
        if ((completed + failed) % 5 === 0 || queue.length === 0) {
          await writeCrawlState({
            completed,
            failed,
            currentName: lastName,
            message: `${completed}/${urls.length} akademisyen çekildi`,
          });
        }
      }
    });

    await Promise.all(workers);

    await writeCrawlState({
      status: inProcessCrawlCancelled ? "cancelled" : "completed",
      completed,
      failed,
      currentName: "",
      message: inProcessCrawlCancelled
        ? `Durduruldu (${completed}/${urls.length} akademisyen çekildi).`
        : `Tamamlandı! ${completed} akademisyen çekildi${failed ? `, ${failed} hatalı` : ""}.`,
    });
  } catch (err: any) {
    await writeCrawlState({
      status: "error",
      message: err?.message || "Toplu çekim sırasında hata oluştu.",
    });
  }
}

adminRouter.get("/overview", async (_req: Request, res: Response) => {
  try {
    const [researchers, gemini, recentLogs, crawlAll] = await Promise.all([
      listResearchers(),
      resolveGeminiConfig(),
      listRecentSyncLogs(25),
      readCrawlState(),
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
      crawlAll,
    });
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "Panel verileri alınırken hata oluştu.",
    });
  }
});

adminRouter.get("/crawl-all/status", async (_req: Request, res: Response) => {
  try {
    const crawlAll = await readCrawlState();
    res.json({ crawlAll });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Durum okunamadı." });
  }
});

adminRouter.post("/crawl-all/start", async (_req: Request, res: Response) => {
  try {
    const current = await readCrawlState();
    if (
      current.status === "queued" ||
      current.status === "discovering" ||
      current.status === "running"
    ) {
      res.json({ crawlAll: current, mode: "already_running" });
      return;
    }

    // Fast 2-second probe to check if this server can reach AKBİS directly
    let directReachable = false;
    try {
      const probe = await fetch("https://akbis.gaziantep.edu.tr/", {
        method: "HEAD",
        signal: AbortSignal.timeout(2000),
      });
      directReachable = probe.ok;
    } catch {
      directReachable = false;
    }

    if (directReachable) {
      const state = await writeCrawlState({
        status: "discovering",
        total: 0,
        completed: 0,
        failed: 0,
        currentName: "",
        message: "AKBİS fakülte ve birim listesi taranıyor...",
      });
      runDirectServerCrawl().catch(() => {});
      res.json({ crawlAll: state, mode: "server" });
    } else {
      const state = await writeCrawlState({
        status: "queued",
        total: 0,
        completed: 0,
        failed: 0,
        currentName: "",
        message:
          "Yerel Türkiye ajanının tüm AKBİS dizinini çekmeye başlaması bekleniyor...",
      });
      res.json({ crawlAll: state, mode: "local_agent" });
    }
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "Toplu AKBİS çekimi başlatılamadı.",
    });
  }
});

adminRouter.post("/crawl-all/progress", async (req: Request, res: Response) => {
  try {
    const current = await readCrawlState();
    if (current.status === "cancelled" && req.body?.status === "running") {
      res.json({ crawlAll: current, cancelled: true });
      return;
    }
    const next = await writeCrawlState({
      status: req.body?.status ?? current.status,
      total: req.body?.total ?? current.total,
      completed: req.body?.completed ?? current.completed,
      failed: req.body?.failed ?? current.failed,
      currentName: req.body?.currentName ?? current.currentName,
      message: req.body?.message ?? current.message,
    });
    res.json({ crawlAll: next, cancelled: next.status === "cancelled" });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "İlerleme güncellenemedi." });
  }
});

adminRouter.post("/crawl-all/cancel", async (_req: Request, res: Response) => {
  try {
    inProcessCrawlCancelled = true;
    const prev = await readCrawlState();
    const next = await writeCrawlState({
      status: "cancelled",
      message: `Durduruldu (${prev.completed}/${prev.total} akademisyen çekildi).`,
    });
    res.json({ crawlAll: next });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "İptal edilemedi." });
  }
});

adminRouter.post(
  "/researchers/bulk-delete",
  async (req: Request, res: Response) => {
    try {
      const rawIds = req.body?.ids;
      if (!Array.isArray(rawIds) || rawIds.length === 0) {
        res.status(400).json({ error: "Silinecek akademisyen seçilmedi." });
        return;
      }
      const ids = rawIds
        .map((n: unknown) => Number(n))
        .filter((n: number) => Number.isInteger(n) && n > 0);
      const deletedCount = await bulkDeleteResearchers(ids);
      res.json({ ok: true, deletedCount });
    } catch (err: any) {
      res.status(500).json({
        error: err?.message || "Toplu silme işlemi başarısız oldu.",
      });
    }
  }
);

adminRouter.post(
  "/researchers/delete-all",
  async (_req: Request, res: Response) => {
    try {
      const deletedCount = await deleteAllResearchers();
      res.json({ ok: true, deletedCount });
    } catch (err: any) {
      res.status(500).json({
        error: err?.message || "Tüm kayıtlar silinirken hata oluştu.",
      });
    }
  }
);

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

const AdminConsultingAreasSchema = z.object({
  areas: z
    .array(
      z.object({
        id: z.string().optional(),
        title: z
          .string()
          .trim()
          .min(3, "Danışmanlık alanı başlığı en az 3 karakter olmalıdır."),
        description: z
          .string()
          .trim()
          .min(5, "Lütfen kısa bir danışmanlık kapsamı/açıklaması girin."),
        targetSectors: z.array(z.string().trim()).default([]),
        evidence: z.string().trim().default(""),
        source: z
          .enum([
            "ai",
            "professor_edited",
            "professor_added",
            "admin_edited",
            "admin_added",
          ])
          .default("admin_added"),
      })
    )
    .max(15, "En fazla 15 danışmanlık alanı kaydedilebilir."),
  professorNotes: z.string().trim().max(2000).optional().nullable(),
});

adminRouter.put(
  "/researchers/:id/consulting-areas",
  async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: "Geçersiz akademisyen ID." });
        return;
      }

      const existing = await getResearcherById(id);
      if (!existing) {
        res.status(404).json({ error: "Akademisyen bulunamadı." });
        return;
      }

      const parsed = AdminConsultingAreasSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const firstIssue =
          parsed.error.issues[0]?.message ||
          "Geçersiz danışmanlık alanı verisi.";
        res.status(400).json({ error: firstIssue });
        return;
      }

      const normalizedAreas: ConsultingArea[] = parsed.data.areas.map(
        (item) => ({
          id: item.id?.trim() || crypto.randomUUID(),
          title: item.title.trim(),
          description: item.description.trim(),
          targetSectors: item.targetSectors
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 8),
          evidence: item.evidence.trim(),
          source: item.source,
        })
      );

      await adminUpdateConsultingAreas({
        researcherId: id,
        areas: normalizedAreas,
        professorNotes: parsed.data.professorNotes?.trim() || null,
      });

      const updated = await getResearcherById(id);
      res.json({ ok: true, researcher: updated });
    } catch (err: any) {
      res.status(500).json({
        error: err?.message || "Danışmanlık alanları güncellenemedi.",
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
