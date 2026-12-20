import type {
  AkbisStats,
  ConsultingArea,
  CvMeta,
  WorkflowStatus,
} from "../shared/types.js";

interface InviteResearcherPayload {
  title: string | null;
  fullName: string;
  photoUrl: string | null;
  university: string | null;
  faculty: string | null;
  department: string | null;
  basicField: string | null;
  scienceField: string | null;
  keywords: string[];
  stats: AkbisStats;
  lastSyncedAt: string | null;
  workflowStatus: WorkflowStatus;
  latestCv: CvMeta | null;
  aiSuggestedAreas: ConsultingArea[];
  approvedConsultingAreas: ConsultingArea[];
  professorNotes: string | null;
  approvedAt: string | null;
}

let inviteToken = "";
let currentResearcher: InviteResearcherPayload | null = null;
let workingAreas: ConsultingArea[] = [];
let toastTimer: number | undefined;

function escapeHtml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function makeId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `area-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function safeReadJson(res: Response): Promise<any> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {
      error: `Sunucu beklenmeyen bir yanıt döndürdü (HTTP ${res.status}). Lütfen tekrar deneyin.`,
    };
  }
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

function extractTokenFromPath(): string {
  const parts = window.location.pathname.split("/").filter(Boolean);
  return parts[parts.length - 1] || "";
}

function setStep(step: 1 | 2 | 3): void {
  const s1 = document.getElementById("step-1-section");
  const s2 = document.getElementById("step-2-section");
  const s3 = document.getElementById("step-3-section");

  const i1 = document.getElementById("step-ind-1");
  const i2 = document.getElementById("step-ind-2");
  const i3 = document.getElementById("step-ind-3");

  if (s1) s1.hidden = step !== 1;
  if (s2) s2.hidden = step !== 2;
  if (s3) s3.hidden = step !== 3;

  const updatePill = (el: HTMLElement | null, idx: number) => {
    if (!el) return;
    el.classList.toggle("is-done", idx < step);
    if (idx === step) {
      el.setAttribute("aria-current", "step");
    } else {
      el.removeAttribute("aria-current");
    }
  };

  updatePill(i1, 1);
  updatePill(i2, 2);
  updatePill(i3, 3);

  const activeSection = step === 1 ? s1 : step === 2 ? s2 : s3;
  activeSection?.focus({ preventScroll: false });
}

function renderProfessorHeader(r: InviteResearcherPayload): void {
  const avatarSlot = document.getElementById("prof-avatar-slot");
  const titleEl = document.getElementById("prof-title");
  const nameEl = document.getElementById("prof-fullname");
  const deptEl = document.getElementById("prof-dept");
  const statsEl = document.getElementById("prof-akbis-stats");

  if (avatarSlot) {
    if (r.photoUrl) {
      avatarSlot.innerHTML = `<img class="avatar" src="${escapeHtml(r.photoUrl)}" alt="${escapeHtml(r.fullName)}">`;
    } else {
      const initials = r.fullName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p[0])
        .join("")
        .toLocaleUpperCase("tr-TR");
      avatarSlot.innerHTML = `<div class="avatar">${escapeHtml(initials)}</div>`;
    }
  }

  if (titleEl) titleEl.textContent = r.title || "Akademisyen";
  if (nameEl) nameEl.textContent = `Sayın ${r.fullName}`;
  if (deptEl) {
    deptEl.textContent = [r.university, r.faculty, r.department]
      .filter(Boolean)
      .join(" • ");
  }
  if (statsEl) {
    statsEl.innerHTML = `
      <span class="metric-pair"><strong>${r.stats.articleCount}</strong> Makale</span>
      <span>·</span>
      <span class="metric-pair"><strong>${r.stats.projectCount}</strong> Proje</span>
      <span>·</span>
      <span class="metric-pair"><strong>${r.stats.patentCount}</strong> Patent</span>
      <span>·</span>
      <span class="metric-pair"><strong>${r.stats.proceedingCount}</strong> Bildiri</span>
      <span>·</span>
      <span class="metric-pair"><strong>${r.stats.thesisCount}</strong> Tez</span>
    `;
  }

  const existingCvBanner = document.getElementById("existing-cv-banner");
  const existingCvText = document.getElementById("existing-cv-text");
  if (existingCvBanner && existingCvText) {
    if (r.latestCv) {
      existingCvBanner.hidden = false;
      existingCvText.innerHTML = `Sistemde yüklü CV'niz bulunuyor: <strong>${escapeHtml(r.latestCv.filename)}</strong>. İsterseniz yeni bir CV yükleyebilir veya doğrudan danışmanlık alanlarınıza geçebilirsiniz.`;
    } else {
      existingCvBanner.hidden = true;
    }
  }

  const notesBox = document.getElementById(
    "professor-notes"
  ) as HTMLTextAreaElement | null;
  if (notesBox && r.professorNotes) {
    notesBox.value = r.professorNotes;
  }
}

function syncAreasFromDom(): void {
  const cards = document.querySelectorAll<HTMLElement>(
    "#areas-list-container .consulting-card"
  );
  const updated: ConsultingArea[] = [];

  cards.forEach((card) => {
    const id = card.dataset.areaId || makeId();
    const origSource =
      (card.dataset.source as ConsultingArea["source"]) || "professor_added";
    const origTitle = card.dataset.origTitle || "";
    const origDesc = card.dataset.origDesc || "";

    const titleInput = card.querySelector<HTMLInputElement>(
      'input[name="area_title"]'
    );
    const descInput = card.querySelector<HTMLTextAreaElement>(
      'textarea[name="area_desc"]'
    );
    const sectorsInput = card.querySelector<HTMLInputElement>(
      'input[name="area_sectors"]'
    );
    const evidence = card.dataset.evidence || "";

    const title = (titleInput?.value || "").trim();
    const description = (descInput?.value || "").trim();
    const targetSectors = (sectorsInput?.value || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    let nextSource = origSource;
    if (
      origSource === "ai" &&
      (title !== origTitle || description !== origDesc)
    ) {
      nextSource = "professor_edited";
    }

    updated.push({
      id,
      title,
      description,
      targetSectors,
      evidence,
      source: nextSource,
    });
  });

  workingAreas = updated;
}

function renderEditableAreas(): void {
  const container = document.getElementById("areas-list-container");
  if (!container) return;

  if (workingAreas.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="border: 1.5px dashed var(--border); border-radius: var(--radius-md); margin-block-end: 1rem;">
        Henüz eklenmiş bir danışmanlık alanı bulunmuyor. Aşağıdaki <strong>"+ Yeni Danışmanlık Alanı Ekle"</strong> butonuna tıklayarak danışmanlık verebileceğiniz alanları ekleyebilirsiniz.
      </div>
    `;
    return;
  }

  container.innerHTML = workingAreas
    .map((area, idx) => {
      const badgeHtml =
        area.source === "professor_added"
          ? `<span class="badge badge-navy">Eklenen Alan</span>`
          : area.source === "professor_edited"
            ? `<span class="badge badge-amber">Düzenlendi</span>`
            : area.source === "admin_added" || area.source === "admin_edited"
              ? `<span class="badge badge-navy">TTO Güncelledi</span>`
              : `<span class="badge badge-neutral">Önerilen Alan</span>`;

      const titleId = `area-title-${area.id}`;
      const descId = `area-desc-${area.id}`;
      const secId = `area-sectors-${area.id}`;

      return `
        <div
          class="consulting-card"
          data-area-id="${escapeHtml(area.id)}"
          data-source="${escapeHtml(area.source)}"
          data-orig-title="${escapeHtml(area.title)}"
          data-orig-desc="${escapeHtml(area.description)}"
          data-evidence="${escapeHtml(area.evidence)}"
        >
          <div class="consulting-card-header">
            <div style="display:flex; align-items:center; gap:0.5rem;">
              <strong style="font-size:1rem;">${idx + 1}. Danışmanlık Alanı</strong>
              ${badgeHtml}
            </div>
            <button
              type="button"
              class="btn btn-danger btn-sm"
              data-remove-area="${escapeHtml(area.id)}"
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
              name="area_title"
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
              name="area_desc"
              rows="3"
              required
              minlength="5"
              placeholder="Sanayi firmalarına bu alanda sunabileceğiniz Ar-Ge, ürün geliştirme, test veya teknik danışmanlık kapsamı..."
            >${escapeHtml(area.description)}</textarea>
          </div>

          <div class="field" style="margin-block-end: ${area.evidence ? "0.6rem" : "0"};">
            <label for="${escapeHtml(secId)}">Hedef Sanayi Sektörleri (Virgülle Ayırın)</label>
            <input
              type="text"
              id="${escapeHtml(secId)}"
              name="area_sectors"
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
}

function renderConfirmedSummary(areas: ConsultingArea[], notes: string | null): void {
  const box = document.getElementById("confirmed-areas-summary");
  if (!box) return;

  box.innerHTML =
    areas
      .map(
        (a, i) => `
      <div class="detail-item">
        <strong>${i + 1}. ${escapeHtml(a.title)}</strong>
        <div style="font-size:0.92rem; margin-block:0.25rem 0.45rem;">${escapeHtml(a.description)}</div>
        ${
          a.targetSectors.length
            ? `<div class="stat-pills">${a.targetSectors.map((s) => `<span class="badge badge-blue">${escapeHtml(s)}</span>`).join("")}</div>`
            : ""
        }
      </div>
    `
      )
      .join("") +
    (notes
      ? `<div class="detail-item">
           <strong>Ek Notunuz</strong>
           <div>${escapeHtml(notes)}</div>
         </div>`
      : "");
}

async function loadInviteData(): Promise<void> {
  inviteToken = extractTokenFromPath();
  const loadingCard = document.getElementById("loading-card");
  const errorCard = document.getElementById("error-card");
  const errorMsg = document.getElementById("error-card-msg");
  const wizardWrapper = document.getElementById("wizard-wrapper");

  if (!inviteToken) {
    if (loadingCard) loadingCard.hidden = true;
    if (errorCard) errorCard.hidden = false;
    if (errorMsg) errorMsg.textContent = "Davet kodu bulunamadı.";
    return;
  }

  const res = await fetch(`/api/invite/${encodeURIComponent(inviteToken)}`);
  const json = await safeReadJson(res);

  if (loadingCard) loadingCard.hidden = true;

  if (!res.ok) {
    if (errorCard) errorCard.hidden = false;
    if (errorMsg) {
      errorMsg.textContent =
        json.error || "Davet bağlantısı geçersiz veya süresi dolmuş.";
    }
    return;
  }

  currentResearcher = json.researcher as InviteResearcherPayload;
  if (wizardWrapper) wizardWrapper.hidden = false;

  renderProfessorHeader(currentResearcher);

  if (
    currentResearcher.workflowStatus === "approved" &&
    currentResearcher.approvedConsultingAreas.length > 0
  ) {
    workingAreas = structuredClone(currentResearcher.approvedConsultingAreas);
    renderConfirmedSummary(workingAreas, currentResearcher.professorNotes);
    setStep(3);
  } else if (currentResearcher.aiSuggestedAreas.length > 0) {
    workingAreas = structuredClone(currentResearcher.aiSuggestedAreas);
    renderEditableAreas();
    setStep(2);
  } else {
    setStep(1);
  }
}

function initEvents(): void {
  // Drag & Drop visual highlight
  const dropzone = document.getElementById("cv-dropzone");
  const fileInput = document.getElementById(
    "cv-file-input"
  ) as HTMLInputElement | null;

  if (dropzone && fileInput) {
    const updateSelectedFileChip = () => {
      const chip = document.getElementById("selected-file-chip");
      if (!chip) return;
      const f = fileInput.files?.[0];
      if (!f) {
        chip.hidden = true;
        chip.textContent = "";
        return;
      }
      const sizeKb =
        f.size < 1024 * 1024
          ? `${(f.size / 1024).toFixed(1)} KB`
          : `${(f.size / (1024 * 1024)).toFixed(2)} MB`;
      chip.textContent = `Seçilen Dosya: ${f.name} (${sizeKb})`;
      chip.hidden = false;
    };

    fileInput.addEventListener("change", updateSelectedFileChip);

    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("is-dragover");
    });
    dropzone.addEventListener("dragleave", () => {
      dropzone.classList.remove("is-dragover");
    });
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragover");
      if (e.dataTransfer?.files?.length) {
        fileInput.files = e.dataTransfer.files;
        updateSelectedFileChip();
      }
    });
  }

  // Skip to Step 2 if CV already exists
  document.getElementById("btn-skip-to-step2")?.addEventListener("click", () => {
    if (!currentResearcher) return;
    if (workingAreas.length === 0) {
      workingAreas =
        currentResearcher.approvedConsultingAreas.length > 0
          ? structuredClone(currentResearcher.approvedConsultingAreas)
          : structuredClone(currentResearcher.aiSuggestedAreas);
    }
    renderEditableAreas();
    setStep(2);
  });

  // Upload CV & Run Gemini Top 5 Analysis
  document
    .getElementById("cv-upload-form")
    ?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!fileInput?.files?.length) {
        showStatus("Lütfen önce güncel CV dosyanızı seçin.", "error");
        fileInput?.focus();
        return;
      }

      const btn = document.getElementById(
        "btn-upload-analyze"
      ) as HTMLButtonElement;
      const progressMsg = document.getElementById("analyze-progress-msg");
      const warnBox = document.getElementById("ai-warning-box");

      btn.disabled = true;
      const origText = btn.textContent;
      btn.textContent = "CV Yükleniyor ve Yapay Zeka ile Analiz Ediliyor...";
      if (progressMsg) {
        progressMsg.textContent =
          "AKBİS yayınlarınız ve güncel CV'niz analiz ediliyor (yaklaşık 5-15 saniye)...";
      }

      try {
        const fd = new FormData();
        fd.append("cv", fileInput.files[0]);

        const res = await fetch(
          `/api/invite/${encodeURIComponent(inviteToken)}/cv`,
          {
            method: "POST",
            body: fd,
          }
        );
        const json = await safeReadJson(res);
        if (!res.ok) {
          showStatus(json.error || "CV yüklenemedi.", "error");
          return;
        }

        if (currentResearcher) {
          currentResearcher.latestCv = json.latestCv;
          renderProfessorHeader(currentResearcher);
        }

        if (json.analysisError) {
          if (warnBox) {
            warnBox.hidden = false;
            warnBox.textContent = json.analysisError;
          }
          if (workingAreas.length === 0) {
            workingAreas = [
              {
                id: makeId(),
                title: "",
                description: "",
                targetSectors: [],
                evidence: "",
                source: "professor_added",
              },
            ];
          }
        } else {
          if (warnBox) warnBox.hidden = true;
          workingAreas = json.suggestedAreas || [];
          showStatus(
            "Güncel CV'niz ve AKBİS verileriniz üzerinden Top 5 danışmanlık alanı oluşturuldu.",
            "success"
          );
        }

        renderEditableAreas();
        setStep(2);
      } catch (err: any) {
        showStatus(err?.message || "Yükleme sırasında bağlantı hatası.", "error");
      } finally {
        btn.disabled = false;
        btn.textContent = origText;
        if (progressMsg) progressMsg.textContent = "";
      }
    });

  // Back to CV Upload
  document.getElementById("btn-back-cv")?.addEventListener("click", () => {
    syncAreasFromDom();
    setStep(1);
  });

  // Re-analyze with Gemini
  document
    .getElementById("btn-reanalyze")
    ?.addEventListener("click", async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      const warnBox = document.getElementById("ai-warning-box");
      btn.disabled = true;
      const orig = btn.textContent;
      btn.textContent = "Yeniden Analiz Ediliyor...";
      try {
        const res = await fetch(
          `/api/invite/${encodeURIComponent(inviteToken)}/reanalyze`,
          { method: "POST" }
        );
        const json = await safeReadJson(res);
        if (!res.ok) {
          showStatus(json.error || "Analiz başarısız oldu.", "error");
          return;
        }
        if (warnBox) warnBox.hidden = true;
        workingAreas = json.suggestedAreas || [];
        renderEditableAreas();
        showStatus("Top 5 danışmanlık alanı yeniden oluşturuldu.", "success");
      } finally {
        btn.disabled = false;
        btn.textContent = orig;
      }
    });

  // Add New Consulting Area
  document.getElementById("btn-add-area")?.addEventListener("click", () => {
    syncAreasFromDom();
    const newArea: ConsultingArea = {
      id: makeId(),
      title: "",
      description: "",
      targetSectors: [],
      evidence: "",
      source: "professor_added",
    };
    workingAreas.push(newArea);
    renderEditableAreas();

    const newTitleInput = document.getElementById(
      `area-title-${newArea.id}`
    ) as HTMLInputElement | null;
    newTitleInput?.focus();
  });

  // Delete Consulting Area
  document
    .getElementById("areas-list-container")
    ?.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(
        "button[data-remove-area]"
      );
      if (!btn) return;
      const removeId = btn.getAttribute("data-remove-area");
      if (!removeId) return;
      syncAreasFromDom();
      workingAreas = workingAreas.filter((a) => a.id !== removeId);
      renderEditableAreas();
    });

  // Approve & Save Consulting Areas
  document
    .getElementById("approve-areas-form")
    ?.addEventListener("submit", async (e) => {
      e.preventDefault();
      syncAreasFromDom();

      if (workingAreas.length === 0) {
        showStatus(
          "Kaydetmek için en az 1 danışmanlık alanı bulunmalıdır.",
          "error"
        );
        return;
      }

      const invalidArea = workingAreas.find(
        (a) => a.title.length < 3 || a.description.length < 5
      );
      if (invalidArea) {
        showStatus(
          "Lütfen tüm danışmanlık alanlarının başlık ve açıklama alanlarını doldurun.",
          "error"
        );
        const firstEmpty = document.querySelector<HTMLElement>(
          '#areas-list-container input:invalid, #areas-list-container textarea:invalid'
        );
        firstEmpty?.focus();
        return;
      }

      const notes =
        (
          document.getElementById(
            "professor-notes"
          ) as HTMLTextAreaElement | null
        )?.value.trim() || null;

      const saveBtn = document.getElementById(
        "btn-save-approve"
      ) as HTMLButtonElement;
      saveBtn.disabled = true;
      const orig = saveBtn.textContent;
      saveBtn.textContent = "Kaydediliyor...";

      try {
        const res = await fetch(
          `/api/invite/${encodeURIComponent(inviteToken)}/approve`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              areas: workingAreas,
              professorNotes: notes,
            }),
          }
        );
        const json = await safeReadJson(res);
        if (!res.ok) {
          showStatus(json.error || "Kaydetme başarısız oldu.", "error");
          return;
        }

        workingAreas = json.approvedConsultingAreas;
        renderConfirmedSummary(workingAreas, notes);
        setStep(3);
        showStatus(
          "Danışmanlık alanlarınız başarıyla kaydedildi!",
          "success"
        );
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = orig;
      }
    });

  // Edit Selections Again from Step 3
  document.getElementById("btn-edit-again")?.addEventListener("click", () => {
    renderEditableAreas();
    setStep(2);
  });
}

initEvents();
loadInviteData().catch((err) => {
  console.error(err);
  showStatus("Sayfa yüklenirken bağlantı hatası oluştu.", "error");
});
