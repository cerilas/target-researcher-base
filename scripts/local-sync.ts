import "dotenv/config";
import {
  discoverAllAkbisProfileUrls,
  scrapeAkbisProfile,
} from "../src/services/akbisScraper.js";

function parseArgs(argv: string[]): {
  remoteUrl: string;
  password: string;
  watch: boolean;
  urls: string[];
} {
  let remoteUrl = (process.env.REMOTE_PANEL_URL || "").trim();
  let password = (
    process.env.REMOTE_ADMIN_PASSWORD ||
    process.env.ADMIN_PASSWORD ||
    ""
  ).trim();
  let watch = false;
  const urls: string[] = [];

  for (const arg of argv) {
    if (arg === "--watch" || arg === "-w") {
      watch = true;
    } else if (arg.startsWith("--remote=")) {
      remoteUrl = arg.slice("--remote=".length).trim();
    } else if (arg.startsWith("--password=")) {
      password = arg.slice("--password=".length).trim();
    } else if (arg === "--help" || arg === "-h") {
      console.log(`
GAUN TargeT TTO — Yerel (Türkiye IP) AKBİS Senkronizasyon Ajanı

Kullanım:
  1) Arka plan ajanı olarak sürekli çalıştır (panelden eklenen tüm linkleri otomatik çeker):
     npm run local-agent

  2) Tek seferlik yeni akademisyen(ler)i çekip canlı Railway paneline gönder:
     npm run local-sync -- --remote=https://SENIN-SITE.up.railway.app "https://akbis.gaziantep.edu.tr/detay/?A_ID=123199_profesor_halil-ibrahim-celik"

  3) Tek seferlik tüm kayıtlı akademisyenleri güncelle:
     npm run local-sync -- --remote=https://SENIN-SITE.up.railway.app
`);
      process.exit(0);
    } else if (arg.trim()) {
      urls.push(arg.trim());
    }
  }

  return {
    remoteUrl: remoteUrl.replace(/\/+$/, ""),
    password,
    watch,
    urls,
  };
}

async function authenticateIfNeeded(
  remoteUrl: string,
  password: string
): Promise<string> {
  const statusRes = await fetch(`${remoteUrl}/api/admin/auth/status`);
  if (!statusRes.ok) {
    throw new Error(
      `Canlı sunucuya ulaşılamadı (${remoteUrl} -> HTTP ${statusRes.status}).`
    );
  }
  const statusJson = (await statusRes.json()) as {
    authEnabled: boolean;
    authenticated: boolean;
  };
  if (!statusJson.authEnabled) return "";

  if (!password) {
    throw new Error(
      "Canlı panel parola korumalı. Lütfen --password=PAROLA parametresi verin veya .env içine REMOTE_ADMIN_PASSWORD ekleyin."
    );
  }

  const loginRes = await fetch(`${remoteUrl}/api/admin/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!loginRes.ok) {
    const err = await loginRes.json().catch(() => ({}));
    throw new Error(err.error || "Canlı panel girişi başarısız (hatalı parola).");
  }
  const setCookie = loginRes.headers.get("set-cookie") || "";
  return setCookie.split(";")[0] || "";
}

async function scrapeAndPushOne(
  remoteUrl: string,
  authHeaders: Record<string, string>,
  url: string
): Promise<void> {
  console.log(`[AKBİS Çekiliyor] ${url}`);
  const profile = await scrapeAkbisProfile(url);
  console.log(
    `  -> Bulundu: ${profile.title} ${profile.fullName} (${profile.stats.articleCount} makale, ${profile.stats.projectCount} proje, ${profile.stats.patentCount} patent)`
  );

  const pushRes = await fetch(
    `${remoteUrl}/api/admin/researchers/import-profile`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders,
      },
      body: JSON.stringify({ profile }),
    }
  );

  const pushJson = await pushRes.json().catch(() => ({}));
  if (!pushRes.ok) {
    throw new Error(pushJson.error || `HTTP ${pushRes.status}`);
  }
  console.log("  -> Canlı PostgreSQL veritabanına kaydedildi!");
}

async function handleQueuedCrawlAll(
  remoteUrl: string,
  authHeaders: Record<string, string>
): Promise<void> {
  const postProgress = async (payload: Record<string, unknown>) => {
    const res = await fetch(`${remoteUrl}/api/admin/crawl-all/progress`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return { cancelled: false };
    return (await res.json()) as { cancelled?: boolean };
  };

  console.log("[Local Agent] Tüm AKBİS dizinini çekme görevi alındı!");
  await postProgress({
    status: "discovering",
    total: 0,
    completed: 0,
    failed: 0,
    currentName: "",
    message: "AKBİS fakülte ve birim sayfaları taranıyor...",
  });

  const urls = await discoverAllAkbisProfileUrls(async (done, total) => {
    if (done % 5 === 0 || done === total) {
      await postProgress({
        status: "discovering",
        message: `Fakülte/birim listesi taranıyor (${done}/${total})...`,
      });
    }
  });

  console.log(`[Local Agent] Toplam ${urls.length} akademisyen bulundu!`);
  await postProgress({
    status: "running",
    total: urls.length,
    completed: 0,
    failed: 0,
    message: `${urls.length} akademisyen bulundu, profiller çekiliyor...`,
  });

  let completed = 0;
  let failed = 0;
  let cancelled = false;
  const queue = [...urls];

  const workers = Array.from({ length: 4 }, async () => {
    while (queue.length > 0 && !cancelled) {
      const url = queue.shift();
      if (!url) break;
      let currentName = "";
      try {
        const profile = await scrapeAkbisProfile(url);
        currentName = `${profile.title} ${profile.fullName}`.trim();
        const pushRes = await fetch(
          `${remoteUrl}/api/admin/researchers/import-profile`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", ...authHeaders },
            body: JSON.stringify({ profile }),
          }
        );
        if (!pushRes.ok) throw new Error(`HTTP ${pushRes.status}`);
        completed++;
      } catch (err: any) {
        failed++;
        console.error(`  -> HATA (${url}): ${err?.message || err}`);
      }

      if ((completed + failed) % 5 === 0 || queue.length === 0) {
        const resp = await postProgress({
          status: "running",
          total: urls.length,
          completed,
          failed,
          currentName,
          message: `${completed} / ${urls.length} akademisyen çekildi`,
        });
        if (resp?.cancelled) {
          cancelled = true;
        }
      }
    }
  });

  await Promise.all(workers);

  if (!cancelled) {
    await postProgress({
      status: "completed",
      total: urls.length,
      completed,
      failed,
      currentName: "",
      message: `Tamamlandı! ${completed} akademisyen çekildi${failed ? `, ${failed} hatalı` : ""}.`,
    });
  }
  console.log(
    `[Local Agent] Toplu çekim bitti: ${completed}/${urls.length} başarılı, ${failed} hatalı.`
  );
}

async function runWatchLoop(remoteUrl: string, password: string) {
  let cookie = "";
  let lastFullSyncAt = 0;
  const FULL_SYNC_INTERVAL_MS = 12 * 60 * 60 * 1000;

  console.log(`[Local Agent] Başlatıldı. Hedef: ${remoteUrl}`);
  console.log(
    "[Local Agent] Canlı paneldeki bekleyen AKBİS istekleri 8 saniyede bir kontrol ediliyor..."
  );

  while (true) {
    try {
      if (!cookie) {
        cookie = await authenticateIfNeeded(remoteUrl, password);
      }
      const authHeaders: Record<string, string> = cookie
        ? { Cookie: cookie }
        : {};

      const pendingRes = await fetch(
        `${remoteUrl}/api/admin/researchers/pending-sync`,
        { headers: authHeaders }
      );

      if (pendingRes.status === 401) {
        cookie = "";
        continue;
      }

      // Check if a "Tüm AKBİS'i Çek" job is queued
      const crawlRes = await fetch(`${remoteUrl}/api/admin/crawl-all/status`, {
        headers: authHeaders,
      });
      if (crawlRes.ok) {
        const crawlJson = (await crawlRes.json()) as {
          crawlAll?: { status: string };
        };
        if (crawlJson.crawlAll?.status === "queued") {
          await handleQueuedCrawlAll(remoteUrl, authHeaders);
          lastFullSyncAt = Date.now();
        }
      }

      if (pendingRes.ok) {
        const pendingJson = (await pendingRes.json()) as {
          researchers: Array<{ id: number; akbisUrl: string; fullName: string }>;
        };
        for (const item of pendingJson.researchers) {
          try {
            await scrapeAndPushOne(remoteUrl, authHeaders, item.akbisUrl);
          } catch (err: any) {
            console.error(
              `  -> HATA (${item.akbisUrl}): ${err?.message || err}`
            );
          }
        }
      }

      if (Date.now() - lastFullSyncAt > FULL_SYNC_INTERVAL_MS) {
        lastFullSyncAt = Date.now();
        const listRes = await fetch(`${remoteUrl}/api/admin/researchers/urls`, {
          headers: authHeaders,
        });
        if (listRes.ok) {
          const listJson = (await listRes.json()) as {
            researchers: Array<{ id: number; akbisUrl: string; fullName: string }>;
          };
          if (listJson.researchers.length > 0) {
            console.log(
              `[Local Agent] Periyodik güncelleme: ${listJson.researchers.length} akademisyen taranıyor...`
            );
            for (const item of listJson.researchers) {
              try {
                await scrapeAndPushOne(remoteUrl, authHeaders, item.akbisUrl);
              } catch (err: any) {
                console.error(
                  `  -> HATA (${item.akbisUrl}): ${err?.message || err}`
                );
              }
              await new Promise((r) => setTimeout(r, 400));
            }
          }
        }
      }
    } catch (err: any) {
      console.error("[Local Agent] Bağlantı hatası:", err?.message || err);
    }

    await new Promise((r) => setTimeout(r, 8000));
  }
}

async function main() {
  const { remoteUrl, password, watch, urls } = parseArgs(process.argv.slice(2));

  if (!remoteUrl) {
    console.error(
      "Hata: Canlı Railway adresi belirtilmedi.\nÖrnek: npm run setup-local-agent -- https://uygulamaniz.up.railway.app"
    );
    process.exit(1);
  }

  if (watch) {
    await runWatchLoop(remoteUrl, password);
    return;
  }

  console.log(`Canlı sunucuya bağlanılıyor: ${remoteUrl}`);
  const cookie = await authenticateIfNeeded(remoteUrl, password);
  const authHeaders: Record<string, string> = cookie ? { Cookie: cookie } : {};

  let targetUrls = urls;
  if (targetUrls.length === 0) {
    console.log("Canlı paneldeki kayıtlı akademisyen listesi alınıyor...");
    const listRes = await fetch(`${remoteUrl}/api/admin/researchers/urls`, {
      headers: authHeaders,
    });
    if (!listRes.ok) {
      throw new Error(`Liste alınamadı (HTTP ${listRes.status}).`);
    }
    const listJson = (await listRes.json()) as {
      researchers: Array<{ id: number; akbisUrl: string; fullName: string }>;
    };
    targetUrls = listJson.researchers.map((r) => r.akbisUrl);
    if (targetUrls.length === 0) {
      console.log("Canlı panelde henüz kayıtlı akademisyen yok.");
      return;
    }
    console.log(`${targetUrls.length} akademisyen güncellenecek.`);
  }

  let ok = 0;
  let fail = 0;

  for (const url of targetUrls) {
    try {
      await scrapeAndPushOne(remoteUrl, authHeaders, url);
      ok++;
    } catch (err: any) {
      console.error(`  -> HATA: ${err?.message || err}`);
      fail++;
    }
  }

  console.log(`\nTamamlandı: ${ok} başarılı, ${fail} hatalı.`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error("Kritik hata:", err?.message || err);
  process.exit(1);
});
