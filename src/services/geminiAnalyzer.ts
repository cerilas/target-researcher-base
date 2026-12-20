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
  timeoutMessage: string
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(timeoutMessage));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function extractRawErrorText(err: unknown): string {
  if (!err) return "";
  if (typeof err === "string") return err;
  const anyErr = err as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof anyErr.message === "string") parts.push(anyErr.message);
  if (typeof anyErr.body === "string") parts.push(anyErr.body);
  else if (anyErr.body && typeof anyErr.body === "object") {
    try {
      parts.push(JSON.stringify(anyErr.body));
    } catch {
      // ignore
    }
  }
  return parts.join(" ").trim();
}

function formatAdminGeminiError(err: unknown): string {
  const raw = extractRawErrorText(err);
  if (!raw) return "API bağlantı testi başarısız oldu.";

  if (raw.includes("API_KEY_SERVICE_BLOCKED")) {
    return (
      "Bu API anahtarında servis kısıtlaması bulunuyor (API_KEY_SERVICE_BLOCKED). " +
      "Lütfen Google AI Studio (aistudio.google.com/api-keys) üzerinden oluşturulan bir anahtar (AQ.... veya AIzaSy...) kullandığınızı " +
      "veya Google Cloud Console -> Credentials ekranında 'Generative Language API' kısıtlamasının açık olduğunu doğrulayın."
    );
  }

  if (raw.includes("SERVICE_DISABLED")) {
    return (
      "Bu anahtarın bağlı olduğu Google Cloud projesinde Generative Language API etkin değil (SERVICE_DISABLED). " +
      "Google Cloud Console üzerinden Generative Language API'yi etkinleştirin veya aistudio.google.com/api-keys üzerinden yeni bir anahtar oluşturun."
    );
  }

  if (
    raw.includes("API_KEY_INVALID") ||
    raw.includes("ACCESS_TOKEN_TYPE_UNSUPPORTED") ||
    raw.includes("UNAUTHENTICATED") ||
    raw.includes("Status 401")
  ) {
    return "Girilen API anahtarı geçersiz veya yetkisiz. Lütfen aistudio.google.com/api-keys adresinden alınan geçerli bir anahtar (AQ.... veya AIzaSy...) girin.";
  }

  if (raw.includes("RESOURCE_EXHAUSTED") || raw.includes("Status 429") || raw.includes('"code":429')) {
    return "API anahtarının kota veya anlık istek limiti aşıldı (429). Birkaç saniye sonra tekrar deneyin veya farklı bir proje anahtarı kullanın.";
  }

  // Try extracting clean JSON error message if present
  const jsonStart = raw.indexOf('{"error"');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart));
      const msg = parsed?.error?.message;
      if (typeof msg === "string" && msg.trim()) {
        return msg.trim();
      }
    } catch {
      // fall through
    }
  }

  return raw.slice(0, 350);
}

function formatInviteAiError(err: unknown): string {
  const raw = extractRawErrorText(err);
  if (raw.includes("zaman aşımına uğradı") || raw.includes("timed out") || raw.includes("Timeout")) {
    return "Yapay zeka analizi yoğunluk nedeniyle zaman aşımına uğradı. Lütfen 'Yeniden Analiz Et' butonuna tıklayın veya danışmanlık alanlarınızı manuel ekleyin.";
  }
  if (
    raw.includes("API_KEY_SERVICE_BLOCKED") ||
    raw.includes("SERVICE_DISABLED") ||
    raw.includes("API_KEY_INVALID") ||
    raw.includes("UNAUTHENTICATED") ||
    raw.includes("PERMISSION_DENIED")
  ) {
    return "Yapay zeka servisi yapılandırmasında yetki kısıtlaması tespit edildi. Lütfen TTO yetkilisine bilgi verin veya danışmanlık alanlarınızı aşağıdan manuel olarak ekleyin.";
  }
  if (raw.includes("RESOURCE_EXHAUSTED") || raw.includes("Status 429") || raw.includes('"code":429')) {
    return "Yapay zeka servisi şu an yoğun (kota limiti). Lütfen kısa bir süre bekleyip 'Yeniden Analiz Et' butonuna tıklayın.";
  }
  return "Yapay zeka analizi sırasında teknik bir sorun oluştu. Lütfen tekrar deneyin veya danışmanlık alanlarınızı manuel olarak düzenleyin.";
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
      "Yapay zeka servisi henüz yapılandırılmamış. Lütfen TTO yetkilisi ile iletişime geçin veya danışmanlık alanlarınızı manuel olarak ekleyin."
    );
  }

  const akbisDossier = buildAkbisDossierText(params.researcher);

  const mapValidatedAreas = (rawText: string): ConsultingArea[] => {
    const parsedJson = JSON.parse(rawText);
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
  };

  const runVertexFallback = async (): Promise<ConsultingArea[]> => {
    const vertexAi = new GoogleGenAI({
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
      vertexAi.models.generateContent({
        model,
        contents: [{ role: "user", parts }],
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseMimeType: "application/json",
          responseJsonSchema: CONSULTING_RESPONSE_JSON_SCHEMA,
        },
      }),
      55_000,
      "Yapay zeka analizi zaman aşımına uğradı."
    );

    if (!response.text) {
      throw new Error("Yapay zeka boş yanıt döndürdü. Lütfen tekrar deneyin.");
    }
    return mapValidatedAreas(response.text);
  };

  try {
    // Primary path: Google AI Studio / Gemini Developer API (generativelanguage.googleapis.com)
    // Supports both new Google AI Studio Authorization keys (AQ....) and legacy Standard keys (AIzaSy...).
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { timeout: 50_000 },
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

    try {
      const interaction = await withTimeout(
        ai.interactions.create(
          {
            model,
            system_instruction: SYSTEM_INSTRUCTION,
            input: inputBlocks,
            generation_config: {
              thinking_level: "low",
            },
            response_format: {
              type: "text",
              mime_type: "application/json",
              schema: CONSULTING_RESPONSE_JSON_SCHEMA,
            },
            store: false,
          },
          {
            timeout_ms: 50_000,
            retries: { strategy: "none" },
          }
        ),
        55_000,
        "Yapay zeka analizi zaman aşımına uğradı."
      );

      if (!interaction.output_text) {
        throw new Error("Yapay zeka boş yanıt döndürdü. Lütfen tekrar deneyin.");
      }

      return mapValidatedAreas(interaction.output_text);
    } catch (primaryErr: unknown) {
      const rawPrimary = extractRawErrorText(primaryErr);
      if (
        apiKey.startsWith("AQ.") &&
        rawPrimary.includes("API_KEY_SERVICE_BLOCKED")
      ) {
        return await runVertexFallback();
      }
      throw primaryErr;
    }
  } catch (err: unknown) {
    console.error("[AI Analysis Error]", extractRawErrorText(err));
    throw new Error(formatInviteAiError(err));
  }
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

  try {
    // Primary path: Google AI Studio / Gemini Developer API (generativelanguage.googleapis.com)
    // Supports both Google AI Studio Authorization keys (AQ....) and Standard keys (AIzaSy...).
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { timeout: 18_000 },
    });

    try {
      const interaction = await withTimeout(
        ai.interactions.create(
          {
            model,
            input: "Sadece 'OK' yaz.",
            generation_config: {
              thinking_level: "minimal",
            },
            store: false,
          },
          {
            timeout_ms: 18_000,
            retries: { strategy: "none" },
          }
        ),
        20_000,
        "API bağlantı testi zaman aşımına uğradı (20 sn). Lütfen aistudio.google.com/api-keys üzerinden alınan geçerli bir anahtar (AQ.... veya AIzaSy...) kullandığınızı doğrulayın."
      );

      return {
        ok: true,
        model,
        message: `Bağlantı başarılı (${model}): ${(interaction.output_text || "OK").trim().slice(0, 40)}`,
      };
    } catch (primaryErr: unknown) {
      const rawPrimary = extractRawErrorText(primaryErr);
      // Fallback to Vertex AI Express ONLY if generativelanguage.googleapis.com explicitly blocks this AQ. key
      if (
        apiKey.startsWith("AQ.") &&
        rawPrimary.includes("API_KEY_SERVICE_BLOCKED")
      ) {
        const vertexAi = new GoogleGenAI({
          apiKey,
          vertexai: true,
          httpOptions: { timeout: 18_000 },
        });
        const response = await withTimeout(
          vertexAi.models.generateContent({
            model,
            contents: "Sadece 'OK' yaz.",
          }),
          20_000,
          "Vertex AI bağlantı testi zaman aşımına uğradı (20 sn)."
        );
        return {
          ok: true,
          model,
          message: `Bağlantı başarılı (${model} - Vertex AI): ${(response.text || "OK").trim().slice(0, 40)}`,
        };
      }
      throw primaryErr;
    }
  } catch (err: unknown) {
    throw new Error(formatAdminGeminiError(err));
  }
}
