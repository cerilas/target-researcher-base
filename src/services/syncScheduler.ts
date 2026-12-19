import cron from "node-cron";
import {
  addSyncLog,
  getResearcherById,
  getSetting,
  listResearchers,
  markSyncError,
  markSyncPending,
  saveScrapedProfile,
  upsertPlaceholderResearcher,
} from "../db/repository.js";
import {
  normalizeAkbisUrl,
  scrapeAkbisProfile,
} from "./akbisScraper.js";
import type { ResearcherDetail } from "../shared/types.js";

let scheduledTask: cron.ScheduledTask | null = null;
let currentCronExpr = "";
let isBulkSyncRunning = false;

export async function addOrSyncResearcherByUrl(
  rawUrl: string,
  triggerType: "initial" | "manual" | "scheduled" = "initial"
): Promise<ResearcherDetail> {
  const { akbisUrl, akbisId } = normalizeAkbisUrl(rawUrl);
  const { id } = await upsertPlaceholderResearcher(akbisUrl, akbisId);

  try {
    const profile = await scrapeAkbisProfile(akbisUrl);
    await saveScrapedProfile(id, profile);
    await addSyncLog({
      researcherId: id,
      triggerType,
      status: "success",
      message: `${profile.title ? profile.title + " " : ""}${profile.fullName} profili başarıyla güncellendi (${profile.stats.articleCount} makale, ${profile.stats.projectCount} proje, ${profile.stats.patentCount} patent).`,
      itemsSummary: profile.stats,
    });
  } catch (err: any) {
    const msg = err?.message || "AKBİS verisi çekilirken bilinmeyen hata oluştu.";
    const isFirewallOrNetworkBlock =
      /TIMEOUT|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|HTTP 403|zaman aşımına|güvenlik duvarı/i.test(
        msg
      );
    if (isFirewallOrNetworkBlock) {
      await markSyncPending(
        id,
        "AKBİS yurt dışı erişimi kapalı; yerel Türkiye ajanı bekleniyor."
      );
      await addSyncLog({
        researcherId: id,
        triggerType,
        status: "error",
        message: `Doğrudan çekim engellendi, yerel Türkiye ajanı sırasına alındı: ${msg}`,
      });
    } else {
      await markSyncError(id, msg);
      await addSyncLog({
        researcherId: id,
        triggerType,
        status: "error",
        message: msg,
      });
      throw err;
    }
  }

  const detail = await getResearcherById(id);
  if (!detail) {
    throw new Error("Akademisyen kaydı oluşturuldu ancak okunamadı.");
  }
  return detail;
}

export async function syncExistingResearcher(
  researcherId: number,
  triggerType: "manual" | "scheduled" = "manual"
): Promise<ResearcherDetail> {
  const existing = await getResearcherById(researcherId);
  if (!existing) {
    throw new Error("Akademisyen kaydı bulunamadı.");
  }
  return addOrSyncResearcherByUrl(existing.akbisUrl, triggerType);
}

export async function syncAllResearchers(
  triggerType: "manual" | "scheduled" = "scheduled"
): Promise<{
  total: number;
  succeeded: number;
  failed: number;
}> {
  if (isBulkSyncRunning) {
    return { total: 0, succeeded: 0, failed: 0 };
  }
  isBulkSyncRunning = true;

  try {
    const list = await listResearchers();
    let succeeded = 0;
    let failed = 0;

    for (const r of list) {
      try {
        await addOrSyncResearcherByUrl(r.akbisUrl, triggerType);
        succeeded++;
      } catch {
        failed++;
      }
      // Polite 400ms delay between requests so we don't overload university AKBİS server
      if (list.length > 1) {
        await new Promise((res) => setTimeout(res, 400));
      }
    }

    return {
      total: list.length,
      succeeded,
      failed,
    };
  } finally {
    isBulkSyncRunning = false;
  }
}

export async function resolveCronSchedule(): Promise<string> {
  const dbSchedule = await getSetting("sync_cron_schedule");
  const candidate = (
    dbSchedule ||
    process.env.SYNC_CRON_SCHEDULE ||
    "0 */12 * * *"
  ).trim();
  if (cron.validate(candidate)) {
    return candidate;
  }
  return "0 */12 * * *";
}

export async function startOrReloadScheduler(): Promise<{
  cronExpression: string;
  active: boolean;
}> {
  if (process.env.DISABLE_CRON === "true") {
    if (scheduledTask) {
      scheduledTask.stop();
      scheduledTask = null;
    }
    return { cronExpression: "disabled", active: false };
  }

  const expr = await resolveCronSchedule();
  if (scheduledTask) {
    scheduledTask.stop();
    scheduledTask = null;
  }

  currentCronExpr = expr;
  scheduledTask = cron.schedule(expr, () => {
    syncAllResearchers("scheduled").catch((err) => {
      console.error("[SyncScheduler] Otomatik senkronizasyon hatası:", err);
    });
  });

  return { cronExpression: currentCronExpr, active: true };
}

export function getSchedulerState(): {
  cronExpression: string;
  active: boolean;
  isBulkSyncRunning: boolean;
} {
  return {
    cronExpression: currentCronExpr || "0 */12 * * *",
    active: Boolean(scheduledTask),
    isBulkSyncRunning,
  };
}
