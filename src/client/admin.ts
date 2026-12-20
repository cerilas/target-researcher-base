import type {
  ConsultingArea,
  ResearcherDetail,
  ResearcherSummary,
  WorkflowStatus,
} from "../shared/types.js";

interface CrawlAllState {
  status:
    | "idle"
    | "queued"
    | "discovering"
    | "running"
    | "completed"
    | "cancelled"
    | "error";
  total: number;
  completed: number;
  failed: number;
  currentName: string;
  message: string;
  updatedAt: string;
}

interface OverviewResponse {
  researchers: ResearcherSummary[];
  gemini: {
    configured: boolean;
    source: "database" | "env" | "none";
    maskedKey: string | null;
    model: string;
    allowedModels: string[];
  };
  scheduler: {
    cronExpression: string;
    active: boolean;
    isBulkSyncRunning: boolean;
  };
  crawlAll?: CrawlAllState;
}

let pageSize = 50;
let allResearchers: ResearcherSummary[] = [];
let selectedIds = new Set<number>();
let currentPage = 1;
let activeInviteResearcherId: number | null = null;
let pendingDeleteAction:
  | { type: "single"; researcher: ResearcherSummary }
  | { type: "bulk"; ids: number[] }
  | { type: "all"; count: number }
  | null = null;
let toastTimer: number | undefined;
let pendingPollTimer: number | undefined;
let crawlDismissed = false;
let activeDetailResearcher: ResearcherDetail | null = null;
let isEditingDetailConsulting = false;
let adminWorkingAreas: ConsultingArea[] = [];
let adminWorkingNotes = "";
let pendingConsultingSavePayload: {
  researcherId: number;
  areas: ConsultingArea[];
  professorNotes: string | null;
} | null = null;

function makeAreaId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `area-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDateTr(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("tr-TR", {
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function showStatus(
  message: string,
  variant: "info" | "success" | "error" = "info"
): void {
  const banner = document.getElementById("status-banner");
  if (!banner) return;
  banner.textContent = message;
  banner.classList.remove("is-error", "is-success");
  if (variant === "error") banner.classList.add("is-error");
  if (variant === "success") banner.classList.add("is-success");
  banner.hidden = false;

  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    banner.hidden = true;
  }, 4800);
}

// Safari fallback for <dialog closedby="any"> (from modern-web-guidance)
function installDialogLightDismissFallback(): void {
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const outside = (e: PointerEvent, dialog: HTMLDialogElement) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };
    for (const dialog of document.querySelectorAll<HTMLDialogElement>(
      'dialog[closedby="any"]'
    )) {
      let pressedOutside = false;
      dialog.addEventListener("pointerdown", (e) => {
        pressedOutside = outside(e, dialog);
      });
      dialog.addEventListener("pointerup", (e) => {
        if (pressedOutside && outside(e, dialog)) {
          dialog.close();
        }
      });
    }
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>(
    "[data-close-dialog]"
  )) {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-close-dialog");
      if (!id) return;
      const dlg = document.getElementById(id) as HTMLDialogElement | null;
      dlg?.close();
    });
  }
}

function workflowBadge(status: WorkflowStatus): string {
  switch (status) {
    case "approved":
      return `<span class="badge badge-green"><span class="badge-dot" aria-hidden="true"></span>Onaylandı</span>`;
    case "ai_generated":
      return `<span class="badge badge-amber"><span class="badge-dot" aria-hidden="true"></span>Onay Bekliyor</span>`;
    case "cv_uploaded":
      return `<span class="badge badge-amber"><span class="badge-dot" aria-hidden="true"></span>CV Yüklendi</span>`;
    case "invited":
      return `<span class="badge badge-navy"><span class="badge-dot" aria-hidden="true"></span>Davet İletildi</span>`;
    default:
      return `<span class="badge badge-neutral"><span class="badge-dot" aria-hidden="true"></span>Profil Çekildi</span>`;
  }
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toLocaleUpperCase("tr-TR");
  return (
    parts[0][0] + parts[parts.length - 1][0]
  ).toLocaleUpperCase("tr-TR");
}

function renderAvatar(r: {
  photoUrl: string | null;
  fullName: string;
}): string {
  if (r.photoUrl) {
    return `<img class="avatar" src="${escapeHtml(r.photoUrl)}" alt="${escapeHtml(r.fullName)}" loading="lazy">`;
  }
  return `<div class="avatar" aria-hidden="true">${escapeHtml(initialsOf(r.fullName))}</div>`;
}

function renderKpis(data: OverviewResponse): void {
  const totalEl = document.getElementById("kpi-total");
  const syncInfoEl = document.getElementById("kpi-sync-info");
  const outputsEl = document.getElementById("kpi-outputs");
  const outputsDetailEl = document.getElementById("kpi-outputs-detail");
  const invitedEl = document.getElementById("kpi-invited");
  const cvCountEl = document.getElementById("kpi-cv-count");
  const approvedEl = document.getElementById("kpi-approved");
  const geminiStatusEl = document.getElementById("kpi-gemini-status");

  const total = data.researchers.length;
  let articles = 0;
  let projects = 0;
  let patents = 0;
  let proceedings = 0;
  let invited = 0;
  let cvUploaded = 0;
  let approved = 0;
  let scrapedOnly = 0;
  let invitedOnly = 0;
  let cvStageOnly = 0;

  for (const r of data.researchers) {
    articles += r.stats.articleCount || 0;
    projects += r.stats.projectCount || 0;
    patents += r.stats.patentCount || 0;
    proceedings += r.stats.proceedingCount || 0;
    if (r.inviteToken) invited++;
    if (r.latestCv) cvUploaded++;
    if (r.workflowStatus === "approved") approved++;
    else if (r.workflowStatus === "cv_uploaded" || r.workflowStatus === "ai_generated") cvStageOnly++;
    else if (r.workflowStatus === "invited") invitedOnly++;
    else scrapedOnly++;
  }

  const setCount = (id: string, val: number) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  setCount("pill-count-all", total);
  setCount("pill-count-scraped", scrapedOnly);
  setCount("pill-count-invited", invitedOnly);
  setCount("pill-count-cv", cvStageOnly);
  setCount("pill-count-approved", approved);

  if (totalEl) totalEl.textContent = String(total);
  if (syncInfoEl) {
    syncInfoEl.textContent = data.scheduler.active
      ? "Periyodik AKBİS senkronizasyonu aktif"
      : "Periyodik senkronizasyon kapalı";
  }
  if (outputsEl) {
    outputsEl.textContent = String(articles + projects + patents + proceedings);
  }
  if (outputsDetailEl) {
    outputsDetailEl.textContent = `${articles} Makale · ${projects} Proje · ${patents} Patent · ${proceedings} Bildiri`;
  }
  if (invitedEl) invitedEl.textContent = String(invited);
  if (cvCountEl) cvCountEl.textContent = `${cvUploaded} güncel özgeçmiş yüklendi`;
  if (approvedEl) approvedEl.textContent = String(approved);
  if (geminiStatusEl) {
    geminiStatusEl.textContent = data.gemini.configured
      ? "Analiz servisi aktif"
      : "API anahtarı tanımlanmadı";
  }
  const geminiDot = document.getElementById("sidebar-gemini-dot");
  if (geminiDot) {
    geminiDot.classList.remove("status-indicator-dot--warn", "status-indicator-dot--ok");
    geminiDot.classList.add(
      data.gemini.configured ? "status-indicator-dot--ok" : "status-indicator-dot--warn"
    );
  }

  // Update settings modal indicators
  const badgeBox = document.getElementById("current-key-badge");
  if (badgeBox) {
    if (data.gemini.configured) {
      const srcLabel =
        data.gemini.source === "database"
          ? "Panel Ayarlarından Kayıtlı"
          : ".env Dosyasından Okunuyor";
      badgeBox.innerHTML = `<span class="badge badge-green">Aktif Anahtar: ${escapeHtml(data.gemini.maskedKey)} (${escapeHtml(srcLabel)})</span>`;
    } else {
      badgeBox.innerHTML = `<span class="badge badge-amber">Henüz Gemini API Key tanımlanmadı</span>`;
    }
  }

  const modelSelect = document.getElementById(
    "setting-gemini-model"
  ) as HTMLSelectElement | null;
  if (modelSelect && data.gemini.model) {
    modelSelect.value = data.gemini.model;
  }

  const cronInput = document.getElementById(
    "setting-cron"
  ) as HTMLInputElement | null;
  if (
    cronInput &&
    data.scheduler.cronExpression &&
    data.scheduler.cronExpression !== "disabled"
  ) {
    cronInput.value = data.scheduler.cronExpression;
  }
}

function populateFilterOptions(): void {
  const facultySel = document.getElementById("filter-faculty") as HTMLSelectElement | null;
  const deptSel = document.getElementById("filter-department") as HTMLSelectElement | null;
  const titleSel = document.getElementById("filter-title") as HTMLSelectElement | null;
  if (!facultySel || !deptSel || !titleSel) return;

  const prevFac = facultySel.value || "all";
  const prevDept = deptSel.value || "all";
  const prevTitle = titleSel.value || "all";

  const faculties = Array.from(
    new Set(allResearchers.map((r) => r.faculty).filter((v): v is string => Boolean(v)))
  ).sort((a, b) => a.localeCompare(b, "tr-TR"));

  facultySel.innerHTML =
    `<option value="all">Tüm Fakülte / Birimler (${faculties.length})</option>` +
    faculties.map((f) => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join("");
  facultySel.value = faculties.includes(prevFac) ? prevFac : "all";

  const activeFac = facultySel.value;
  const depts = Array.from(
    new Set(
      allResearchers
        .filter((r) => activeFac === "all" || r.faculty === activeFac)
        .map((r) => r.department)
        .filter((v): v is string => Boolean(v))
    )
  ).sort((a, b) => a.localeCompare(b, "tr-TR"));

  deptSel.innerHTML =
    `<option value="all">Tüm Bölümler (${depts.length})</option>` +
    depts.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join("");
  deptSel.value = depts.includes(prevDept) ? prevDept : "all";

  const titles = Array.from(
    new Set(allResearchers.map((r) => r.title).filter((v): v is string => Boolean(v)))
  ).sort((a, b) => a.localeCompare(b, "tr-TR"));

  titleSel.innerHTML =
    `<option value="all">Tüm Unvanlar (${titles.length})</option>` +
    titles.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("");
  titleSel.value = titles.includes(prevTitle) ? prevTitle : "all";
}

function totalOutputsOf(r: ResearcherSummary): number {
  return (
    (r.stats.articleCount || 0) +
    (r.stats.projectCount || 0) +
    (r.stats.patentCount || 0) +
    (r.stats.proceedingCount || 0) +
    (r.stats.bookCount || 0) +
    (r.stats.thesisCount || 0)
  );
}

function getFilteredResearchers(): ResearcherSummary[] {
  const qInput = document.getElementById("search-q") as HTMLInputElement | null;
  const statusSelect = document.getElementById("filter-status") as HTMLSelectElement | null;
  const facSelect = document.getElementById("filter-faculty") as HTMLSelectElement | null;
  const deptSelect = document.getElementById("filter-department") as HTMLSelectElement | null;
  const titleSelect = document.getElementById("filter-title") as HTMLSelectElement | null;
  const extraSelect = document.getElementById("filter-extra") as HTMLSelectElement | null;
  const sortSelect = document.getElementById("sort-by") as HTMLSelectElement | null;

  const q = (qInput?.value || "").trim().toLocaleLowerCase("tr-TR");
  const st = statusSelect?.value || "all";
  const fac = facSelect?.value || "all";
  const dept = deptSelect?.value || "all";
  const title = titleSelect?.value || "all";
  const extra = extraSelect?.value || "all";
  const sortBy = sortSelect?.value || "updated_desc";

  const hasActiveFilter =
    Boolean(q) ||
    st !== "all" ||
    fac !== "all" ||
    dept !== "all" ||
    title !== "all" ||
    extra !== "all" ||
    sortBy !== "updated_desc";

  const resetBtn = document.getElementById("btn-reset-filters");
  if (resetBtn) resetBtn.hidden = !hasActiveFilter;

  const filtered = allResearchers.filter((r) => {
    if (st === "cv_uploaded") {
      if (r.workflowStatus !== "cv_uploaded" && r.workflowStatus !== "ai_generated") {
        return false;
      }
    } else if (st !== "all" && r.workflowStatus !== st) {
      return false;
    }

    if (fac !== "all" && r.faculty !== fac) return false;
    if (dept !== "all" && r.department !== dept) return false;
    if (title !== "all" && r.title !== title) return false;

    if (extra === "has_patent" && (r.stats.patentCount || 0) <= 0) return false;
    if (extra === "has_project" && (r.stats.projectCount || 0) <= 0) return false;
    if (extra === "has_article" && (r.stats.articleCount || 0) <= 0) return false;
    if (extra === "has_cv" && !r.latestCv) return false;

    if (!q) return true;

    const haystack = [
      r.title,
      r.fullName,
      r.faculty,
      r.department,
      r.scienceField,
      r.basicField,
      r.email,
      ...r.keywords,
      ...r.approvedConsultingAreas.map((a) => `${a.title} ${a.targetSectors.join(" ")}`),
    ]
      .filter(Boolean)
      .join(" ")
      .toLocaleLowerCase("tr-TR");

    return haystack.includes(q);
  });

  // Sort
  const sorted = [...filtered];
  switch (sortBy) {
    case "name_asc":
      sorted.sort((a, b) => a.fullName.localeCompare(b.fullName, "tr-TR"));
      break;
    case "name_desc":
      sorted.sort((a, b) => b.fullName.localeCompare(a.fullName, "tr-TR"));
      break;
    case "faculty_asc":
      sorted.sort((a, b) =>
        (a.faculty || "").localeCompare(b.faculty || "", "tr-TR") ||
        (a.department || "").localeCompare(b.department || "", "tr-TR")
      );
      break;
    case "outputs_desc":
      sorted.sort((a, b) => totalOutputsOf(b) - totalOutputsOf(a));
      break;
    case "outputs_asc":
      sorted.sort((a, b) => totalOutputsOf(a) - totalOutputsOf(b));
      break;
    case "articles_desc":
      sorted.sort((a, b) => (b.stats.articleCount || 0) - (a.stats.articleCount || 0));
      break;
    case "projects_desc":
      sorted.sort((a, b) => (b.stats.projectCount || 0) - (a.stats.projectCount || 0));
      break;
    case "patents_desc":
      sorted.sort((a, b) => (b.stats.patentCount || 0) - (a.stats.patentCount || 0));
      break;
    case "proceedings_desc":
      sorted.sort((a, b) => (b.stats.proceedingCount || 0) - (a.stats.proceedingCount || 0));
      break;
    case "theses_desc":
      sorted.sort((a, b) => (b.stats.thesisCount || 0) - (a.stats.thesisCount || 0));
      break;
    default:
      // updated_desc (default order from server)
      break;
  }

  // Update header sort indicators
  for (const btn of document.querySelectorAll<HTMLButtonElement>("button[data-sort-col]")) {
    const col = btn.dataset.sortCol;
    const arrow = btn.querySelector(".sort-arrow");
    const isName = col === "name" && (sortBy === "name_asc" || sortBy === "name_desc");
    const isFac = col === "faculty" && sortBy === "faculty_asc";
    const isOut = col === "outputs" && (sortBy === "outputs_desc" || sortBy === "outputs_asc");
    const active = isName || isFac || isOut;
    btn.classList.toggle("is-sorted", active);
    if (arrow) {
      if (sortBy === "name_asc" && col === "name") arrow.textContent = "↑";
      else if (sortBy === "name_desc" && col === "name") arrow.textContent = "↓";
      else if (sortBy === "faculty_asc" && col === "faculty") arrow.textContent = "↑";
      else if (sortBy === "outputs_desc" && col === "outputs") arrow.textContent = "↓";
      else if (sortBy === "outputs_asc" && col === "outputs") arrow.textContent = "↑";
      else arrow.textContent = "↕";
    }
  }

  return sorted;
}

function renderTable(): void {
  const tbody = document.getElementById("researchers-tbody");
  if (!tbody) return;

  const filtered = getFilteredResearchers();
  const totalFiltered = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
  if (currentPage > totalPages) currentPage = totalPages;
  if (currentPage < 1) currentPage = 1;

  const startIdx = (currentPage - 1) * pageSize;
  const pageItems = filtered.slice(startIdx, startIdx + pageSize);

  const pagBar = document.getElementById("pagination-bar");
  const pagInfo = document.getElementById("pagination-info");
  const pagLabel = document.getElementById("pagination-page-label");
  const prevBtn = document.getElementById("btn-page-prev") as HTMLButtonElement | null;
  const nextBtn = document.getElementById("btn-page-next") as HTMLButtonElement | null;

  if (pagBar) pagBar.hidden = totalFiltered <= 25 && pageSize >= 50;
  if (pagInfo) {
    pagInfo.textContent = `${totalFiltered} kayıttan ${startIdx + 1}-${Math.min(startIdx + pageSize, totalFiltered)} arası gösteriliyor`;
  }
  if (pagLabel) pagLabel.textContent = `${currentPage} / ${totalPages}`;
  if (prevBtn) prevBtn.disabled = currentPage <= 1;
  if (nextBtn) nextBtn.disabled = currentPage >= totalPages;

  // Update bulk selection bar & header checkbox
  const bulkBar = document.getElementById("bulk-action-bar");
  const bulkCnt = document.getElementById("bulk-selected-count");
  if (bulkBar && bulkCnt) {
    bulkBar.hidden = selectedIds.size === 0;
    bulkCnt.textContent = String(selectedIds.size);
  }
  const selectAllPage = document.getElementById("select-all-page") as HTMLInputElement | null;
  if (selectAllPage) {
    const allPageSelected =
      pageItems.length > 0 && pageItems.every((item) => selectedIds.has(item.id));
    selectAllPage.checked = allPageSelected;
  }

  if (allResearchers.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="empty-state">
          <strong style="color: var(--text); font-size: 0.95rem; display: block;">Kayıtlı akademisyen bulunmuyor</strong>
          <div style="margin-block: 0.3rem 1rem; font-size: 0.85rem;">AKBİS profil adresi ekleyebilir veya üst menüden "Tüm AKBİS'i Çek" ile tüm üniversiteyi içeri aktarabilirsiniz.</div>
          <button type="button" class="btn btn-primary btn-sm" data-open-add="true">
            + Akademisyen Ekle
          </button>
        </td>
      </tr>
    `;
    return;
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="empty-state">Arama veya filtre kriterlerine uygun akademisyen bulunamadı.</td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = pageItems
    .map((r) => {
      const areasHtml =
        r.approvedConsultingAreas.length > 0
          ? `<ol class="area-list">
              ${r.approvedConsultingAreas
                .map(
                  (a, idx) =>
                    `<li title="${escapeHtml(a.targetSectors.join(", "))}">
                       <span class="area-num">${String(idx + 1).padStart(2, "0")}.</span>
                       <span>${escapeHtml(a.title)}</span>
                     </li>`
                )
                .join("")}
            </ol>
            <div style="margin-block-start: 0.3rem;">
              <button type="button" class="prof-link" style="background:none; border:0; padding:0; cursor:pointer; font:inherit; font-size:0.74rem;" data-action="edit-consulting" data-id="${r.id}">
                <span>Alanları Düzenle</span>
                <span aria-hidden="true">✎</span>
              </button>
            </div>`
          : r.aiSuggestedAreas.length > 0
            ? `<span class="hint">${r.aiSuggestedAreas.length} alan önerildi · onay bekleniyor</span>
               <div style="margin-block-start: 0.25rem;">
                 <button type="button" class="prof-link" style="background:none; border:0; padding:0; cursor:pointer; font:inherit; font-size:0.74rem;" data-action="edit-consulting" data-id="${r.id}">
                   <span>İncele / Düzenle</span>
                   <span aria-hidden="true">✎</span>
                 </button>
               </div>`
            : `<span class="hint">—</span>`;

      const syncMeta =
        r.syncStatus === "error"
          ? `<div style="margin-block-start:0.3rem;"><span class="badge badge-red" title="${escapeHtml(r.syncError)}">Senkronizasyon Hatası</span></div>`
          : r.syncStatus === "pending" || r.syncStatus === "syncing"
            ? `<div style="margin-block-start:0.3rem;"><span class="badge badge-amber" title="${escapeHtml(r.syncError || "Yerel ajan bekleniyor")}">Yerel Ajan Bekleniyor</span></div>`
            : `<div class="hint" style="margin-block-start:0.25rem;">Güncelleme: ${escapeHtml(formatDateTr(r.lastSyncedAt))}</div>`;

      const cvBadge = r.latestCv
        ? `<div style="margin-block-start:0.35rem;">
             <a href="/api/admin/researchers/${r.id}/cv" target="_blank" rel="noopener" class="prof-link" title="${escapeHtml(r.latestCv.filename)}">
               <span>Özgeçmiş (CV)</span>
               <span aria-hidden="true">↗</span>
             </a>
           </div>`
        : "";

      const isChecked = selectedIds.has(r.id);
      return `
        <tr>
          <td style="width: 34px; padding-inline-end: 0.15rem;">
            <input type="checkbox" class="row-check" data-select-id="${r.id}" ${isChecked ? "checked" : ""} aria-label="${escapeHtml(r.fullName)} seç">
          </td>
          <th scope="row">
            <div class="prof-cell">
              ${renderAvatar(r)}
              <div style="min-inline-size: 0;">
                ${r.title ? `<span class="prof-title">${escapeHtml(r.title)}</span>` : ""}
                <div class="prof-name">${escapeHtml(r.fullName)}</div>
                <a href="${escapeHtml(r.akbisUrl)}" target="_blank" rel="noopener" class="prof-link">
                  <span>AKBİS</span>
                  <span aria-hidden="true">↗</span>
                </a>
              </div>
            </div>
          </th>
          <td style="max-inline-size: 220px;">
            <div style="font-weight: 500; font-size: 0.81rem; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeHtml(r.faculty || "")}">${escapeHtml(r.faculty || "—")}</div>
            <div class="hint" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeHtml(r.department || "")}">${escapeHtml(r.department || "")}</div>
            ${r.email ? `<div class="hint" style="font-size: 0.74rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(r.email)}</div>` : ""}
          </td>
          <td>
            <div class="metrics-compact">
              <span class="m-pill" title="Makale"><strong>${r.stats.articleCount}</strong> Mak</span>
              <span class="m-pill ${r.stats.projectCount > 0 ? "m-pill--accent" : ""}" title="Proje"><strong>${r.stats.projectCount}</strong> Prj</span>
              <span class="m-pill ${r.stats.patentCount > 0 ? "m-pill--accent" : ""}" title="Patent"><strong>${r.stats.patentCount}</strong> Pat</span>
              <span class="m-pill" title="Bildiri"><strong>${r.stats.proceedingCount}</strong> Bld</span>
              <span class="m-pill" title="Tez"><strong>${r.stats.thesisCount}</strong> Tez</span>
            </div>
          </td>
          <td>
            ${workflowBadge(r.workflowStatus)}
            ${cvBadge}
            ${r.syncStatus === "pending" || r.syncStatus === "syncing" || r.syncStatus === "error" ? syncMeta : ""}
          </td>
          <td>${areasHtml}</td>
          <td>
            <div class="row-actions">
              <button type="button" class="btn btn-soft-primary btn-sm" data-action="invite" data-id="${r.id}">
                ${r.inviteToken ? "Davet" : "Davet Et"}
              </button>
              <button type="button" class="btn btn-secondary btn-sm" data-action="detail" data-id="${r.id}">
                İncele
              </button>
              <button type="button" class="btn btn-secondary btn-icon" data-action="sync" data-id="${r.id}" title="AKBİS Verilerini Yenile" aria-label="AKBİS Verilerini Yenile">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
              </button>
              <button type="button" class="btn btn-danger btn-icon" data-action="delete" data-id="${r.id}" title="Kaydı Sil" aria-label="Kaydı Sil">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
              </button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

function renderCrawlBanner(crawl?: CrawlAllState): void {
  const banner = document.getElementById("crawl-progress-banner");
  const titleEl = document.getElementById("crawl-progress-title");
  const msgEl = document.getElementById("crawl-progress-msg");
  const pctEl = document.getElementById("crawl-progress-pct");
  const fillEl = document.getElementById("crawl-progress-fill");
  const cancelBtn = document.getElementById("btn-cancel-crawl");
  const dismissBtn = document.getElementById("btn-dismiss-crawl");
  if (!banner) return;

  if (!crawl || crawl.status === "idle" || (crawlDismissed && crawl.status !== "queued" && crawl.status !== "discovering" && crawl.status !== "running")) {
    banner.hidden = true;
    return;
  }

  const isActive =
    crawl.status === "queued" ||
    crawl.status === "discovering" ||
    crawl.status === "running";

  banner.hidden = false;
  if (cancelBtn) cancelBtn.hidden = !isActive;
  if (dismissBtn) dismissBtn.hidden = isActive;

  const pct =
    crawl.total > 0
      ? Math.min(100, Math.round(((crawl.completed + crawl.failed) / crawl.total) * 100))
      : crawl.status === "completed"
        ? 100
        : 5;

  if (titleEl) {
    titleEl.textContent =
      crawl.status === "queued"
        ? "AKBİS Toplu Çekim Sıraya Alındı"
        : crawl.status === "discovering"
          ? "AKBİS Fakülte ve Birimler Taranıyor..."
          : crawl.status === "running"
            ? `AKBİS Toplu Çekim Devam Ediyor (${crawl.completed} / ${crawl.total})`
            : crawl.status === "completed"
              ? "AKBİS Toplu Çekim Tamamlandı"
              : crawl.status === "cancelled"
                ? "AKBİS Toplu Çekim Durduruldu"
                : "AKBİS Toplu Çekim Hatası";
  }

  if (msgEl) {
    msgEl.textContent = crawl.currentName
      ? `${crawl.message} — Son: ${crawl.currentName}`
      : crawl.message;
  }
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (fillEl) fillEl.style.width = `${pct}%`;
}

async function loadOverview(): Promise<void> {
  const authRes = await fetch("/api/admin/auth/status");
  const authJson = await authRes.json();

  const loginSection = document.getElementById("login-section");
  const dashContent = document.getElementById("dashboard-content");
  const logoutBtn = document.getElementById("btn-logout");
  const topbarActions = document.getElementById("topbar-actions-group");

  if (authJson.authEnabled && !authJson.authenticated) {
    if (loginSection) loginSection.hidden = false;
    if (dashContent) dashContent.hidden = true;
    if (logoutBtn) logoutBtn.hidden = true;
    if (topbarActions) topbarActions.hidden = true;
    return;
  }

  if (loginSection) loginSection.hidden = true;
  if (dashContent) dashContent.hidden = false;
  if (topbarActions) topbarActions.hidden = false;
  if (logoutBtn) logoutBtn.hidden = !authJson.authEnabled;
  const agentPwdField = document.getElementById("agent-password-field");
  if (agentPwdField) agentPwdField.hidden = !authJson.authEnabled;

  const res = await fetch("/api/admin/overview");
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    showStatus(err.error || "Panel bilgileri alınamadı.", "error");
    return;
  }
  const data = (await res.json()) as OverviewResponse;
  allResearchers = data.researchers;
  // Prune any selected IDs that no longer exist
  const validSet = new Set(allResearchers.map((r) => r.id));
  for (const id of Array.from(selectedIds)) {
    if (!validSet.has(id)) selectedIds.delete(id);
  }
  renderKpis(data);
  populateFilterOptions();
  renderCrawlBanner(data.crawlAll);
  renderTable();

  const isCrawling =
    data.crawlAll &&
    (data.crawlAll.status === "queued" ||
      data.crawlAll.status === "discovering" ||
      data.crawlAll.status === "running");

  const hasPending = allResearchers.some(
    (r) => r.syncStatus === "pending" || r.syncStatus === "syncing"
  );
  if (pendingPollTimer) {
    window.clearTimeout(pendingPollTimer);
    pendingPollTimer = undefined;
  }
  if (hasPending || isCrawling) {
    pendingPollTimer = window.setTimeout(() => {
      loadOverview().catch(() => {});
    }, isCrawling ? 3000 : 5000);
  }
}

async function openInviteDialog(
  researcherId: number,
  regenerate = false
): Promise<void> {
  const researcher = allResearchers.find((r) => r.id === researcherId);
  if (!researcher) return;

  const res = await fetch(`/api/admin/researchers/${researcherId}/invite`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ regenerate }),
  });
  const json = await res.json();
  if (!res.ok) {
    showStatus(json.error || "Davet linki oluşturulamadı.", "error");
    return;
  }

  activeInviteResearcherId = researcherId;
  const urlCode = document.getElementById("invite-url-code");
  const openBtn = document.getElementById(
    "btn-open-invite"
  ) as HTMLAnchorElement | null;
  const templateBox = document.getElementById(
    "invite-message-template"
  ) as HTMLTextAreaElement | null;

  const fullTitle = `${researcher.title ? researcher.title + " " : ""}${researcher.fullName}`;
  if (urlCode) urlCode.textContent = json.inviteUrl;
  if (openBtn) openBtn.href = json.inviteUrl;
  if (templateBox) {
    templateBox.value = `Sayın ${fullTitle},\n\nÜniversite-Sanayi İşbirliği çalışmalarımız kapsamında AKBİS akademik profiliniz sistemimize aktarılmıştır. Güncel özgeçmişinizi (CV) yükleyerek sanayiye danışmanlık verebileceğiniz öncelikli alanları onaylamak ve düzenlemek için aşağıdaki bağlantıyı kullanabilirsiniz:\n\n${json.inviteUrl}\n\nKatkılarınız için teşekkür ederiz.\nGAUN TargeT Teknoloji Transfer Ofisi`;
  }

  const dlg = document.getElementById("invite-dialog") as HTMLDialogElement | null;
  if (dlg && !dlg.open) {
    dlg.showModal();
  }
  await loadOverview();
}

function renderConsultingAreaList(
  areas: ConsultingArea[],
  emptyText: string
): string {
  if (!areas.length) {
    return `<p class="hint">${escapeHtml(emptyText)}</p>`;
  }
  return `<ul class="detail-list">
    ${areas
      .map((a, idx) => {
        const srcBadge =
          a.source === "professor_added"
            ? `<span class="badge badge-navy">Akademisyen Ekledi</span>`
            : a.source === "professor_edited"
              ? `<span class="badge badge-amber">Akademisyen Düzenledi</span>`
              : a.source === "admin_added"
                ? `<span class="badge badge-navy">TTO Ekledi</span>`
                : a.source === "admin_edited"
                  ? `<span class="badge badge-amber">TTO Düzenledi</span>`
                  : `<span class="badge badge-neutral">Sistem Önerisi</span>`;
        return `
          <li class="detail-item">
            <div style="display:flex; justify-content:space-between; gap:0.5rem; flex-wrap:wrap; margin-block-end:0.3rem;">
              <strong>${idx + 1}. ${escapeHtml(a.title)}</strong>
              ${srcBadge}
            </div>
            <div style="font-size:0.9rem; margin-block-end:0.45rem;">${escapeHtml(a.description)}</div>
            ${
              a.targetSectors.length
                ? `<div class="stat-pills" style="margin-block-end:0.35rem;">
                     ${a.targetSectors.map((s) => `<span class="badge badge-blue">${escapeHtml(s)}</span>`).join("")}
                   </div>`
                : ""
            }
            ${a.evidence ? `<div class="hint"><strong>Dayanak:</strong> ${escapeHtml(a.evidence)}</div>` : ""}
          </li>
        `;
      })
      .join("")}
  </ul>`;
}

function startAdminConsultingEdit(r: ResearcherDetail): void {
  isEditingDetailConsulting = true;
  const seed =
    r.approvedConsultingAreas.length > 0
      ? r.approvedConsultingAreas
      : r.aiSuggestedAreas;
  adminWorkingAreas =
    seed.length > 0
      ? seed.map((a) => ({
          ...a,
          targetSectors: [...a.targetSectors],
        }))
      : [
          {
            id: makeAreaId(),
            title: "",
            description: "",
            targetSectors: [],
            evidence: "",
            source: "admin_added",
          },
        ];
  adminWorkingNotes = r.professorNotes || "";
}

function syncAdminAreasFromDom(root: HTMLElement): void {
  const cards = root.querySelectorAll<HTMLElement>(
    "#admin-areas-editor-list .consulting-card"
  );
  const next: ConsultingArea[] = [];

  cards.forEach((card) => {
    const id = card.dataset.areaId || makeAreaId();
    const origSource =
      (card.dataset.source as ConsultingArea["source"]) || "admin_added";
    const origTitle = card.dataset.origTitle || "";
    const origDesc = card.dataset.origDesc || "";
    const origSectors = card.dataset.origSectors || "";
    const evidence = card.dataset.evidence || "";

    const title = (
      card.querySelector<HTMLInputElement>('input[name="admin_area_title"]')
        ?.value || ""
    ).trim();
    const description = (
      card.querySelector<HTMLTextAreaElement>(
        'textarea[name="admin_area_desc"]'
      )?.value || ""
    ).trim();
    const sectorsRaw =
      card.querySelector<HTMLInputElement>('input[name="admin_area_sectors"]')
        ?.value || "";
    const targetSectors = sectorsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    let nextSource: ConsultingArea["source"] = origSource;
    if (
      origSource !== "admin_added" &&
      (title !== origTitle ||
        description !== origDesc ||
        targetSectors.join(", ") !== origSectors)
    ) {
      nextSource = "admin_edited";
    }

    next.push({
      id,
      title,
      description,
      targetSectors,
      evidence,
      source: nextSource,
    });
  });

  adminWorkingAreas = next;
  const notesEl = root.querySelector<HTMLTextAreaElement>(
    'textarea[name="admin_professor_notes"]'
  );
  if (notesEl) {
    adminWorkingNotes = notesEl.value;
  }
}

async function commitAdminConsultingSave(payload: {
  researcherId: number;
  areas: ConsultingArea[];
  professorNotes: string | null;
}): Promise<void> {
  const saveBtn = document.getElementById(
    "btn-admin-save-consulting"
  ) as HTMLButtonElement | null;
  if (saveBtn) saveBtn.disabled = true;

  try {
    const res = await fetch(
      `/api/admin/researchers/${payload.researcherId}/consulting-areas`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          areas: payload.areas,
          professorNotes: payload.professorNotes,
        }),
      }
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      showStatus(
        json.error || "Danışmanlık alanları güncellenemedi.",
        "error"
      );
      return;
    }

    if (json.researcher) {
      activeDetailResearcher = json.researcher as ResearcherDetail;
    }
    isEditingDetailConsulting = false;
    renderAdminConsultingSection();
    showStatus("Danışmanlık alanları başarıyla güncellendi.", "success");
    await loadOverview();
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

function renderAdminConsultingSection(): void {
  const host = document.getElementById("admin-consulting-section");
  const r = activeDetailResearcher;
  if (!host || !r) return;

  const tabBtn = document.getElementById("tab-consulting");
  if (tabBtn) {
    tabBtn.textContent = `Danışmanlık & CV (${r.approvedConsultingAreas.length || r.aiSuggestedAreas.length})`;
  }

  const hasProfessorApproved =
    r.workflowStatus === "approved" || r.approvedConsultingAreas.length > 0;

  if (!isEditingDetailConsulting) {
    host.innerHTML = `
      <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.65rem; margin-block:1rem 0.6rem;">
        <h3 id="admin-consulting-heading" style="font-size:1rem; margin:0;">Onaylanan Sanayi Danışmanlık Alanları</h3>
        <button type="button" id="btn-admin-start-edit-consulting" class="btn btn-secondary btn-sm">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
          <span>${hasProfessorApproved ? "Danışmanlık Alanlarını Düzenle" : "Danışmanlık Alanlarını Belirle / Düzenle"}</span>
        </button>
      </div>
      ${renderConsultingAreaList(
        r.approvedConsultingAreas,
        "Akademisyen henüz danışmanlık alanı seçimini onaylayıp kaydetmedi."
      )}
      ${
        r.professorNotes
          ? `<div class="detail-item" style="margin-block-start:1rem;">
               <strong>Akademisyen / TTO Ek Notu &amp; Altyapı Bilgisi</strong>
               <div>${escapeHtml(r.professorNotes)}</div>
             </div>`
          : ""
      }
      ${
        r.aiSuggestedAreas.length > 0
          ? `<details style="margin-block-start:1.25rem;">
               <summary style="cursor:pointer; font-weight:600; color:var(--text-muted);">
                 İlk Yapay Zeka Top 5 Önerisini Gör (${r.aiSuggestedAreas.length})
               </summary>
               <div style="margin-block-start:0.75rem;">
                 ${renderConsultingAreaList(r.aiSuggestedAreas, "")}
               </div>
             </details>`
          : ""
      }
    `;

    document
      .getElementById("btn-admin-start-edit-consulting")
      ?.addEventListener("click", () => {
        startAdminConsultingEdit(r);
        renderAdminConsultingSection();
      });
    return;
  }

  const cardsHtml =
    adminWorkingAreas.length === 0
      ? `<div class="empty-state" style="border: 1.5px dashed var(--border); border-radius: var(--radius-md); margin-block-end: 0.85rem; padding: 1.25rem;">
           Listede danışmanlık alanı kalmadı. Kaydederseniz onaylı liste temizlenir veya <strong>"+ Yeni Danışmanlık Alanı Ekle"</strong> ile yeni alan ekleyebilirsiniz.
         </div>`
      : adminWorkingAreas
          .map((area, idx) => {
            const titleId = `adm-area-title-${area.id}`;
            const descId = `adm-area-desc-${area.id}`;
            const secId = `adm-area-sec-${area.id}`;
            const badgeHtml =
              area.source === "professor_added"
                ? `<span class="badge badge-navy">Akademisyen Ekledi</span>`
                : area.source === "professor_edited"
                  ? `<span class="badge badge-amber">Akademisyen Düzenledi</span>`
                  : area.source === "admin_added"
                    ? `<span class="badge badge-navy">TTO Ekledi</span>`
                    : area.source === "admin_edited"
                      ? `<span class="badge badge-amber">TTO Düzenledi</span>`
                      : `<span class="badge badge-neutral">Sistem Önerisi</span>`;

            return `
              <div
                class="consulting-card"
                data-area-id="${escapeHtml(area.id)}"
                data-source="${escapeHtml(area.source)}"
                data-orig-title="${escapeHtml(area.title)}"
                data-orig-desc="${escapeHtml(area.description)}"
                data-orig-sectors="${escapeHtml(area.targetSectors.join(", "))}"
                data-evidence="${escapeHtml(area.evidence)}"
              >
                <div class="consulting-card-header">
                  <div style="display:flex; align-items:center; gap:0.5rem;">
                    <strong style="font-size:0.94rem;">${idx + 1}. Danışmanlık Alanı</strong>
                    ${badgeHtml}
                  </div>
                  <button
                    type="button"
                    class="btn btn-danger btn-sm"
                    data-admin-remove-area="${escapeHtml(area.id)}"
                  >
                    Bu Alanı Sil
                  </button>
                </div>

                <div class="field">
                  <label for="${escapeHtml(titleId)}">
                    Danışmanlık Alanı Başlığı <span class="req-star" aria-hidden="true">*</span>
                  </label>
                  <input
                    type="text"
                    id="${escapeHtml(titleId)}"
                    name="admin_area_title"
                    required
                    minlength="3"
                    value="${escapeHtml(area.title)}"
                    placeholder="Örn: Teknik Tekstillerde Güç Tutuşurluk ve Performans Testleri"
                  >
                </div>

                <div class="field">
                  <label for="${escapeHtml(descId)}">
                    Sanayi Uygulama Kapsamı / Açıklama <span class="req-star" aria-hidden="true">*</span>
                  </label>
                  <textarea
                    id="${escapeHtml(descId)}"
                    name="admin_area_desc"
                    rows="3"
                    required
                    minlength="5"
                    placeholder="Firmalara sunulabilecek Ar-Ge, ürün geliştirme, test veya teknik danışmanlık kapsamı..."
                  >${escapeHtml(area.description)}</textarea>
                </div>

                <div class="field" style="margin-block-end: ${area.evidence ? "0.55rem" : "0"};">
                  <label for="${escapeHtml(secId)}">Hedef Sanayi Sektörleri (Virgülle Ayırın)</label>
                  <input
                    type="text"
                    id="${escapeHtml(secId)}"
                    name="admin_area_sectors"
                    value="${escapeHtml(area.targetSectors.join(", "))}"
                    placeholder="Örn: Tekstil ve Halı Sanayi, Kompozit Malzemeler, Otomotiv"
                  >
                </div>

                ${
                  area.evidence
                    ? `<div class="evidence-callout"><strong>AKBİS / CV Dayanağı:</strong> ${escapeHtml(area.evidence)}</div>`
                    : ""
                }
              </div>
            `;
          })
          .join("");

  const warningBannerHtml = hasProfessorApproved
    ? `<div style="margin-block-end: 0.9rem; padding: 0.75rem 0.95rem; border-radius: var(--radius-sm); background: var(--warn-bg); border: 1px solid var(--warn-border); color: var(--warn); font-size: 0.84rem; font-weight: 500;">
         <strong>Uyarı:</strong> Bu danışmanlık alanları akademisyen tarafından seçilip onaylanmış son halidir. Kaydettiğinizde onaylı danışmanlık listesi güncellenecektir.
       </div>`
    : "";

  host.innerHTML = `
    <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.65rem; margin-block:1rem 0.65rem;">
      <h3 id="admin-consulting-heading" style="font-size:1rem; margin:0;">Danışmanlık Alanlarını Düzenle (Yönetici)</h3>
      <div style="display:flex; flex-wrap:wrap; gap:0.45rem;">
        ${
          r.aiSuggestedAreas.length > 0
            ? `<button type="button" id="btn-admin-load-ai-areas" class="btn btn-secondary btn-sm">Önerilen Top 5'i Aktar</button>`
            : ""
        }
        <button type="button" id="btn-admin-cancel-consulting" class="btn btn-secondary btn-sm">Vazgeç</button>
      </div>
    </div>

    ${warningBannerHtml}

    <form id="admin-consulting-form" action="#" method="POST" aria-labelledby="admin-consulting-heading">
      <div id="admin-areas-editor-list">${cardsHtml}</div>

      <div style="margin-block: 0.65rem 1rem;">
        <button type="button" id="btn-admin-add-area" class="btn btn-secondary btn-sm">
          + Yeni Danışmanlık Alanı Ekle
        </button>
      </div>

      <div class="field">
        <label for="admin-professor-notes">Akademisyen / TTO Ek Notu ve Altyapı Bilgisi</label>
        <textarea
          id="admin-professor-notes"
          name="admin_professor_notes"
          rows="2"
          placeholder="Laboratuvar, test altyapısı veya danışmanlık kapsamına dair ek notlar..."
        >${escapeHtml(adminWorkingNotes)}</textarea>
      </div>

      <div style="display:flex; flex-wrap:wrap; justify-content:flex-end; gap:0.55rem; padding-block-start:0.5rem; border-block-start:1px solid var(--border-subtle);">
        <button type="button" id="btn-admin-cancel-consulting-bottom" class="btn btn-secondary">Vazgeç</button>
        <button type="submit" id="btn-admin-save-consulting" class="btn btn-primary">Değişiklikleri Kaydet</button>
      </div>
    </form>
  `;

  const cancelEdit = () => {
    isEditingDetailConsulting = false;
    renderAdminConsultingSection();
  };

  document
    .getElementById("btn-admin-cancel-consulting")
    ?.addEventListener("click", cancelEdit);
  document
    .getElementById("btn-admin-cancel-consulting-bottom")
    ?.addEventListener("click", cancelEdit);

  document
    .getElementById("btn-admin-load-ai-areas")
    ?.addEventListener("click", () => {
      syncAdminAreasFromDom(host);
      adminWorkingAreas = r.aiSuggestedAreas.map((a) => ({
        ...a,
        targetSectors: [...a.targetSectors],
      }));
      renderAdminConsultingSection();
    });

  document
    .getElementById("btn-admin-add-area")
    ?.addEventListener("click", () => {
      syncAdminAreasFromDom(host);
      adminWorkingAreas.push({
        id: makeAreaId(),
        title: "",
        description: "",
        targetSectors: [],
        evidence: "",
        source: "admin_added",
      });
      renderAdminConsultingSection();
      const lastInput = host.querySelector<HTMLInputElement>(
        "#admin-areas-editor-list .consulting-card:last-child input[name='admin_area_title']"
      );
      lastInput?.focus();
    });

  host
    .querySelector("#admin-areas-editor-list")
    ?.addEventListener("click", (e) => {
      const rmBtn = (e.target as HTMLElement).closest<HTMLButtonElement>(
        "button[data-admin-remove-area]"
      );
      if (!rmBtn) return;
      const areaId = rmBtn.dataset.adminRemoveArea;
      if (!areaId) return;
      syncAdminAreasFromDom(host);
      adminWorkingAreas = adminWorkingAreas.filter((a) => a.id !== areaId);
      renderAdminConsultingSection();
    });

  const form = document.getElementById(
    "admin-consulting-form"
  ) as HTMLFormElement | null;
  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!form.checkValidity()) {
      form.reportValidity();
      const firstInvalid = form.querySelector<HTMLElement>(":invalid");
      firstInvalid?.focus();
      return;
    }

    syncAdminAreasFromDom(host);
    const payload = {
      researcherId: r.id,
      areas: adminWorkingAreas,
      professorNotes: adminWorkingNotes.trim() || null,
    };

    if (hasProfessorApproved) {
      pendingConsultingSavePayload = payload;
      const fullTitle = `${r.title ? r.title + " " : ""}${r.fullName}`;
      const confirmTxt = document.getElementById("confirm-consulting-text");
      if (confirmTxt) {
        confirmTxt.textContent = `Bu danışmanlık alanları ${fullTitle} tarafından seçilip onaylanmıştır. Akademisyenin seçtiği bu alanları değiştirmek istediğinize emin misiniz?`;
      }
      const confirmDlg = document.getElementById(
        "confirm-consulting-dialog"
      ) as HTMLDialogElement | null;
      if (confirmDlg) {
        confirmDlg.returnValue = "";
        confirmDlg.showModal();
      }
      return;
    }

    await commitAdminConsultingSave(payload);
  });
}

function wireDetailTabs(container: HTMLElement): void {
  const tabs = Array.from(
    container.querySelectorAll<HTMLButtonElement>('[role="tab"]')
  );
  const panels = Array.from(
    container.querySelectorAll<HTMLElement>('[role="tabpanel"]')
  );

  const selectTab = (nextTab: HTMLButtonElement, moveFocus = false) => {
    for (const t of tabs) {
      const selected = t === nextTab;
      t.setAttribute("aria-selected", selected ? "true" : "false");
      t.tabIndex = selected ? 0 : -1;
    }
    const targetId = nextTab.id;
    for (const p of panels) {
      const active = p.getAttribute("aria-labelledby") === targetId;
      if (active) {
        p.removeAttribute("hidden");
        p.tabIndex = 0;
      } else {
        p.setAttribute("hidden", "until-found");
        p.removeAttribute("tabindex");
      }
    }
    nextTab.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
    if (moveFocus) nextTab.focus();
  };

  for (const tab of tabs) {
    tab.addEventListener("click", () => selectTab(tab, false));
    tab.addEventListener("keydown", (e) => {
      const idx = tabs.indexOf(tab);
      if (idx === -1) return;
      let nextIdx = -1;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
      else if (e.key === "ArrowLeft")
        nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = tabs.length - 1;

      if (nextIdx !== -1) {
        e.preventDefault();
        selectTab(tabs[nextIdx], true);
      }
    });
  }

  // Sync tab selection when find-in-page reveals a hidden="until-found" panel
  for (const panel of panels) {
    panel.addEventListener("beforematch", () => {
      const tabId = panel.getAttribute("aria-labelledby");
      const matchingTab = tabs.find((t) => t.id === tabId);
      if (matchingTab) selectTab(matchingTab, false);
    });
  }
}

async function openDetailDialog(
  researcherId: number,
  options?: { startEditingConsulting?: boolean }
): Promise<void> {
  const res = await fetch(`/api/admin/researchers/${researcherId}`);
  const json = await res.json();
  if (!res.ok) {
    showStatus(json.error || "Detay yüklenemedi.", "error");
    return;
  }

  const r = json.researcher as ResearcherDetail;
  activeDetailResearcher = r;
  if (options?.startEditingConsulting) {
    startAdminConsultingEdit(r);
  } else {
    isEditingDetailConsulting = false;
  }
  const d = r.akbisData;

  const titleEl = document.getElementById("detail-dialog-title");
  const subEl = document.getElementById("detail-dialog-subtitle");
  const bodyEl = document.getElementById("detail-dialog-body");
  if (!titleEl || !subEl || !bodyEl) return;

  titleEl.textContent = `${r.title ? r.title + " " : ""}${r.fullName}`;
  subEl.textContent = [r.university, r.faculty, r.department]
    .filter(Boolean)
    .join(" • ");

  const cvSectionHtml = r.latestCv
    ? `<div class="detail-item" style="margin-block-end:1rem;">
         <strong>Yüklenen Güncel CV: ${escapeHtml(r.latestCv.filename)}</strong>
         <div class="detail-meta">Boyut: ${formatBytes(r.latestCv.fileSize)} • Yüklenme: ${escapeHtml(formatDateTr(r.latestCv.uploadedAt))}</div>
         <a href="/api/admin/researchers/${r.id}/cv" target="_blank" rel="noopener" class="btn btn-primary btn-sm">
           CV Dosyasını Görüntüle / İndir
         </a>
       </div>`
    : `<p class="hint">Akademisyen henüz güncel CV yüklemedi.</p>`;

  const photoHtml = r.photoUrl
    ? `<img src="${escapeHtml(r.photoUrl)}" alt="${escapeHtml(r.fullName)}" style="inline-size: 76px; block-size: 76px; border-radius: 8px; object-fit: cover; border: 1px solid var(--border); flex: none; background: var(--surface-muted);">`
    : `<div class="avatar" style="inline-size: 76px; block-size: 76px; border-radius: 8px; font-size: 1.35rem;">${escapeHtml(initialsOf(r.fullName))}</div>`;

  bodyEl.innerHTML = `
    <div style="display: flex; flex-wrap: wrap; gap: 1.1rem; align-items: flex-start; padding: 1rem; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface-subtle); margin-block-end: 1rem;">
      ${photoHtml}
      <div style="flex: 1 1 320px; min-inline-size: 0;">
        <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; margin-block-end: 0.45rem;">
          <div>
            ${r.title ? `<span style="font-size: 0.76rem; font-weight: 600; color: var(--navy); text-transform: uppercase; letter-spacing: 0.03em;">${escapeHtml(r.title)}</span>` : ""}
            <div style="font-size: 1.05rem; font-weight: 700; color: var(--text);">${escapeHtml(r.fullName)}</div>
          </div>
          <a href="${escapeHtml(r.akbisUrl)}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">
            AKBİS Profilini Aç ↗
          </a>
        </div>

        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 0.4rem 1rem; font-size: 0.83rem; color: var(--text-secondary); margin-block-end: 0.65rem;">
          <div><span style="color: var(--text-muted);">Üniversite:</span> <strong>${escapeHtml(r.university || "—")}</strong></div>
          <div><span style="color: var(--text-muted);">Fakülte:</span> <strong>${escapeHtml(r.faculty || "—")}</strong></div>
          <div><span style="color: var(--text-muted);">Bölüm:</span> <strong>${escapeHtml(r.department || "—")}</strong></div>
          <div><span style="color: var(--text-muted);">Bilim Alanı:</span> <strong>${escapeHtml(r.scienceField || r.basicField || "—")}</strong></div>
          <div><span style="color: var(--text-muted);">E-posta:</span> <strong>${escapeHtml(r.email || "—")}</strong></div>
          <div><span style="color: var(--text-muted);">Telefon:</span> <strong>${escapeHtml(r.phone || "—")}</strong></div>
        </div>

        <div style="display:flex; flex-wrap:wrap; gap:0.38rem;">
          ${r.basicField ? `<span class="badge badge-navy">${escapeHtml(r.basicField)}</span>` : ""}
          ${r.keywords.map((k) => `<span class="badge badge-neutral">${escapeHtml(k)}</span>`).join("")}
          ${r.externalLinks.map((l) => `<a href="${escapeHtml(l.url)}" target="_blank" rel="noopener" class="badge badge-green" style="text-decoration:none;">${escapeHtml(l.label)} ↗</a>`).join("")}
        </div>
      </div>
    </div>

    <div class="tablist-scroller" role="tablist" aria-label="Akademisyen AKBİS ve Danışmanlık Bölümleri">
      <button type="button" role="tab" id="tab-consulting" aria-selected="true" tabindex="0">
        Danışmanlık &amp; CV (${r.approvedConsultingAreas.length || r.aiSuggestedAreas.length})
      </button>
      <button type="button" role="tab" id="tab-projects" aria-selected="false" tabindex="-1">
        Projeler (${d.projects.length})
      </button>
      <button type="button" role="tab" id="tab-patents" aria-selected="false" tabindex="-1">
        Patentler (${d.patents.length})
      </button>
      <button type="button" role="tab" id="tab-articles" aria-selected="false" tabindex="-1">
        Makaleler (${d.articles.length})
      </button>
      <button type="button" role="tab" id="tab-proceedings" aria-selected="false" tabindex="-1">
        Bildiriler (${d.proceedings.length})
      </button>
      <button type="button" role="tab" id="tab-books" aria-selected="false" tabindex="-1">
        Kitaplar (${d.books.length})
      </button>
      <button type="button" role="tab" id="tab-theses" aria-selected="false" tabindex="-1">
        Tezler (${d.theses.length})
      </button>
      <button type="button" role="tab" id="tab-courses" aria-selected="false" tabindex="-1">
        Dersler (${d.courses.length})
      </button>
      <button type="button" role="tab" id="tab-bio" aria-selected="false" tabindex="-1">
        Eğitim, Ödül &amp; Görevler
      </button>
    </div>

    <!-- Panel 1: Consulting & CV -->
    <div role="tabpanel" aria-labelledby="tab-consulting" tabindex="0">
      <div class="tabpanel-inner">
        ${cvSectionHtml}
        <div id="admin-consulting-section"></div>
      </div>
    </div>

    <!-- Panel 2: Projects -->
    <div role="tabpanel" aria-labelledby="tab-projects" hidden="until-found">
      <div class="tabpanel-inner">
        ${
          d.projects.length
            ? `<ul class="detail-list">${d.projects
                .map(
                  (p) => `<li class="detail-item">
                    <strong>${p.index}. ${escapeHtml(p.title)}</strong>
                    <div class="detail-meta">${escapeHtml(p.dateRange)} • ${escapeHtml(p.projectType)}</div>
                    <div class="stat-pills">${p.badges.map((b) => `<span class="badge badge-blue">${escapeHtml(b)}</span>`).join("")}</div>
                  </li>`
                )
                .join("")}</ul>`
            : `<p class="hint">Kayıtlı proje bulunmuyor.</p>`
        }
      </div>
    </div>

    <!-- Panel 3: Patents -->
    <div role="tabpanel" aria-labelledby="tab-patents" hidden="until-found">
      <div class="tabpanel-inner">
        ${
          d.patents.length
            ? `<ul class="detail-list">${d.patents
                .map(
                  (p) => `<li class="detail-item">
                    <strong>${p.index}. ${escapeHtml(p.title)}</strong>
                    <div class="detail-meta">Başvuru: ${escapeHtml(p.applicants)} | Buluş Sahipleri: ${escapeHtml(p.inventors)}</div>
                    <div class="detail-meta">${escapeHtml(p.patentInfo)}</div>
                    <div class="stat-pills">${p.badges.map((b) => `<span class="badge badge-amber">${escapeHtml(b)}</span>`).join("")}</div>
                  </li>`
                )
                .join("")}</ul>`
            : `<p class="hint">Kayıtlı patent bulunmuyor.</p>`
        }
      </div>
    </div>

    <!-- Panel 4: Articles -->
    <div role="tabpanel" aria-labelledby="tab-articles" hidden="until-found">
      <div class="tabpanel-inner">
        ${
          d.articles.length
            ? `<ul class="detail-list">${d.articles
                .map(
                  (a) => `<li class="detail-item">
                    <strong>${a.index}. ${escapeHtml(a.title)}</strong>
                    <div class="detail-meta">${escapeHtml(a.authors)}</div>
                    <div class="detail-meta"><em>${escapeHtml(a.journal)}</em> • ${escapeHtml(a.publicationInfo)}</div>
                    <div class="stat-pills">${a.badges.map((b) => `<span class="badge badge-neutral">${escapeHtml(b)}</span>`).join("")}</div>
                  </li>`
                )
                .join("")}</ul>`
            : `<p class="hint">Kayıtlı makale bulunmuyor.</p>`
        }
      </div>
    </div>

    <!-- Panel 5: Proceedings -->
    <div role="tabpanel" aria-labelledby="tab-proceedings" hidden="until-found">
      <div class="tabpanel-inner">
        ${
          d.proceedings.length
            ? `<ul class="detail-list">${d.proceedings
                .map(
                  (pr) => `<li class="detail-item">
                    <strong>${pr.index}. ${escapeHtml(pr.title)}</strong>
                    <div class="detail-meta">${escapeHtml(pr.authors)}</div>
                    <div class="detail-meta">${escapeHtml(pr.conference)} • ${escapeHtml(pr.venueAndDate)}</div>
                    <div class="stat-pills">${pr.badges.map((b) => `<span class="badge badge-neutral">${escapeHtml(b)}</span>`).join("")}</div>
                  </li>`
                )
                .join("")}</ul>`
            : `<p class="hint">Kayıtlı bildiri bulunmuyor.</p>`
        }
      </div>
    </div>

    <!-- Panel 6: Books -->
    <div role="tabpanel" aria-labelledby="tab-books" hidden="until-found">
      <div class="tabpanel-inner">
        ${
          d.books.length
            ? `<ul class="detail-list">${d.books
                .map(
                  (b) => `<li class="detail-item">
                    <strong>${b.index}. ${escapeHtml(b.title)}</strong>
                    ${b.chapterTitle ? `<div class="detail-meta">Bölüm: ${escapeHtml(b.chapterTitle)}</div>` : ""}
                    <div class="detail-meta">${escapeHtml(b.authors)} • ${escapeHtml(b.publisherInfo)}</div>
                  </li>`
                )
                .join("")}</ul>`
            : `<p class="hint">Kayıtlı kitap bulunmuyor.</p>`
        }
      </div>
    </div>

    <!-- Panel 7: Theses -->
    <div role="tabpanel" aria-labelledby="tab-theses" hidden="until-found">
      <div class="tabpanel-inner">
        ${
          d.theses.length
            ? `<ul class="detail-list">${d.theses
                .map(
                  (t) => `<li class="detail-item">
                    <strong>[${escapeHtml(t.level)}] ${escapeHtml(t.title)}</strong>
                    <div class="detail-meta">Öğrenci: ${escapeHtml(t.studentName)} • Yıl: ${escapeHtml(t.year)} • Durum: ${escapeHtml(t.status)}</div>
                  </li>`
                )
                .join("")}</ul>`
            : `<p class="hint">Kayıtlı yönetilen tez bulunmuyor.</p>`
        }
      </div>
    </div>

    <!-- Panel 8: Courses -->
    <div role="tabpanel" aria-labelledby="tab-courses" hidden="until-found">
      <div class="tabpanel-inner">
        ${
          d.courses.length
            ? `<ul class="detail-list">${d.courses
                .map(
                  (c) => `<li class="detail-item">
                    <strong>[${escapeHtml(c.level)}] ${escapeHtml(c.courseName)}</strong>
                    <div class="detail-meta">Dönem: ${escapeHtml(c.term)} • Dil: ${escapeHtml(c.language)} • Saat: ${escapeHtml(c.hours)}</div>
                  </li>`
                )
                .join("")}</ul>`
            : `<p class="hint">Kayıtlı ders bulunmuyor.</p>`
        }
      </div>
    </div>

    <!-- Panel 9: Education, Academic History, Awards, Memberships, Admin Duties -->
    <div role="tabpanel" aria-labelledby="tab-bio" hidden="until-found">
      <div class="tabpanel-inner">
        <h3 style="font-size:0.98rem; margin-block:0 0.5rem;">Eğitim Bilgileri</h3>
        <ul class="detail-list" style="margin-block-end:1.25rem;">
          ${d.education
            .map(
              (e) => `<li class="detail-item">
                <strong>${escapeHtml(e.degree)} (${escapeHtml(e.years)})</strong>
                <div class="detail-meta">${escapeHtml(e.university)} • ${escapeHtml(e.facultyOrInstitute)} • ${escapeHtml(e.departmentOrProgram)}</div>
              </li>`
            )
            .join("") || `<li class="hint">Kayıt yok</li>`}
        </ul>

        <h3 style="font-size:0.98rem; margin-block:0 0.5rem;">Akademik Görev Geçmişi</h3>
        <ul class="detail-list" style="margin-block-end:1.25rem;">
          ${d.academicHistory
            .map(
              (ah) => `<li class="detail-item">
                <strong>${escapeHtml(ah.title)} (${escapeHtml(ah.years)})</strong>
                <div class="detail-meta">${escapeHtml(ah.university)} • ${escapeHtml(ah.faculty)} • ${escapeHtml(ah.department)} (${escapeHtml(ah.division)})</div>
              </li>`
            )
            .join("") || `<li class="hint">Kayıt yok</li>`}
        </ul>

        <h3 style="font-size:0.98rem; margin-block:0 0.5rem;">Ödüller (${d.awards.length}) &amp; Üyelikler (${d.memberships.length}) &amp; İdari Görevler (${d.adminDuties.length})</h3>
        <ul class="detail-list">
          ${d.awards
            .map(
              (aw) => `<li class="detail-item">
                <strong>[Ödül - ${escapeHtml(aw.year)}] ${escapeHtml(aw.title)}</strong>
                <div class="detail-meta">${escapeHtml(aw.organization)} (${escapeHtml(aw.category)})</div>
              </li>`
            )
            .join("")}
          ${d.memberships
            .map(
              (m) => `<li class="detail-item">
                <strong>[Üyelik - ${escapeHtml(m.year)}] ${escapeHtml(m.organization)}</strong>
                <div class="detail-meta">${escapeHtml(m.role)}</div>
              </li>`
            )
            .join("")}
          ${d.adminDuties
            .map(
              (ad) => `<li class="detail-item">
                <strong>[İdari Görev - ${escapeHtml(ad.years)}] ${escapeHtml(ad.title)}</strong>
                <div class="detail-meta">${escapeHtml(ad.organization)} (${escapeHtml(ad.scope)})</div>
              </li>`
            )
            .join("")}
        </ul>
      </div>
    </div>
  `;

  wireDetailTabs(bodyEl);
  renderAdminConsultingSection();

  const dlg = document.getElementById("detail-dialog") as HTMLDialogElement | null;
  if (dlg && !dlg.open) {
    dlg.showModal();
  }
}

function initEventListeners(): void {
  installDialogLightDismissFallback();

  // Optional Login Form
  const loginForm = document.getElementById("login-form") as HTMLFormElement | null;
  loginForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const pwdInput = document.getElementById("admin-password") as HTMLInputElement;
    const res = await fetch("/api/admin/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: pwdInput.value }),
    });
    const json = await res.json();
    if (!res.ok) {
      showStatus(json.error || "Giriş başarısız.", "error");
      return;
    }
    pwdInput.value = "";
    showStatus("Başarıyla giriş yapıldı.", "success");
    await loadOverview();
  });

  document.getElementById("btn-logout")?.addEventListener("click", async () => {
    await fetch("/api/admin/auth/logout", { method: "POST" });
    await loadOverview();
  });

  // Open Add Researcher Modal
  const addDialog = document.getElementById(
    "add-researcher-dialog"
  ) as HTMLDialogElement | null;
  const openAddDialog = () => {
    addDialog?.showModal();
    const textarea = document.getElementById(
      "akbis-urls"
    ) as HTMLTextAreaElement | null;
    textarea?.focus();
  };
  document
    .getElementById("btn-open-add-dialog")
    ?.addEventListener("click", openAddDialog);

  // Switch between "Link ile Çek" and "Sayfa Kaynağı (HTML) ile Ekle"
  const addUrlTab = document.getElementById("add-mode-url-tab");
  const addHtmlTab = document.getElementById("add-mode-html-tab");
  const addUrlForm = document.getElementById(
    "add-researcher-form"
  ) as HTMLFormElement | null;
  const addHtmlForm = document.getElementById(
    "add-html-form"
  ) as HTMLFormElement | null;

  const switchAddMode = (mode: "url" | "html") => {
    const isUrl = mode === "url";
    addUrlTab?.classList.toggle("is-active", isUrl);
    addHtmlTab?.classList.toggle("is-active", !isUrl);
    addUrlTab?.setAttribute("aria-selected", isUrl ? "true" : "false");
    addHtmlTab?.setAttribute("aria-selected", !isUrl ? "true" : "false");
    if (addUrlForm) addUrlForm.hidden = !isUrl;
    if (addHtmlForm) addHtmlForm.hidden = isUrl;
  };
  addUrlTab?.addEventListener("click", () => switchAddMode("url"));
  addHtmlTab?.addEventListener("click", () => switchAddMode("html"));

  addHtmlForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const urlInput = document.getElementById(
      "akbis-html-url"
    ) as HTMLInputElement;
    const htmlInput = document.getElementById(
      "akbis-html-source"
    ) as HTMLTextAreaElement;
    const btn = document.getElementById(
      "btn-add-html-submit"
    ) as HTMLButtonElement;

    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "Ayrıştırılıyor...";
    try {
      const res = await fetch("/api/admin/researchers/import-html", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: urlInput.value.trim(),
          html: htmlInput.value,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        showStatus(json.error || "HTML ayrıştırılamadı.", "error");
        return;
      }
      urlInput.value = "";
      htmlInput.value = "";
      addDialog?.close();
      showStatus(
        `${json.researcher?.fullName || "Akademisyen"} HTML kaynağından kaydedildi.`,
        "success"
      );
      await loadOverview();
    } catch (err: any) {
      showStatus(err?.message || "Ağ hatası oluştu.", "error");
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  // Fill Sample AKBIS URL
  document.getElementById("btn-fill-sample")?.addEventListener("click", () => {
    const textarea = document.getElementById(
      "akbis-urls"
    ) as HTMLTextAreaElement | null;
    if (textarea) {
      textarea.value =
        "https://akbis.gaziantep.edu.tr/detay/?A_ID=123199_profesor_halil-ibrahim-celik";
      textarea.focus();
    }
  });

  // Add Researcher Form
  const addForm = document.getElementById(
    "add-researcher-form"
  ) as HTMLFormElement | null;
  addForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const textarea = document.getElementById(
      "akbis-urls"
    ) as HTMLTextAreaElement;
    const submitBtn = document.getElementById(
      "btn-add-submit"
    ) as HTMLButtonElement;

    const raw = textarea.value.trim();
    if (!raw) {
      textarea.focus();
      return;
    }

    submitBtn.disabled = true;
    const origText = submitBtn.textContent;
    submitBtn.textContent = "AKBİS Bilgileri Çekiliyor...";

    try {
      const res = await fetch("/api/admin/researchers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls: raw }),
      });
      const json = await res.json();
      if (!res.ok) {
        showStatus(json.error || "AKBİS profili çekilemedi.", "error");
        return;
      }

      textarea.value = "";
      addDialog?.close();
      const addedCount = json.added?.length || 0;
      const queuedCount = json.queuedCount || 0;
      const errCount = json.errors?.length || 0;
      if (errCount > 0) {
        showStatus(
          `${addedCount} akademisyen kaydedildi, ${errCount} bağlantıda hata oluştu: ${json.errors[0].error}`,
          "error"
        );
      } else if (queuedCount > 0) {
        showStatus(
          `${queuedCount} akademisyen yerel Türkiye ajanı sırasına alındı. Arka plan ajanı birkaç saniye içinde otomatik çekecektir.`,
          "info"
        );
      } else {
        showStatus(
          `${addedCount} akademisyen profili başarıyla eklendi.`,
          "success"
        );
      }
      await loadOverview();
    } catch (err: any) {
      showStatus(err?.message || "Ağ hatası oluştu.", "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = origText;
    }
  });

  // Search & Filter
  const filterForm = document.getElementById("filter-form");
  filterForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    renderTable();
  });
  document.getElementById("search-q")?.addEventListener("input", () => {
    currentPage = 1;
    renderTable();
  });
  document.getElementById("filter-status")?.addEventListener("change", () => {
    currentPage = 1;
    renderTable();
  });

  // Segmented Filter Pills
  document
    .getElementById("segmented-filter-group")
    ?.addEventListener("click", (e) => {
      const pill = (e.target as HTMLElement).closest<HTMLButtonElement>(
        "button[data-status-pill]"
      );
      if (!pill) return;
      const val = pill.dataset.statusPill || "all";
      const statusSelect = document.getElementById(
        "filter-status"
      ) as HTMLSelectElement | null;
      if (statusSelect) statusSelect.value = val;

      for (const p of document.querySelectorAll<HTMLButtonElement>(
        "#segmented-filter-group .filter-tab"
      )) {
        p.classList.toggle("is-active", p === pill);
      }
      currentPage = 1;
      renderTable();
    });

  document.getElementById("filter-faculty")?.addEventListener("change", () => {
    populateFilterOptions();
    currentPage = 1;
    renderTable();
  });
  document.getElementById("filter-department")?.addEventListener("change", () => {
    currentPage = 1;
    renderTable();
  });
  document.getElementById("filter-title")?.addEventListener("change", () => {
    currentPage = 1;
    renderTable();
  });
  document.getElementById("filter-extra")?.addEventListener("change", () => {
    currentPage = 1;
    renderTable();
  });
  document.getElementById("sort-by")?.addEventListener("change", () => {
    currentPage = 1;
    renderTable();
  });

  document.getElementById("btn-reset-filters")?.addEventListener("click", () => {
    const qInput = document.getElementById("search-q") as HTMLInputElement | null;
    if (qInput) qInput.value = "";
    for (const id of [
      "filter-status",
      "filter-faculty",
      "filter-department",
      "filter-title",
      "filter-extra",
    ]) {
      const sel = document.getElementById(id) as HTMLSelectElement | null;
      if (sel) sel.value = "all";
    }
    const sortSel = document.getElementById("sort-by") as HTMLSelectElement | null;
    if (sortSel) sortSel.value = "updated_desc";
    for (const p of document.querySelectorAll<HTMLButtonElement>(
      "#segmented-filter-group .filter-tab"
    )) {
      p.classList.toggle("is-active", p.dataset.statusPill === "all");
    }
    populateFilterOptions();
    currentPage = 1;
    renderTable();
  });

  // Sortable Table Column Headers
  for (const btn of document.querySelectorAll<HTMLButtonElement>("button[data-sort-col]")) {
    btn.addEventListener("click", () => {
      const col = btn.dataset.sortCol;
      const sortSel = document.getElementById("sort-by") as HTMLSelectElement | null;
      if (!sortSel) return;
      if (col === "name") {
        sortSel.value = sortSel.value === "name_asc" ? "name_desc" : "name_asc";
      } else if (col === "faculty") {
        sortSel.value = "faculty_asc";
      } else if (col === "outputs") {
        sortSel.value = sortSel.value === "outputs_desc" ? "outputs_asc" : "outputs_desc";
      }
      currentPage = 1;
      renderTable();
    });
  }

  document.getElementById("page-size-select")?.addEventListener("change", (e) => {
    pageSize = Number((e.currentTarget as HTMLSelectElement).value) || 50;
    currentPage = 1;
    renderTable();
  });

  // Pagination Buttons
  document.getElementById("btn-page-prev")?.addEventListener("click", () => {
    if (currentPage > 1) {
      currentPage--;
      renderTable();
    }
  });
  document.getElementById("btn-page-next")?.addEventListener("click", () => {
    currentPage++;
    renderTable();
  });

  // Crawl All AKBİS Academicians
  document.getElementById("btn-crawl-all")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    crawlDismissed = false;
    renderCrawlBanner({
      status: "queued",
      total: 0,
      completed: 0,
      failed: 0,
      currentName: "",
      message: "Toplu AKBİS çekimi başlatılıyor...",
      updatedAt: new Date().toISOString(),
    });
    try {
      const res = await fetch("/api/admin/crawl-all/start", { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        showStatus(json.error || "Toplu AKBİS çekimi başlatılamadı.", "error");
        return;
      }
      showStatus(
        json.mode === "server"
          ? "Tüm AKBİS akademisyenleri taranmaya başlandı..."
          : "Toplu AKBİS çekimi başlatıldı; yerel Türkiye ajanınız profilleri sırayla çekiyor...",
        "info"
      );
      await loadOverview();
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("btn-cancel-crawl")?.addEventListener("click", async () => {
    await fetch("/api/admin/crawl-all/cancel", { method: "POST" });
    showStatus("Toplu AKBİS çekimi durduruldu.", "info");
    await loadOverview();
  });

  document.getElementById("btn-dismiss-crawl")?.addEventListener("click", () => {
    crawlDismissed = true;
    const banner = document.getElementById("crawl-progress-banner");
    if (banner) banner.hidden = true;
  });

  // Bulk Selection Checkboxes & Bulk Delete
  document.getElementById("select-all-page")?.addEventListener("change", (e) => {
    const checked = (e.currentTarget as HTMLInputElement).checked;
    const filtered = getFilteredResearchers();
    const startIdx = (currentPage - 1) * pageSize;
    const pageItems = filtered.slice(startIdx, startIdx + pageSize);
    for (const item of pageItems) {
      if (checked) selectedIds.add(item.id);
      else selectedIds.delete(item.id);
    }
    renderTable();
  });

  document.getElementById("btn-bulk-clear-sel")?.addEventListener("click", () => {
    selectedIds.clear();
    renderTable();
  });

  document.getElementById("btn-bulk-delete")?.addEventListener("click", () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    pendingDeleteAction = { type: "bulk", ids };
    const txt = document.getElementById("delete-dialog-text");
    if (txt) {
      txt.textContent = `Seçili ${ids.length} akademisyen kaydını ve ilişkili tüm AKBİS / CV verilerini kalıcı olarak silmek istediğinize emin misiniz?`;
    }
    const delDlg = document.getElementById("delete-dialog") as HTMLDialogElement | null;
    if (delDlg) {
      delDlg.returnValue = "";
      delDlg.showModal();
    }
  });

  document.getElementById("btn-delete-all")?.addEventListener("click", () => {
    if (allResearchers.length === 0) return;
    pendingDeleteAction = { type: "all", count: allResearchers.length };
    const txt = document.getElementById("delete-dialog-text");
    if (txt) {
      txt.textContent = `DİKKAT: Kayıtlı TÜM ${allResearchers.length} akademisyeni ve ilişkili tüm verileri kalıcı olarak silmek istediğinize emin misiniz?`;
    }
    const delDlg = document.getElementById("delete-dialog") as HTMLDialogElement | null;
    if (delDlg) {
      delDlg.returnValue = "";
      delDlg.showModal();
    }
  });

  // Sync All
  document.getElementById("btn-sync-all")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "Senkronize Ediliyor...";
    try {
      const res = await fetch("/api/admin/sync-all", { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        showStatus(json.error || "Toplu çekim başarısız.", "error");
      } else {
        showStatus(
          `Toplu AKBİS güncellemesi tamamlandı (${json.succeeded}/${json.total} başarılı).`,
          "success"
        );
        await loadOverview();
      }
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  // Row Selection & Actions Delegation
  document
    .getElementById("researchers-tbody")
    ?.addEventListener("change", (e) => {
      const chk = (e.target as HTMLElement).closest<HTMLInputElement>(
        "input[data-select-id]"
      );
      if (!chk) return;
      const id = Number(chk.dataset.selectId);
      if (!id) return;
      if (chk.checked) selectedIds.add(id);
      else selectedIds.delete(id);
      renderTable();
    });

  document
    .getElementById("researchers-tbody")
    ?.addEventListener("click", async (e) => {
      const openAddBtn = (e.target as HTMLElement).closest<HTMLButtonElement>(
        "button[data-open-add]"
      );
      if (openAddBtn) {
        openAddDialog();
        return;
      }
      const target = (e.target as HTMLElement).closest<HTMLButtonElement>(
        "button[data-action]"
      );
      if (!target) return;
      const action = target.dataset.action;
      const id = Number(target.dataset.id);
      if (!id) return;

      if (action === "invite") {
        await openInviteDialog(id, false);
      } else if (action === "detail") {
        await openDetailDialog(id);
      } else if (action === "edit-consulting") {
        await openDetailDialog(id, { startEditingConsulting: true });
      } else if (action === "sync") {
        target.disabled = true;
        try {
          const res = await fetch(`/api/admin/researchers/${id}/sync`, {
            method: "POST",
          });
          const json = await res.json();
          if (!res.ok) {
            showStatus(json.error || "Yenileme başarısız.", "error");
          } else {
            showStatus("AKBİS profili güncellendi.", "success");
            await loadOverview();
          }
        } finally {
          target.disabled = false;
        }
      } else if (action === "delete") {
        const r = allResearchers.find((item) => item.id === id);
        if (!r) return;
        pendingDeleteAction = { type: "single", researcher: r };
        const txt = document.getElementById("delete-dialog-text");
        if (txt) {
          txt.textContent = `${r.title ? r.title + " " : ""}${r.fullName} kaydını ve ilişkili tüm AKBİS / CV verilerini kalıcı olarak silmek istediğinize emin misiniz?`;
        }
        const delDlg = document.getElementById(
          "delete-dialog"
        ) as HTMLDialogElement | null;
        if (delDlg) {
          delDlg.returnValue = "";
          delDlg.showModal();
        }
      }
    });

  // Approved consulting areas override confirmation dialog close hook
  const confirmConsultingDlg = document.getElementById(
    "confirm-consulting-dialog"
  ) as HTMLDialogElement | null;
  confirmConsultingDlg?.addEventListener("close", async () => {
    const choice = confirmConsultingDlg.returnValue;
    confirmConsultingDlg.returnValue = "";
    const payload = pendingConsultingSavePayload;
    pendingConsultingSavePayload = null;

    if (choice !== "confirm" || !payload) return;
    await commitAdminConsultingSave(payload);
  });

  // Delete confirmation dialog close hook (modern-web-guidance: reset dialog.returnValue = '')
  const delDlg = document.getElementById(
    "delete-dialog"
  ) as HTMLDialogElement | null;
  delDlg?.addEventListener("close", async () => {
    const choice = delDlg.returnValue;
    delDlg.returnValue = "";
    const act = pendingDeleteAction;
    pendingDeleteAction = null;

    if (choice !== "delete" || !act) return;

    if (act.type === "single") {
      const res = await fetch(`/api/admin/researchers/${act.researcher.id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        selectedIds.delete(act.researcher.id);
        showStatus(`${act.researcher.fullName} kaydı silindi.`, "success");
        await loadOverview();
      } else {
        const err = await res.json().catch(() => ({}));
        showStatus(err.error || "Silme işlemi başarısız.", "error");
      }
    } else if (act.type === "bulk") {
      const res = await fetch("/api/admin/researchers/bulk-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: act.ids }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        for (const id of act.ids) selectedIds.delete(id);
        showStatus(`${json.deletedCount ?? act.ids.length} akademisyen silindi.`, "success");
        await loadOverview();
      } else {
        showStatus(json.error || "Toplu silme başarısız.", "error");
      }
    } else if (act.type === "all") {
      const res = await fetch("/api/admin/researchers/delete-all", {
        method: "POST",
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        selectedIds.clear();
        showStatus(`Tüm liste temizlendi (${json.deletedCount ?? act.count} kayıt silindi).`, "success");
        await loadOverview();
      } else {
        showStatus(json.error || "Tümünü silme başarısız.", "error");
      }
    }
  });

  // Invite Dialog Copy & Regenerate buttons
  document.getElementById("btn-copy-invite")?.addEventListener("click", async () => {
    const code = document.getElementById("invite-url-code")?.textContent || "";
    if (!code) return;
    await navigator.clipboard.writeText(code);
    showStatus("Davet bağlantısı panoya kopyalandı.", "success");
  });

  document
    .getElementById("btn-copy-template")
    ?.addEventListener("click", async () => {
      const txt = (
        document.getElementById(
          "invite-message-template"
        ) as HTMLTextAreaElement | null
      )?.value;
      if (!txt) return;
      await navigator.clipboard.writeText(txt);
      showStatus("Davet mesajı panoya kopyalandı.", "success");
    });

  document
    .getElementById("btn-regenerate-invite")
    ?.addEventListener("click", async () => {
      if (!activeInviteResearcherId) return;
      await openInviteDialog(activeInviteResearcherId, true);
      showStatus("Yeni davet bağlantısı üretildi.", "success");
    });

  // Agent Download Dialog (Windows / macOS)
  const agentDlg = document.getElementById(
    "agent-dialog"
  ) as HTMLDialogElement | null;
  document.getElementById("btn-open-agent")?.addEventListener("click", () => {
    agentDlg?.showModal();
  });

  const agentPwdInput = document.getElementById(
    "agent-admin-password"
  ) as HTMLInputElement | null;
  const winLink = document.getElementById(
    "btn-download-win"
  ) as HTMLAnchorElement | null;
  const macLink = document.getElementById(
    "btn-download-mac"
  ) as HTMLAnchorElement | null;

  agentPwdInput?.addEventListener("input", () => {
    const q = agentPwdInput.value
      ? `?password=${encodeURIComponent(agentPwdInput.value)}`
      : "";
    if (winLink) winLink.href = `/api/admin/agent/download/windows${q}`;
    if (macLink) macLink.href = `/api/admin/agent/download/mac${q}`;
  });

  // Settings Dialog
  const settingsDlg = document.getElementById(
    "settings-dialog"
  ) as HTMLDialogElement | null;
  const openSettingsModal = () => {
    const testResEl = document.getElementById("gemini-test-result");
    if (testResEl) testResEl.textContent = "";
    settingsDlg?.showModal();
  };
  document
    .getElementById("btn-open-settings")
    ?.addEventListener("click", openSettingsModal);
  document
    .getElementById("btn-gemini-chip")
    ?.addEventListener("click", openSettingsModal);

  // Accessible Password Unmask Toggle
  const toggleKeyBtn = document.getElementById(
    "btn-toggle-key"
  ) as HTMLButtonElement | null;
  toggleKeyBtn?.addEventListener("click", () => {
    const keyInput = document.getElementById(
      "setting-gemini-key"
    ) as HTMLInputElement | null;
    if (!keyInput) return;
    const isPressed = toggleKeyBtn.getAttribute("aria-pressed") === "true";
    const next = !isPressed;
    toggleKeyBtn.setAttribute("aria-pressed", next ? "true" : "false");
    toggleKeyBtn.textContent = next ? "Gizle" : "Göster";
    keyInput.type = next ? "text" : "password";
  });

  // Test Gemini API Connection
  document
    .getElementById("btn-test-gemini")
    ?.addEventListener("click", async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      const keyInput = document.getElementById(
        "setting-gemini-key"
      ) as HTMLInputElement;
      const modelSelect = document.getElementById(
        "setting-gemini-model"
      ) as HTMLSelectElement;
      const resBox = document.getElementById("gemini-test-result");

      btn.disabled = true;
      if (resBox) {
        resBox.style.color = "var(--text-muted)";
        resBox.textContent = "Gemini API bağlantısı test ediliyor...";
      }
      try {
        const res = await fetch("/api/admin/settings/test-gemini", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            geminiApiKey: keyInput.value.trim() || undefined,
            geminiModel: modelSelect.value,
          }),
        });
        const json = await res.json();
        if (!res.ok) {
          if (resBox) {
            resBox.style.color = "var(--danger)";
            resBox.textContent = `Hata: ${json.error || "Bağlantı başarısız."}`;
          }
        } else {
          if (resBox) {
            resBox.style.color = "var(--success)";
            resBox.textContent = json.message || "Bağlantı başarılı!";
          }
        }
      } finally {
        btn.disabled = false;
      }
    });

  // Save Settings Form
  document
    .getElementById("settings-form")
    ?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const keyInput = document.getElementById(
        "setting-gemini-key"
      ) as HTMLInputElement;
      const modelSelect = document.getElementById(
        "setting-gemini-model"
      ) as HTMLSelectElement;
      const cronInput = document.getElementById(
        "setting-cron"
      ) as HTMLInputElement;
      const saveBtn = document.getElementById(
        "btn-save-settings"
      ) as HTMLButtonElement;

      saveBtn.disabled = true;
      try {
        const res = await fetch("/api/admin/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            geminiApiKey: keyInput.value.trim() || undefined,
            geminiModel: modelSelect.value,
            syncCronSchedule: cronInput.value.trim(),
          }),
        });
        const json = await res.json();
        if (!res.ok) {
          showStatus(json.error || "Ayarlar kaydedilemedi.", "error");
          return;
        }
        keyInput.value = "";
        settingsDlg?.close();
        showStatus("Gemini API ve senkronizasyon ayarları kaydedildi.", "success");
        await loadOverview();
      } finally {
        saveBtn.disabled = false;
      }
    });
}

initEventListeners();
loadOverview().catch((err) => {
  console.error(err);
  showStatus("Panel başlatılırken bağlantı hatası oluştu.", "error");
});
