import mammoth from "mammoth";

export interface ProcessedCv {
  mimeType: string;
  extractedText: string | null;
  isPdf: boolean;
}

const MAX_CV_BYTES = 20 * 1024 * 1024; // 20 MB

export async function processUploadedCv(params: {
  buffer: Buffer;
  filename: string;
  mimeType: string;
}): Promise<ProcessedCv> {
  const { buffer, filename, mimeType } = params;

  if (!buffer || buffer.length === 0) {
    throw new Error("Yüklenen CV dosyası boş.");
  }

  if (buffer.length > MAX_CV_BYTES) {
    throw new Error("CV dosya boyutu en fazla 20 MB olabilir.");
  }

  const lowerName = filename.toLowerCase();
  const isPdf =
    mimeType === "application/pdf" ||
    lowerName.endsWith(".pdf") ||
    buffer.subarray(0, 5).toString("ascii") === "%PDF-";

  if (isPdf) {
    return {
      mimeType: "application/pdf",
      extractedText: null, // Sent directly to Gemini as multimodal PDF document
      isPdf: true,
    };
  }

  const isDocx =
    mimeType ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    lowerName.endsWith(".docx");

  if (isDocx) {
    const result = await mammoth.extractRawText({ buffer });
    const text = result.value.trim();
    if (!text) {
      throw new Error(
        "DOCX dosyasından metin okunamadı. Lütfen geçerli bir DOCX veya PDF formatında CV yükleyin."
      );
    }
    return {
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      extractedText: text,
      isPdf: false,
    };
  }

  const isText =
    mimeType.startsWith("text/") ||
    lowerName.endsWith(".txt") ||
    lowerName.endsWith(".md");

  if (isText) {
    const text = buffer.toString("utf-8").trim();
    if (!text) {
      throw new Error("Metin dosyası boş görünüyor.");
    }
    return {
      mimeType: "text/plain",
      extractedText: text,
      isPdf: false,
    };
  }

  throw new Error(
    "Desteklenmeyen dosya formatı. Lütfen PDF (.pdf), Word (.docx) veya Metin (.txt) formatında CV yükleyin."
  );
}
