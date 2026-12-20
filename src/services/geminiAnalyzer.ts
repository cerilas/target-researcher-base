import crypto from "node:crypto";
import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { getSetting } from "../db/repository.js";
import type { ConsultingArea, ResearcherDetail } from "../shared/types.js";

export const ALLOWED_GEMINI_MODELS = [
  "gemini-4-hydrogen",
  "gemini-4-neon",
  "gemini-4-carbon",
  "gemini-3.5-flash-lite",
] as const;

const DEFAULT_MODEL = "gemini-4-hydrogen";

function normalizeModelName(rawModel: string | null | undefined): string {
  const cleaned = (rawModel || "").trim();
  if (!cleaned) return DEFAULT_MODEL;
  // Automatically substitute deprecated legacy model prefixes with gemini-4-hydrogen
  if (
    cleaned.startsWith("gemini-1.5") ||
    cleaned.startsWith("gemini-2.0") ||
    cleaned.startsWith("gemini-2.5") ||
    cleaned === "gemini-4-argon"
  ) {
    return DEFAULT_MODEL;
  }
  return cleaned;
}

export async function resolveGeminiConfig(): Promise<{
  apiKey: string | null;
  source: "database" | "env" | "none";
  maskedKey: string | null;
  model: string;
}> {
  const dbKey = (await getSetting("gemini_api_key"))?.trim() || "";
  const envKey = (process.env.GEMINI_API_KEY || "").trim();
  const dbModel = await getSetting("gemini_model");
  const model = normalizeModelName(dbModel || process.env.GEMINI_MODEL);

  const apiKey = dbKey || envKey || null;
  const source = dbKey ? "database" : envKey ? "env" : "none";

  let maskedKey: string | null = null;
  if (apiKey) {
    if (apiKey.length <= 8) {
      maskedKey = "********";
    } else {
      maskedKey = `${apiKey.slice(0, 4)}••••••••${apiKey.slice(-4)}`;
    }
  }

  return { apiKey, source, maskedKey, model };
}

const CONSULTING_RESPONSE_JSON_SCHEMA = {
  type: "object",
  properties: {
    areas: {
      type: "array",
      description:
        "Akademisyenin sanayiye doğrudan danışmanlık, Ar-Ge, ürün/süreç geliştirme, test veya teknik çözüm sunabileceği en güçlü 5 alan.",
      items: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description:
              "Net, sanayi odaklı ve anlaşılır danışmanlık alanı başlığı (Türkçe, örn: 'Teknik Tekstillerde Güç Tutuşurluk ve Geri Dönüştürülmüş Elyaf Optimizasyonu').",
          },
          description: {
            type: "string",
            description:
              "Firmalara bu alanda hangi somut problemlerin çözümünde, ürün/proses geliştirmede veya Ar-Ge projelerinde nasıl katkı sağlanabileceğinin 2-3 cümlelik açıklaması (Türkçe).",
          },
          targetSectors: {
            type: "array",
            items: { type: "string" },
            description:
              "Bu danışmanlıktan doğrudan faydalanabilecek 2 ila 4 sanayi sektörü (Türkçe, örn: 'Halı ve Ev Tekstili', 'Kompozit ve Savunma Sanayi').",
          },
          evidence: {
            type: "string",
            description:
              "AKBİS profili ve güncel CV'deki hangi patent, proje, makale, tez veya uygulama deneyimine dayandığının kısa özeti (Türkçe).",
          },
        },
        required: ["title", "description", "targetSectors", "evidence"],
      },
    },
  },
  required: ["areas"],
};

const ConsultingResponseZod = z.object({
  areas: z
    .array(
      z.object({
        title: z.string().min(3),
        description: z.string().min(10),
        targetSectors: z.array(z.string()).default([]),
        evidence: z.string().default(""),
      })
    )
    .min(1)
    .max(8),
});

function buildAkbisDossierText(researcher: ResearcherDetail): string {
  const d = researcher.akbisData;
  const lines: string[] = [];

  lines.push("=== AKBİS AKADEMİSYEN PROFİLİ ===");
  lines.push(
    `Ad Soyad / Unvan: ${researcher.title ? researcher.title + " " : ""}${researcher.fullName}`
  );
  if (researcher.university) lines.push(`Üniversite: ${researcher.university}`);
  if (researcher.faculty) lines.push(`Fakülte: ${researcher.faculty}`);
  if (researcher.department) lines.push(`Bölüm: ${researcher.department}`);
  if (researcher.basicField) lines.push(`Temel Alan: ${researcher.basicField}`);
  if (researcher.scienceField)
    lines.push(`Bilim Alanı: ${researcher.scienceField}`);
  if (researcher.keywords.length)
    lines.push(`Anahtar Kelimeler: ${researcher.keywords.join(", ")}`);

  if (d.education.length) {
    lines.push("\n--- EĞİTİM BİLGİLERİ ---");
    for (const e of d.education) {
      lines.push(
        `- [${e.degree} | ${e.years}] ${e.university} / ${e.facultyOrInstitute} / ${e.departmentOrProgram}`
      );
    }
  }

  if (d.patents.length) {
    lines.push(`\n--- PATENTLER (${d.patents.length} Adet) ---`);
    for (const p of d.patents) {
      lines.push(
        `- ${p.title} (${p.patentInfo}) [${p.badges.join(", ")}]`
      );
    }
  }

  if (d.projects.length) {
    lines.push(`\n--- PROJELER (${d.projects.length} Adet) ---`);
    for (const p of d.projects) {
      lines.push(
        `- ${p.title} | Görev: ${p.role} | Tür: ${p.projectType} | Tarih: ${p.dateRange} (${p.status})`
      );
    }
  }

  if (d.articles.length) {
    lines.push(
      `\n--- MAKALELER (Toplam ${d.articles.length} Adet, İlk 40 Güncel Makale) ---`
    );
    for (const a of d.articles.slice(0, 40)) {
      lines.push(
        `- (${a.year || ""}) ${a.title} — ${a.journal} [${a.badges.join(", ")}]`
      );
    }
  }

  if (d.books.length) {
    lines.push(`\n--- KİTAPLAR VE KİTAP BÖLÜMLERİ (${d.books.length} Adet) ---`);
    for (const b of d.books) {
      lines.push(
        `- (${b.year || ""}) ${b.title}${b.chapterTitle ? " / Bölüm: " + b.chapterTitle : ""}`
      );
    }
  }

  if (d.theses.length) {
    lines.push(`\n--- YÖNETİLEN LİSANSÜSTÜ TEZLER (${d.theses.length} Adet) ---`);
    for (const t of d.theses.slice(0, 25)) {
      lines.push(`- [${t.level} - ${t.year}] ${t.title} (${t.status})`);
    }
  }

  if (d.proceedings.length) {
    lines.push(
      `\n--- BİLDİRİLER (Toplam ${d.proceedings.length} Adet, İlk 25 Güncel Bildiri) ---`
    );
    for (const pr of d.proceedings.slice(0, 25)) {
      lines.push(`- (${pr.year || ""}) ${pr.title} — ${pr.conference}`);
    }
  }

  if (d.courses.length) {
    const uniqueCourseNames = Array.from(
      new Set(d.courses.map((c) => `[${c.level}] ${c.courseName}`))
    );
    lines.push(
      `\n--- VERİLEN DERSLER (${uniqueCourseNames.length} Farklı Ders) ---`
    );
    for (const cn of uniqueCourseNames.slice(0, 30)) {
      lines.push(`- ${cn}`);
    }
  }

  if (d.awards.length) {
    lines.push(`\n--- ÖDÜLLER ---`);
    for (const aw of d.awards) {
      lines.push(`- (${aw.year}) ${aw.title} — ${aw.organization}`);
    }
  }

  if (d.memberships.length) {
    lines.push(`\n--- MESLEKİ ÜYELİKLER ---`);
    for (const m of d.memberships) {
      lines.push(`- ${m.organization} (${m.role}, ${m.year})`);
    }
  }

  return lines.join("\n");
}

const SYSTEM_INSTRUCTION = `Sen bir Teknoloji Transfer Ofisi (TTO) Üniversite-Sanayi İşbirliği Baş Uzmanısın.
Görevin, bir akademisyenin:
1) Üniversite AKBİS sisteminden çekilen tüm akademik çıktılarını (patentler, Ar-Ge projeleri, makaleler, yönetilen tezler, kitaplar, verilen dersler) VE
2) Akademisyenin yüklediği güncel CV belgesini
birlikte derinlemesine analiz ederek, akademisyenin SANAYİYE DANIŞMANLIK VEREBİLECEĞİ EN GÜÇLÜ TOP 5 ALANI belirlemektir.

Kurallar:
- Tam olarak 5 adet (Top 5) birbirinden ayrışan, spesifik ve sanayide karşılığı yüksek danışmanlık alanı üret.
- Çok genel akademik ders isimleri ("Makine Mühendisliği", "Tekstil Bilimi" gibi) YAZMA. Bunun yerine bir sanayi firmasının Ar-Ge merkezi veya üretim tesisinin gerçekten hizmet/danışmanlık alacağı somut uzmanlık ve problem çözme alanları yaz.
- Patentlere, tamamlanmış/devam eden projelere ve güncel CV'deki en son çalışmalara, cihaz/test/yazılım/prototip yetkinliklerine özel ağırlık ver.
- Tüm çıktılar akıcı, kurumsal ve doğru Türkçe ile yazılmalıdır.`;

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              `${label} zaman aşımına uğradı (${Math.round(ms / 1000)} sn). Lütfen Ayarlar'dan geçerli bir Google AI Studio API anahtarı (AIzaSy...) tanımlı olduğunu doğrulayın.`
            )
          );
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function generateTop5ConsultingAreas(params: {
  researcher: ResearcherDetail;
  cv: {
    filename: string;
    mimeType: string;
    fileData: Buffer;
    extractedText: string | null;
  };
}): Promise<ConsultingArea[]> {
  const { apiKey, model } = await resolveGeminiConfig();
  if (!apiKey) {
    throw new Error(
      "Gemini API anahtarı tanımlı değil. Lütfen TTO Yönetim Panelindeki 'Ayarlar' bölümünden veya .env dosyasındaki GEMINI_API_KEY değişkeninden API anahtarını girin."
    );
  }

  const akbisDossier = buildAkbisDossierText(params.researcher);
  const isVertexExpressKey = apiKey.startsWith("AQ.");

  if (isVertexExpressKey) {
    const ai = new GoogleGenAI({
      apiKey,
      vertexai: true,
      httpOptions: { timeout: 50_000 },
    });

    const parts: Array<any> = [];
    if (params.cv.mimeType === "application/pdf") {
      parts.push({
        inlineData: {
          data: params.cv.fileData.toString("base64"),
          mimeType: "application/pdf",
        },
      });
      parts.push({
        text: `Ekteki PDF dosyası akademisyenin yüklediği güncel CV'dir (${params.cv.filename}).\n\nAşağıda ise aynı akademisyenin AKBİS sisteminden çekilen tüm akademik verileri yer almaktadır:\n\n${akbisDossier}\n\nLütfen hem ekteki güncel CV'yi hem de AKBİS verilerini sentezleyerek akademisyenin sanayiye danışmanlık verebileceği Top 5 alanı JSON şemasına uygun olarak çıkar.`,
      });
    } else {
      const cvText = params.cv.extractedText || "";
      parts.push({
        text: `=== AKADEMİSYENİN YÜKLEDİĞİ GÜNCEL CV (${params.cv.filename}) ===\n${cvText}\n\n${akbisDossier}\n\nLütfen hem güncel CV'yi hem de AKBİS verilerini sentezleyerek akademisyenin sanayiye danışmanlık verebileceği Top 5 alanı JSON şemasına uygun olarak çıkar.`,
      });
    }

    const response = await withTimeout(
      ai.models.generateContent({
        model,
        contents: [{ role: "user", parts }],
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseMimeType: "application/json",
          responseJsonSchema: CONSULTING_RESPONSE_JSON_SCHEMA,
        },
      }),
      55_000,
      "Yapay zeka analizi"
    );

    const rawText = response.text;
    if (!rawText) {
      throw new Error("Yapay zeka boş yanıt döndürdü. Lütfen tekrar deneyin.");
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new Error("Yapay zeka yanıtı geçerli bir JSON formatında ayrıştırılamadı.");
    }

    const validated = ConsultingResponseZod.parse(parsedJson);
    return validated.areas.slice(0, 5).map((item) => ({
      id: crypto.randomUUID(),
      title: item.title.trim(),
      description: item.description.trim(),
      targetSectors: item.targetSectors
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 5),
      evidence: item.evidence.trim(),
      source: "ai" as const,
    }));
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { timeout: 45_000 },
  });

  const inputBlocks: Array<any> = [];

  if (params.cv.mimeType === "application/pdf") {
    inputBlocks.push({
      type: "document",
      data: params.cv.fileData.toString("base64"),
      mime_type: "application/pdf",
    });
    inputBlocks.push({
      type: "text",
      text: `Ekteki PDF dosyası akademisyenin yüklediği güncel CV'dir (${params.cv.filename}).\n\nAşağıda ise aynı akademisyenin AKBİS sisteminden çekilen tüm akademik verileri yer almaktadır:\n\n${akbisDossier}\n\nLütfen hem ekteki güncel CV'yi hem de AKBİS verilerini sentezleyerek akademisyenin sanayiye danışmanlık verebileceği Top 5 alanı JSON şemasına uygun olarak çıkar.`,
    });
  } else {
    const cvText = params.cv.extractedText || "";
    inputBlocks.push({
      type: "text",
      text: `=== AKADEMİSYENİN YÜKLEDİĞİ GÜNCEL CV (${params.cv.filename}) ===\n${cvText}\n\n${akbisDossier}\n\nLütfen hem güncel CV'yi hem de AKBİS verilerini sentezleyerek akademisyenin sanayiye danışmanlık verebileceği Top 5 alanı JSON şemasına uygun olarak çıkar.`,
    });
  }

  const interaction = await withTimeout(
    ai.interactions.create({
      model,
      system_instruction: SYSTEM_INSTRUCTION,
      input: inputBlocks,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: CONSULTING_RESPONSE_JSON_SCHEMA,
      },
      store: false,
    }),
    55_000,
    "Yapay zeka analizi"
  );

  const rawText = interaction.output_text;
  if (!rawText) {
    throw new Error("Gemini API boş yanıt döndürdü. Lütfen tekrar deneyin.");
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new Error("Gemini yanıtı geçerli bir JSON formatında ayrıştırılamadı.");
  }

  const validated = ConsultingResponseZod.parse(parsedJson);

  return validated.areas.slice(0, 5).map((item) => ({
    id: crypto.randomUUID(),
    title: item.title.trim(),
    description: item.description.trim(),
    targetSectors: item.targetSectors
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 5),
    evidence: item.evidence.trim(),
    source: "ai" as const,
  }));
}

export async function testGeminiConnection(
  overrideApiKey?: string,
  overrideModel?: string
): Promise<{ ok: boolean; model: string; message: string }> {
  const resolved = await resolveGeminiConfig();
  const apiKey = (overrideApiKey?.trim() || resolved.apiKey || "").trim();
  const model = normalizeModelName(overrideModel || resolved.model);

  if (!apiKey) {
    throw new Error("Test edilecek Gemini API anahtarı bulunamadı.");
  }

  const isVertexExpressKey = apiKey.startsWith("AQ.");

  if (isVertexExpressKey) {
    const ai = new GoogleGenAI({
      apiKey,
      vertexai: true,
      httpOptions: { timeout: 20_000 },
    });
    const response = await withTimeout(
      ai.models.generateContent({
        model,
        contents: "Sadece 'OK' yaz.",
      }),
      20_000,
      "Vertex AI bağlantı testi"
    );
    return {
      ok: true,
      model,
      message: `Bağlantı başarılı (${model} - Vertex Express): ${(response.text || "OK").trim().slice(0, 40)}`,
    };
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { timeout: 20_000 },
  });
  const interaction = await withTimeout(
    ai.interactions.create({
      model,
      input: "Sadece 'OK' yaz.",
      store: false,
    }),
    20_000,
    "Gemini API bağlantı testi"
  );

  return {
    ok: true,
    model,
    message: `Bağlantı başarılı (${model}): ${(interaction.output_text || "OK").trim().slice(0, 40)}`,
  };
}
