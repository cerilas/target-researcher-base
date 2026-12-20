import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import {
  getLatestResearcherCvWithData,
  getResearcherByInviteToken,
  markInviteOpened,
  saveAiSuggestedAreas,
  saveApprovedConsultingAreas,
  saveResearcherCv,
} from "../db/repository.js";
import { processUploadedCv } from "../services/cvProcessor.js";
import {
  generateTop5ConsultingAreas,
  resolveGeminiConfig,
} from "../services/geminiAnalyzer.js";
import type { ConsultingArea } from "../shared/types.js";

export const inviteRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 20 * 1024 * 1024, // 20 MB
  },
});

const ApprovePayloadSchema = z.object({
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
          .default("professor_added"),
      })
    )
    .min(1, "En az 1 danışmanlık alanı seçmeli veya eklemelisiniz.")
    .max(15, "En fazla 15 danışmanlık alanı kaydedilebilir."),
  professorNotes: z.string().trim().max(2000).optional().nullable(),
});

inviteRouter.get("/:token", async (req: Request, res: Response) => {
  try {
    const token = String(req.params.token || "").trim();
    const researcher = await getResearcherByInviteToken(token);
    if (!researcher) {
      res.status(404).json({
        error:
          "Bu davet bağlantısı geçersiz veya süresi dolmuş. Lütfen TTO yetkilisi ile iletişime geçin.",
      });
      return;
    }

    await markInviteOpened(researcher.id);
    const gemini = await resolveGeminiConfig();

    res.json({
      researcher: {
        title: researcher.title,
        fullName: researcher.fullName,
        photoUrl: researcher.photoUrl,
        university: researcher.university,
        faculty: researcher.faculty,
        department: researcher.department,
        basicField: researcher.basicField,
        scienceField: researcher.scienceField,
        keywords: researcher.keywords,
        stats: researcher.stats,
        lastSyncedAt: researcher.lastSyncedAt,
        workflowStatus: researcher.workflowStatus,
        latestCv: researcher.latestCv,
        aiSuggestedAreas: researcher.aiSuggestedAreas,
        approvedConsultingAreas: researcher.approvedConsultingAreas,
        professorNotes: researcher.professorNotes,
        approvedAt: researcher.approvedAt,
      },
      geminiConfigured: Boolean(gemini.apiKey),
    });
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "Davet bilgileri yüklenirken hata oluştu.",
    });
  }
});

inviteRouter.post(
  "/:token/cv",
  upload.single("cv"),
  async (req: Request, res: Response) => {
    try {
      const token = String(req.params.token || "").trim();
      const researcher = await getResearcherByInviteToken(token);
      if (!researcher) {
        res.status(404).json({ error: "Geçersiz davet bağlantısı." });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).json({
          error: "Lütfen yüklemek için güncel CV dosyanızı seçin (PDF, DOCX veya TXT).",
        });
        return;
      }

      // Fix potential latin1-encoded UTF-8 filenames in multipart headers
      let originalName = file.originalname || "cv.pdf";
      try {
        const decoded = Buffer.from(originalName, "latin1").toString("utf8");
        if (!decoded.includes("\uFFFD")) {
          originalName = decoded;
        }
      } catch {
        // keep originalName
      }

      const processed = await processUploadedCv({
        buffer: file.buffer,
        filename: originalName,
        mimeType: file.mimetype,
      });

      const savedCv = await saveResearcherCv({
        researcherId: researcher.id,
        filename: originalName,
        mimeType: processed.mimeType,
        fileSize: file.size,
        fileData: file.buffer,
        extractedText: processed.extractedText,
      });

      let suggestedAreas: ConsultingArea[] = [];
      let analysisError: string | null = null;

      try {
        suggestedAreas = await generateTop5ConsultingAreas({
          researcher,
          cv: {
            filename: originalName,
            mimeType: processed.mimeType,
            fileData: file.buffer,
            extractedText: processed.extractedText,
          },
        });
        await saveAiSuggestedAreas(researcher.id, suggestedAreas);
      } catch (aiErr: any) {
        analysisError =
          aiErr?.message ||
          "Yapay zeka analizi sırasında bir sorun oluştu. Alanları manuel ekleyebilir veya tekrar analiz deneyebilirsiniz.";
      }

      res.json({
        latestCv: savedCv,
        suggestedAreas,
        analysisError,
      });
    } catch (err: any) {
      res.status(400).json({
        error: err?.message || "CV yüklenirken hata oluştu.",
      });
    }
  }
);

inviteRouter.post("/:token/reanalyze", async (req: Request, res: Response) => {
  try {
    const token = String(req.params.token || "").trim();
    const researcher = await getResearcherByInviteToken(token);
    if (!researcher) {
      res.status(404).json({ error: "Geçersiz davet bağlantısı." });
      return;
    }

    const latestCv = await getLatestResearcherCvWithData(researcher.id);
    if (!latestCv) {
      res.status(400).json({
        error: "Analiz için önce güncel CV dosyanızı yüklemeniz gerekmektedir.",
      });
      return;
    }

    const suggestedAreas = await generateTop5ConsultingAreas({
      researcher,
      cv: {
        filename: latestCv.filename,
        mimeType: latestCv.mimeType,
        fileData: latestCv.fileData,
        extractedText: latestCv.extractedText,
      },
    });
    await saveAiSuggestedAreas(researcher.id, suggestedAreas);

    res.json({ suggestedAreas });
  } catch (err: any) {
    res.status(400).json({
      error: err?.message || "Yeniden analiz sırasında hata oluştu.",
    });
  }
});

inviteRouter.post("/:token/approve", async (req: Request, res: Response) => {
  try {
    const token = String(req.params.token || "").trim();
    const researcher = await getResearcherByInviteToken(token);
    if (!researcher) {
      res.status(404).json({ error: "Geçersiz davet bağlantısı." });
      return;
    }

    const parsed = ApprovePayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      res.status(400).json({
        error: firstIssue?.message || "Geçersiz danışmanlık alanı verisi.",
      });
      return;
    }

    const normalizedAreas: ConsultingArea[] = parsed.data.areas.map((a) => ({
      id: a.id || crypto.randomUUID(),
      title: a.title,
      description: a.description,
      targetSectors: a.targetSectors.filter(Boolean),
      evidence: a.evidence || "",
      source: a.source,
    }));

    await saveApprovedConsultingAreas({
      researcherId: researcher.id,
      areas: normalizedAreas,
      professorNotes: parsed.data.professorNotes ?? null,
    });

    res.json({
      ok: true,
      approvedConsultingAreas: normalizedAreas,
      approvedAt: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(500).json({
      error: err?.message || "Danışmanlık alanları kaydedilirken hata oluştu.",
    });
  }
});
