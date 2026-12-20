import assert from "node:assert/strict";
import fs from "node:fs";
import type { Server } from "node:http";

process.env.TEST_MODE = "true";
process.env.DISABLE_CRON = "true";
process.env.DATABASE_URL = "pglite://memory";

const { initDb } = await import("../src/db/index.js");
const { createApp } = await import("../src/server.js");
const { parseAkbisHtml } = await import("../src/services/akbisScraper.js");
const {
  saveScrapedProfile,
  upsertPlaceholderResearcher,
} = await import("../src/db/repository.js");

async function runTests() {
  console.log("1. Initializing in-memory PostgreSQL (PGlite)...");
  const db = await initDb("pglite://memory");
  const app = createApp();

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });

  const addr = server.address();
  assert(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Healthcheck
    console.log("2. Checking /api/health...");
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.status, "ok");

    // 2. Scrape & Save AKBİS Profile (using live or cached sample HTML)
    console.log("3. Testing AKBİS profile extraction and PostgreSQL storage...");
    const sampleUrl =
      "https://akbis.gaziantep.edu.tr/detay/?A_ID=123199_profesor_halil-ibrahim-celik";
    const samplePath =
      "/Users/deniz/.gemini/antigravity/brain/a3e36e5d-ecc7-4cff-8852-a3ede7c10ca3/scratch/akbis_sample.html";

    let researcherId: number;
    if (fs.existsSync(samplePath)) {
      const html = fs.readFileSync(samplePath, "utf-8");
      const parsed = parseAkbisHtml(html, sampleUrl);
      assert.equal(parsed.fullName, "HALİL İBRAHİM ÇELİK");
      assert.equal(parsed.title, "Profesör");
      assert.equal(parsed.stats.articleCount, 60);
      assert.equal(parsed.stats.projectCount, 12);
      assert.equal(parsed.stats.patentCount, 8);
      assert.equal(parsed.stats.proceedingCount, 67);
      assert.equal(parsed.stats.bookCount, 3);
      assert.equal(parsed.stats.thesisCount, 21);
      assert.equal(parsed.stats.courseCount, 60);
      assert.ok(parsed.data.patents[0].inventors.includes("HALİL İBRAHİM ÇELİK"));

      const up = await upsertPlaceholderResearcher(parsed.akbisUrl, parsed.akbisId);
      await saveScrapedProfile(up.id, parsed);
      researcherId = up.id;
    } else {
      const addRes = await fetch(`${baseUrl}/api/admin/researchers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls: sampleUrl }),
      });
      assert.equal(addRes.status, 201);
      const addJson = await addRes.json();
      researcherId = addJson.added[0].id;
    }

    // 3. Verify Admin Overview & Detail
    console.log("4. Verifying Admin Overview & Researcher Detail endpoints...");
    const ovRes = await fetch(`${baseUrl}/api/admin/overview`);
    assert.equal(ovRes.status, 200);
    const ovJson = await ovRes.json();
    assert.equal(ovJson.researchers.length, 1);
    assert.equal(ovJson.researchers[0].fullName, "HALİL İBRAHİM ÇELİK");

    const detRes = await fetch(`${baseUrl}/api/admin/researchers/${researcherId}`);
    assert.equal(detRes.status, 200);
    const detJson = await detRes.json();
    assert.equal(detJson.researcher.akbisData.articles.length, 60);
    assert.equal(detJson.researcher.akbisData.patents.length, 8);

    // 4. Create Invite Link
    console.log("5. Creating professor invite link...");
    const invCreateRes = await fetch(
      `${baseUrl}/api/admin/researchers/${researcherId}/invite`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }
    );
    assert.equal(invCreateRes.status, 200);
    const { inviteToken, inviteUrl } = await invCreateRes.json();
    assert.ok(inviteToken && inviteUrl.includes(`/davet/${inviteToken}`));

    // 5. Professor Opens Invite Link
    console.log("6. Fetching public invite payload...");
    const invGetRes = await fetch(`${baseUrl}/api/invite/${inviteToken}`);
    assert.equal(invGetRes.status, 200);
    const invGetJson = await invGetRes.json();
    assert.equal(invGetJson.researcher.fullName, "HALİL İBRAHİM ÇELİK");

    // 6. Professor Uploads CV (stored in PostgreSQL BYTEA)
    console.log("7. Uploading CV file via multipart/form-data...");
    const sampleCvContent =
      "Prof. Dr. Halil İbrahim Çelik - Güncel Özgeçmiş\nUzmanlıklar: Görüntü İşleme Tabanlı Kumaş Hata Tespit Sistemleri, Akıllı Giysi (sEMG) Tasarımı, Dokuma Halı Apreleme ve Güç Tutuşur Tekstiller.";
    const fd = new FormData();
    fd.append(
      "cv",
      new Blob([sampleCvContent], { type: "text/plain" }),
      "halil-ibrahim-celik-guncel-cv.txt"
    );

    const cvUpRes = await fetch(`${baseUrl}/api/invite/${inviteToken}/cv`, {
      method: "POST",
      body: fd,
    });
    assert.equal(cvUpRes.status, 200);
    const cvUpJson = await cvUpRes.json();
    assert.equal(cvUpJson.latestCv.filename, "halil-ibrahim-celik-guncel-cv.txt");

    // Verify Admin can download CV from PostgreSQL
    const cvDlRes = await fetch(
      `${baseUrl}/api/admin/researchers/${researcherId}/cv`
    );
    assert.equal(cvDlRes.status, 200);
    const downloadedText = await cvDlRes.text();
    assert.equal(downloadedText, sampleCvContent);

    // 7. Professor Edits, Adds, Deletes & Approves Consulting Areas
    console.log("8. Approving & saving professor's consulting areas...");
    const approvedPayload = {
      areas: [
        {
          title: "Görüntü İşleme ve Yapay Zeka Destekli Kumaş Kalite Kontrol Sistemleri",
          description:
            "Dokuma ve halı üretim hatlarında gerçek zamanlı hata tespiti ve yapay sinir ağları ile kalite tahminleme modelleri geliştirilmesi.",
          targetSectors: ["Tekstil Makine Sanayi", "Dokuma ve Halı Üretimi"],
          evidence: "TE 563 dersi, ANN makaleleri ve güncel CV",
          source: "ai",
        },
        {
          title: "Makine Halılarında Alternatif Apreleme ve Performans İyileştirme",
          description:
            "Wilton tipi ve dokuma halılarda çevre dostu alternatif apreleme prosesleri ve halı rezilyans test cihazı geliştirme danışmanlığı.",
          targetSectors: ["Halı Sanayi", "Kimyasal Apre Üreticileri"],
          evidence: "TR 2014 13583 B ve 2015 08266 patentleri",
          source: "professor_edited",
        },
        {
          title: "Akıllı Tekstiller ve Giyilebilir Biyomedikal Sensörlü Giysi Tasarımı",
          description:
            "Gerçek zamanlı sEMG sinyali toplayan akıllı giysi ve yazılım entegrasyonu üzerine Ar-Ge danışmanlığı.",
          targetSectors: ["Medikal Tekstil", "Spor Teknolojileri"],
          evidence: "Tamamlanan doktora tezi ve güncel CV",
          source: "professor_added",
        },
      ],
      professorNotes: "Tekstil Fiziksel Test ve Görüntü İşleme Laboratuvarı altyapımız mevcuttur.",
    };

    const approveRes = await fetch(
      `${baseUrl}/api/invite/${inviteToken}/approve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(approvedPayload),
      }
    );
    assert.equal(approveRes.status, 200);

    // 8. Verify Approved Areas Appear Back on the Main Admin Panel & CSV Export!
    console.log("9. Verifying approved consulting areas in main Admin Panel & CSV...");
    const ovAfterRes = await fetch(`${baseUrl}/api/admin/overview`);
    const ovAfterJson = await ovAfterRes.json();
    const updatedProf = ovAfterJson.researchers[0];
    assert.equal(updatedProf.workflowStatus, "approved");
    assert.equal(updatedProf.approvedConsultingAreas.length, 3);
    assert.equal(
      updatedProf.approvedConsultingAreas[0].title,
      "Görüntü İşleme ve Yapay Zeka Destekli Kumaş Kalite Kontrol Sistemleri"
    );

    const csvRes = await fetch(`${baseUrl}/api/admin/export.csv`);
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes("HALİL İBRAHİM ÇELİK"));
    assert.ok(csvText.includes("Akıllı Tekstiller"));

    // 8b. Verify Admin Can Override/Update Approved Consulting Areas
    console.log("9b. Verifying Admin override of approved consulting areas...");
    const adminUpdateRes = await fetch(
      `${baseUrl}/api/admin/researchers/${updatedProf.id}/consulting-areas`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          areas: [
            {
              id: updatedProf.approvedConsultingAreas[0].id,
              title:
                "Yapay Görme Destekli Endüstriyel Kumaş Hata Tespit ve Otomasyon Sistemleri",
              description:
                "TTO tarafından revize edilen sanayi danışmanlık kapsamı.",
              targetSectors: ["Dokuma Sanayi", "Otomasyon"],
              evidence: "Patent ve TÜBİTAK projeleri",
              source: "admin_edited",
            },
            {
              title: "TTO Eklenen Yeni Sanayi Danışmanlık Alanı",
              description: "Sanayi firmalarına özel prototip test sistemi geliştirme.",
              targetSectors: ["Tekstil Makine Sanayi"],
              evidence: "TTO değerlendirmesi",
              source: "admin_added",
            },
          ],
          professorNotes: "TTO ve akademisyen ortak revizyonu ile güncellendi.",
        }),
      }
    );
    assert.equal(adminUpdateRes.status, 200);
    const adminUpdateJson = await adminUpdateRes.json();
    assert.equal(adminUpdateJson.ok, true);
    assert.equal(adminUpdateJson.researcher.workflowStatus, "approved");
    assert.equal(adminUpdateJson.researcher.approvedConsultingAreas.length, 2);
    assert.equal(
      adminUpdateJson.researcher.approvedConsultingAreas[0].source,
      "admin_edited"
    );
    assert.equal(
      adminUpdateJson.researcher.approvedConsultingAreas[1].source,
      "admin_added"
    );

    // 9. Verify Gemini API Key Saving via Admin Panel Settings
    console.log("10. Verifying Gemini API key storage & masking in settings...");
    const setRes = await fetch(`${baseUrl}/api/admin/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        geminiApiKey: "AIzaSyTestExampleKey123456789",
        geminiModel: "gemini-4-hydrogen",
        syncCronSchedule: "0 */6 * * *",
      }),
    });
    assert.equal(setRes.status, 200);
    const setJson = await setRes.json();
    assert.equal(setJson.gemini.configured, true);
    assert.equal(setJson.gemini.source, "database");
    assert.equal(setJson.gemini.maskedKey, "AIza••••••••6789");

    // Verify HTML routes serve cleanly
    const indexHtmlRes = await fetch(`${baseUrl}/`);
    assert.equal(indexHtmlRes.status, 200);
    const inviteHtmlRes = await fetch(`${baseUrl}/davet/${inviteToken}`);
    assert.equal(inviteHtmlRes.status, 200);

    console.log("\nALL END-TO-END TESTS PASSED SUCCESSFULLY!");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
  }
}

runTests().catch((err) => {
  console.error("E2E TEST FAILED:", err);
  process.exit(1);
});
