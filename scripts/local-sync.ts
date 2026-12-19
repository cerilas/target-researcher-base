import "dotenv/config";
import { scrapeAkbisProfile } from "../src/services/akbisScraper.js";

function parseArgs(argv: string[]): {
  remoteUrl: string;
  password: string;
  urls: string[];
} {
  let remoteUrl = (process.env.REMOTE_PANEL_URL || "").trim();
  let password = (
    process.env.REMOTE_ADMIN_PASSWORD ||
    process.env.ADMIN_PASSWORD ||
    ""
  ).trim();
  const urls: string[] = [];

  for (const arg of argv) {
    if (arg.startsWith("--remote=")) {
      remoteUrl = arg.slice("--remote=".length).trim();
    } else if (arg.startsWith("--password=")) {
      password = arg.slice("--password=".length).trim();
    } else if (arg === "--help" || arg === "-h") {
      console.log(`
GAUN TargeT TTO — Yerel (Türkiye IP) AKBİS Senkronizasyon Aracı

Kullanım:
  1) Yeni akademisyen(ler)i Türkiye IP'nizden çekip canlı Railway paneline gönderin:
     npm run local-sync -- --remote=https://SENIN-SITE.up.railway.app "https://akbis.gaziantep.edu.tr/detay/?A_ID=123199_profesor_halil-ibrahim-celik"

  2) Canlı Railway panelindeki TÜM kayıtlı akademisyenleri güncelleyin:
     npm run local-sync -- --remote=https://SENIN-SITE.up.railway.app

İpucu: .env dosyasına REMOTE_PANEL_URL=https://SENIN-SITE.up.railway.app eklerseniz her seferinde --remote yazmanız gerekmez.
`);
      process.exit(0);
    } else if (arg.trim()) {
      urls.push(arg.trim());
    }
  }

  return {
    remoteUrl: remoteUrl.replace(/\/+$/, ""),
    password,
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

async function main() {
  const { remoteUrl, password, urls } = parseArgs(process.argv.slice(2));

  if (!remoteUrl) {
    console.error(
      "Hata: Canlı Railway adresi belirtilmedi.\nÖrnek: npm run local-sync -- --remote=https://uygulamaniz.up.railway.app \"https://akbis.gaziantep.edu.tr/detay/?A_ID=...\""
    );
    process.exit(1);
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
      console.log(`\n[AKBİS Çekiliyor] ${url}`);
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
