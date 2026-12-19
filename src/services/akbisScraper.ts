import * as cheerio from "cheerio";
import type {
  AcademicHistoryItem,
  AdminDutyItem,
  AkbisDetailedData,
  AkbisStats,
  ArticleItem,
  AwardItem,
  BookItem,
  CourseItem,
  EducationItem,
  ExternalProfileLink,
  ExtraSectionItem,
  MembershipItem,
  PatentItem,
  ProceedingItem,
  ProjectItem,
  ScrapedAkbisProfile,
  ThesisItem,
} from "../shared/types.js";

const DEFAULT_AKBIS_ORIGIN = "https://akbis.gaziantep.edu.tr";

const KNOWN_SECTIONS = new Set([
  "profil",
  "kitaplar",
  "makaleler",
  "bildiriler",
  "projeler",
  "dersler",
  "tezler",
  "oduller",
  "patentler",
  "uyelikler",
  "idarigorevler",
]);

function cleanWhitespace(text: string | undefined | null): string {
  if (!text) return "";
  return text.replace(/\s+/g, " ").trim();
}

function splitHtmlLines($: cheerio.CheerioAPI, el: cheerio.Cheerio<any>): string[] {
  const clone = el.clone();
  clone.find("br").replaceWith("___BR___");
  return clone
    .text()
    .split("___BR___")
    .map((s) => cleanWhitespace(s))
    .filter(Boolean);
}

function extractYear(text: string): string | undefined {
  const matches = text.match(/\b(19\d{2}|20\d{2})\b/g);
  return matches ? matches[matches.length - 1] : undefined;
}

export function normalizeAkbisUrl(rawInput: string): {
  akbisUrl: string;
  akbisId: string | null;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error("AKBİS profil linki boş olamaz.");
  }

  // Allow pasting bare A_ID like 123199_profesor_halil-ibrahim-celik
  if (/^\d+_[a-z0-9_-]+$/i.test(trimmed)) {
    const url = `${DEFAULT_AKBIS_ORIGIN}/detay/?A_ID=${encodeURIComponent(trimmed)}`;
    return { akbisUrl: url, akbisId: trimmed };
  }

  let parsed: URL;
  try {
    parsed = new URL(
      trimmed.startsWith("http://") || trimmed.startsWith("https://")
        ? trimmed
        : `https://${trimmed}`
    );
  } catch {
    throw new Error("Geçersiz AKBİS URL formatı.");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Sadece HTTP/HTTPS protokolleri desteklenir.");
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    host.endsWith(".internal") ||
    !host.endsWith(".edu.tr")
  ) {
    throw new Error(
      "Güvenlik doğrulaması: Lütfen geçerli bir üniversite AKBİS (.edu.tr) profil adresi girin."
    );
  }

  // Standardize protocol to https on akbis.gaziantep.edu.tr
  if (host === "akbis.gaziantep.edu.tr") {
    parsed.protocol = "https:";
  }

  const aId =
    parsed.searchParams.get("A_ID") ||
    parsed.searchParams.get("a_id") ||
    null;

  if (aId && parsed.pathname === "/detay") {
    parsed.pathname = "/detay/";
  }

  return {
    akbisUrl: parsed.toString(),
    akbisId: aId,
  };
}

let cachedDispatcher: unknown | null | undefined;

async function getProxyDispatcher(): Promise<unknown | null> {
  if (cachedDispatcher !== undefined) return cachedDispatcher;
  const proxyUrl = (process.env.AKBIS_PROXY_URL || "").trim();
  if (!proxyUrl) {
    cachedDispatcher = null;
    return null;
  }
  const { ProxyAgent } = await import("undici");
  cachedDispatcher = new ProxyAgent(proxyUrl);
  return cachedDispatcher;
}

function describeNetworkError(err: any): string {
  const code: string =
    err?.cause?.code || err?.code || (err?.name === "AbortError" ? "TIMEOUT" : "");
  const viaProxy = Boolean((process.env.AKBIS_PROXY_URL || "").trim());
  const geoHint = viaProxy
    ? ""
    : " Sunucu yurt dışında (ör. Railway) çalışıyorsa üniversite güvenlik duvarı yurt dışı IP'lerini engelliyor olabilir; bu durumda AKBIS_PROXY_URL ile Türkiye çıkışlı bir proxy tanımlayın.";

  switch (code) {
    case "TIMEOUT":
    case "UND_ERR_CONNECT_TIMEOUT":
    case "ETIMEDOUT":
      return `AKBİS sunucusu zaman aşımına uğradı (${code}).${geoHint}`;
    case "ECONNREFUSED":
    case "ECONNRESET":
    case "UND_ERR_SOCKET":
    case "EHOSTUNREACH":
    case "ENETUNREACH":
      return `AKBİS sunucusuna bağlantı reddedildi/kesildi (${code}).${geoHint}`;
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return `AKBİS alan adı çözümlenemedi (${code}). DNS/ağ bağlantısını kontrol edin.`;
    default:
      if (code.startsWith("ERR_TLS") || code.includes("CERT")) {
        return `AKBİS SSL sertifika doğrulaması başarısız (${code}).`;
      }
      return `AKBİS sayfasına ulaşılamadı: ${err?.message || "bilinmeyen ağ hatası"}${code ? ` (${code})` : ""}.${geoHint}`;
  }
}

async function fetchOnce(akbisUrl: string): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const dispatcher = await getProxyDispatcher();
    const init: RequestInit & { dispatcher?: any } = {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
      },
      signal: controller.signal,
    };
    if (dispatcher) init.dispatcher = dispatcher as any;

    let response: Response;
    try {
      response = await fetch(akbisUrl, init as RequestInit);
    } catch (netErr: any) {
      throw new Error(describeNetworkError(netErr));
    }

    if (!response.ok) {
      throw new Error(
        response.status === 403
          ? "AKBİS sunucusu isteği reddetti (HTTP 403). Sunucu IP adresi üniversite tarafından engelleniyor olabilir; AKBIS_PROXY_URL ile Türkiye çıkışlı proxy tanımlayın."
          : `AKBİS sayfasına ulaşılamadı (HTTP ${response.status} ${response.statusText}).`
      );
    }
    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchAkbisHtml(akbisUrl: string): Promise<string> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await fetchOnce(akbisUrl);
    } catch (err) {
      lastErr = err;
      console.error(
        `[AKBİS] ${akbisUrl} çekim denemesi ${attempt}/3 başarısız:`,
        (err as Error)?.message
      );
      if (attempt < 3) await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("AKBİS sayfası çekilemedi.");
}

export function parseAkbisHtml(
  html: string,
  rawUrl: string
): ScrapedAkbisProfile {
  const { akbisUrl, akbisId } = normalizeAkbisUrl(rawUrl);
  const $ = cheerio.load(html);

  // 1. Title & Full Name
  let title = "";
  let fullName = "";

  const profilTitleH2 = $("#profil .section-title h2").first();
  if (profilTitleH2.length) {
    const titleEl = profilTitleH2.find("i").first();
    title = cleanWhitespace(titleEl.text());
    const clone = profilTitleH2.clone();
    clone.find("i").remove();
    fullName = cleanWhitespace(clone.text());
  }

  if (!fullName) {
    const topLines = splitHtmlLines($, $("#profile-top h1.sitename").first());
    if (topLines.length >= 2) {
      title = title || topLines[0];
      fullName = topLines.slice(1).join(" ");
    } else if (topLines.length === 1) {
      fullName = topLines[0];
    }
  }

  if (!fullName) {
    throw new Error(
      "AKBİS profil sayfasında akademisyen adı bulunamadı. Lütfen profil linkinin doğru olduğundan emin olun."
    );
  }

  // 2. Photo URL
  let photoUrl: string | null = null;
  const imgSrc =
    $("#profil img.profile-img").first().attr("src") ||
    $("#profile-top img").first().attr("src");
  if (imgSrc && cleanWhitespace(imgSrc)) {
    try {
      photoUrl = new URL(imgSrc.trim(), akbisUrl).toString();
    } catch {
      photoUrl = null;
    }
  }

  // 3. University, Faculty, Department
  let university = "";
  let faculty = "";
  let department = "";

  const orgH2 = $("#profil .content h2").first();
  if (orgH2.length) {
    university = cleanWhitespace(orgH2.find("b").first().text());
    const italics = orgH2.find("i");
    if (italics.length >= 1) {
      faculty = cleanWhitespace($(italics[0]).text());
    }
    if (italics.length >= 2) {
      department = cleanWhitespace($(italics[1]).text());
    }
  }

  if (!university) {
    university = cleanWhitespace(
      $("#profile-top .text-primary").first().text()
    );
  }

  // 4. Fields & Keywords
  const basicField = cleanWhitespace(
    $('#profil span[title="Temel Alan"]').first().text()
  );
  const scienceField = cleanWhitespace(
    $('#profil span[title="Bilim Alanı"]').first().text()
  );
  const keywordsSet = new Set<string>();
  $('#profil span[title="Anahtar Kelimeler"]').each((_, el) => {
    const kw = cleanWhitespace($(el).text());
    if (kw) keywordsSet.add(kw);
  });
  const keywords = Array.from(keywordsSet);

  // 5. Email & Phone
  let email: string | null = null;
  const emailCandidates = [
    cleanWhitespace($("#profil .bi-envelope").parent().text()),
    cleanWhitespace($("#profile-top .bi-envelope").parent().text()),
  ];
  for (const cand of emailCandidates) {
    const m = cand.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
    if (m) {
      email = m[0];
      break;
    }
    if (cand && cand.includes("@")) {
      email = cand;
      break;
    }
  }

  let phone: string | null = null;
  const phoneText = cleanWhitespace(
    $("#profil .bi-telephone").parent().find("strong").text() ||
      $("#profil .bi-telephone").parent().text()
  );
  if (phoneText) {
    phone = phoneText;
  }

  // 6. External Links (ORCID, WoS, YÖK Akademik, Scopus, Scholar, etc.)
  const externalLinksMap = new Map<string, ExternalProfileLink>();
  $('#profil a[target="_blank"], #profile-top .social-links a[target="_blank"]').each(
    (_, el) => {
      const href = cleanWhitespace($(el).attr("href"));
      if (!href || href === "#" || /[?&][a-zA-Z0-9_]+=$/.test(href)) {
        // Skip empty query links like ?authorGuidId=
        return;
      }
      const titleAttr = cleanWhitespace($(el).attr("title"));
      const textLabel = cleanWhitespace($(el).text());
      const imgAlt = cleanWhitespace($(el).find("img").attr("alt"));

      let platform = "external";
      if (href.includes("orcid.org")) platform = "orcid";
      else if (href.includes("publons.com") || href.includes("webofscience"))
        platform = "wos";
      else if (href.includes("yok.gov.tr")) platform = "yok_akademik";
      else if (href.includes("scopus.com")) platform = "scopus";
      else if (href.includes("scholar.google")) platform = "google_scholar";
      else if (href.includes("researchgate.net")) platform = "researchgate";

      const label = textLabel || imgAlt || titleAttr || platform.toUpperCase();
      externalLinksMap.set(href, {
        platform,
        label,
        url: href,
        identifier: titleAttr || undefined,
      });
    }
  );
  const externalLinks = Array.from(externalLinksMap.values());

  // 7. Education (Eğitim Bilgileri)
  const education: EducationItem[] = [];
  $("#profil h4").each((_, h4El) => {
    const headingText = cleanWhitespace($(h4El).text()).toLocaleLowerCase("tr-TR");
    if (headingText.includes("eğitim")) {
      const card = $(h4El).nextAll(".card").first();
      card.find("li.timeline__item").each((__, liEl) => {
        const timeBadges = $(liEl)
          .find(".timeline__time .badge")
          .map((___, b) => cleanWhitespace($(b).text()))
          .get();
        const titleLines = splitHtmlLines(
          $,
          $(liEl).find(".timeline__title").first()
        );
        const pointsText = cleanWhitespace(
          $(liEl).find(".timeline__points").text()
        );
        // Remove pointsText from last line if nested
        const filteredLines = titleLines.filter((l) => l !== pointsText);
        education.push({
          degree: timeBadges[0] || "",
          years: timeBadges[1] || "",
          university: filteredLines[0] || "",
          facultyOrInstitute: filteredLines[1] || "",
          departmentOrProgram: filteredLines.slice(2).join(" - "),
          country: pointsText,
        });
      });
    }
  });

  // 8. Academic History (Akademik Bilgileri)
  const academicHistory: AcademicHistoryItem[] = [];
  $("#profil .resume .resume-item").each((_, itemEl) => {
    const acadTitle = cleanWhitespace($(itemEl).find(".badge").first().text());
    const years = cleanWhitespace($(itemEl).find("h5").first().text());
    const detailDiv = $(itemEl).children("div.small").last();
    const uni = cleanWhitespace(detailDiv.find("b").first().text());
    const nonEmptyEms = detailDiv
      .find("em")
      .map((__, em) => cleanWhitespace($(em).text()))
      .get()
      .filter(Boolean);
    const division = nonEmptyEms[nonEmptyEms.length - 1] || "";

    const clone = detailDiv.clone();
    clone.find("b").remove();
    clone.find("em").remove();
    const lines = splitHtmlLines($, clone);

    academicHistory.push({
      title: acadTitle,
      years,
      university: uni,
      faculty: lines[0] || "",
      department: lines[1] || "",
      division,
    });
  });

  // 9. Books (#kitaplar)
  const books: BookItem[] = [];
  $("#kitaplar tbody tr").each((idx, trEl) => {
    const td = $(trEl).find("td").first();
    if (!td.length) return;
    const bookTitle = cleanWhitespace(td.find("strong").first().text());
    if (!bookTitle) return;

    const pLines = splitHtmlLines($, td.find("p").first());
    let chapterTitle: string | undefined;
    let authors = "";
    let publisherInfo = "";

    for (const line of pLines) {
      if (/^Bölüm Adı\s*:/i.test(line)) {
        chapterTitle = cleanWhitespace(line.replace(/^Bölüm Adı\s*:/i, ""));
      } else if (/^Yazar\(lar\)\s*:/i.test(line)) {
        authors = cleanWhitespace(line.replace(/^Yazar\(lar\)\s*:/i, ""));
      } else if (/^Yayın Yeri\s*:/i.test(line)) {
        publisherInfo = cleanWhitespace(line.replace(/^Yayın Yeri\s*:/i, ""));
      } else if (!publisherInfo) {
        publisherInfo = line;
      } else {
        publisherInfo = `${publisherInfo} ${line}`;
      }
    }

    const isbnMatch = publisherInfo.match(/ISBN\s*:\s*([0-9X-]+)/i);
    const badges = td
      .find(".badge")
      .map((__, b) => cleanWhitespace($(b).text()))
      .get()
      .filter(Boolean);

    books.push({
      index: idx + 1,
      title: bookTitle,
      chapterTitle,
      authors,
      publisherInfo,
      isbn: isbnMatch ? isbnMatch[1] : undefined,
      year: extractYear(publisherInfo),
      badges,
    });
  });

  // 10. Articles (#makaleler)
  const articles: ArticleItem[] = [];
  $("#makaleler tbody tr").each((idx, trEl) => {
    const td = $(trEl).find("td").first();
    if (!td.length) return;
    const artTitle = cleanWhitespace(td.find("strong").first().text());
    if (!artTitle) return;

    const p = td.find("p").first();
    const authors = cleanWhitespace(p.find("i, em").first().text());
    const journalRaw = cleanWhitespace(p.find("span.text-secondary").text());
    const journal = cleanWhitespace(journalRaw.replace(/^Yayın Yeri\s*:/i, ""));
    const pLines = splitHtmlLines($, p);
    const publicationInfo = pLines[pLines.length - 1] || "";

    const badges = td
      .find(".badge")
      .map((__, b) => cleanWhitespace($(b).text()))
      .get()
      .filter(Boolean);

    articles.push({
      index: idx + 1,
      title: artTitle,
      authors,
      journal,
      publicationInfo,
      year: extractYear(publicationInfo),
      badges,
    });
  });

  // 11. Proceedings (#bildiriler)
  const proceedings: ProceedingItem[] = [];
  $("#bildiriler tbody tr").each((idx, trEl) => {
    const td = $(trEl).find("td").first();
    if (!td.length) return;
    const procTitle = cleanWhitespace(td.find("strong").first().text());
    if (!procTitle) return;

    const p = td.find("p").first();
    const authors = cleanWhitespace(p.find("em, i").first().text());
    const confRaw = cleanWhitespace(p.find("span.text-secondary").text());
    const conference = cleanWhitespace(
      confRaw.replace(/^Yayın Yeri\s*:/i, "")
    );
    const pLines = splitHtmlLines($, p);
    const venueAndDate = pLines[pLines.length - 1] || "";

    const badges = td
      .find(".badge")
      .map((__, b) => cleanWhitespace($(b).text()))
      .get()
      .filter(Boolean);

    proceedings.push({
      index: idx + 1,
      title: procTitle,
      authors,
      conference,
      venueAndDate,
      year: extractYear(venueAndDate),
      badges,
    });
  });

  // 12. Projects (#projeler)
  const projects: ProjectItem[] = [];
  $("#projeler tbody tr").each((idx, trEl) => {
    const td = $(trEl).find("td").first();
    if (!td.length) return;
    const projTitle = cleanWhitespace(td.find("strong").first().text());
    if (!projTitle) return;

    const p = td.find("p").first();
    const dateRange = cleanWhitespace(p.find("span.text-secondary").text());
    const badges = td
      .find(".badge")
      .map((__, b) => cleanWhitespace($(b).text()))
      .get()
      .filter(Boolean);

    const role = badges[0] || "";
    const scope = badges[1] || "";
    const status = badges[2] || "";

    const pClone = p.clone();
    pClone.find("span.text-secondary").remove();
    pClone.find(".badge").remove();
    const projectType = cleanWhitespace(pClone.text()).replace(/,\s*$/, "");

    projects.push({
      index: idx + 1,
      title: projTitle,
      dateRange,
      projectType,
      role,
      scope,
      status,
      badges,
    });
  });

  // 13. Courses (#dersler)
  const courses: CourseItem[] = [];
  $("#dersler .accordion-item").each((_, accEl) => {
    const level =
      cleanWhitespace(
        $(accEl).find(".accordion-button .fw-bold").first().text()
      ) || "Genel";
    $(accEl)
      .find("tbody tr")
      .each((idx, trEl) => {
        const tds = $(trEl).find("td");
        if (tds.length < 3) return;
        const courseName = cleanWhitespace($(tds[2]).text());
        if (!courseName) return;
        courses.push({
          level,
          index: idx + 1,
          term: cleanWhitespace($(tds[1]).text()),
          courseName,
          language: tds.length > 3 ? cleanWhitespace($(tds[3]).text()) : "",
          hours: tds.length > 4 ? cleanWhitespace($(tds[4]).text()) : "",
        });
      });
  });

  // 14. Supervised Theses (#tezler)
  const theses: ThesisItem[] = [];
  $("#tezler .accordion-item").each((_, accEl) => {
    const level =
      cleanWhitespace(
        $(accEl).find(".accordion-button .fw-bold").first().text()
      ) || "Lisansüstü";
    $(accEl)
      .find("tbody tr")
      .each((idx, trEl) => {
        const tds = $(trEl).find("td");
        if (tds.length < 3) return;
        const thesisTitle = cleanWhitespace($(tds[2]).text());
        if (!thesisTitle) return;
        theses.push({
          level,
          index: idx + 1,
          status: cleanWhitespace($(tds[1]).text()),
          title: thesisTitle,
          studentName: tds.length > 3 ? cleanWhitespace($(tds[3]).text()) : "",
          source: tds.length > 4 ? cleanWhitespace($(tds[4]).text()) : "",
          year: tds.length > 5 ? cleanWhitespace($(tds[5]).text()) : "",
        });
      });
  });

  // 15. Awards (#oduller)
  const awards: AwardItem[] = [];
  $("#oduller li.timeline__item").each((_, liEl) => {
    const timeBadges = $(liEl)
      .find(".timeline__time .badge")
      .map((__, b) => cleanWhitespace($(b).text()))
      .get();
    const titleEl = $(liEl).find(".timeline__title").first();
    const awardTitle = cleanWhitespace(titleEl.find("b").first().text());
    const category = cleanWhitespace(
      titleEl.find(".timeline__points").text()
    );
    const clone = titleEl.clone();
    clone.find("b").remove();
    clone.find(".timeline__points").remove();
    const organization = cleanWhitespace(clone.text());

    if (awardTitle || organization) {
      awards.push({
        year: timeBadges[0] || "",
        organizationType: timeBadges[1] || "",
        title: awardTitle,
        organization,
        category,
      });
    }
  });

  // 16. Patents (#patentler)
  const patents: PatentItem[] = [];
  $("#patentler tbody tr").each((idx, trEl) => {
    const td = $(trEl).find("td").first();
    if (!td.length) return;
    const patTitle = cleanWhitespace(td.find("strong").first().text());
    if (!patTitle) return;

    const pLines = splitHtmlLines($, td.find("p").first());
    let applicants = "";
    let inventors = "";
    let patentInfo = "";

    if (pLines.length >= 1) {
      const line0 = pLines[0];
      const invSplit = line0.split(/Patent Buluş Sahipleri\s*:/i);
      if (invSplit.length > 1) {
        inventors = cleanWhitespace(invSplit[1]);
      }
      applicants = cleanWhitespace(
        invSplit[0]
          .replace(/^Patent Başvuru Sahipleri\s*:/i, "")
          .replace(/,\s*$/, "")
      );
    }
    if (pLines.length >= 2) {
      patentInfo = pLines.slice(1).join(" | ");
    }

    const badges = td
      .find(".badge")
      .map((__, b) => cleanWhitespace($(b).text()))
      .get()
      .filter(Boolean);

    patents.push({
      index: idx + 1,
      title: patTitle,
      applicants,
      inventors,
      patentInfo,
      year: extractYear(patentInfo),
      badges,
    });
  });

  // 17. Memberships (#uyelikler)
  const memberships: MembershipItem[] = [];
  $("#uyelikler tbody tr").each((idx, trEl) => {
    const td = $(trEl).find("td").first();
    if (!td.length) return;
    const org = cleanWhitespace(td.find("strong").first().text());
    if (!org) return;
    const badges = td
      .find(".badge")
      .map((__, b) => cleanWhitespace($(b).text()))
      .get()
      .filter(Boolean);

    memberships.push({
      index: idx + 1,
      organization: org,
      role: badges[0] || "",
      year: badges[1] || "",
      badges,
    });
  });

  // 18. Administrative Duties (#idarigorevler)
  const adminDuties: AdminDutyItem[] = [];
  $("#idarigorevler li.timeline__item").each((_, liEl) => {
    const timeBadges = $(liEl)
      .find(".timeline__time .badge")
      .map((__, b) => cleanWhitespace($(b).text()))
      .get();
    const titleEl = $(liEl).find(".timeline__title").first();
    const dutyTitle = cleanWhitespace(titleEl.find("b").first().text());
    const org = cleanWhitespace(
      cleanWhitespace(titleEl.find("small").first().text()).replace(/,\s*$/, "")
    );
    const details = cleanWhitespace(
      titleEl.find(".timeline__points").text()
    );

    if (dutyTitle || org) {
      adminDuties.push({
        years: timeBadges[0] || "",
        scope: timeBadges[1] || "",
        title: dutyTitle,
        organization: org,
        details,
      });
    }
  });

  // 19. Catch-all for any extra dynamic AKBİS sections (designs, artistic activities, certificates, etc.)
  const extraSections: ExtraSectionItem[] = [];
  $("section[id]").each((_, secEl) => {
    const secId = cleanWhitespace($(secEl).attr("id"));
    if (!secId || KNOWN_SECTIONS.has(secId)) return;
    const secTitle =
      cleanWhitespace($(secEl).find("h2").first().text()) || secId;
    const items: ExtraSectionItem["items"] = [];

    $(secEl)
      .find("tbody tr")
      .each((__, trEl) => {
        const td = $(trEl).find("td").first();
        if (!td.length) return;
        const itemTitle = cleanWhitespace(td.find("strong, b").first().text());
        const badges = td
          .find(".badge")
          .map((___, b) => cleanWhitespace($(b).text()))
          .get()
          .filter(Boolean);
        const clone = td.clone();
        clone.find("strong, b, .badge").remove();
        const details = cleanWhitespace(clone.text());
        if (itemTitle || details) {
          items.push({ title: itemTitle || secTitle, details, badges });
        }
      });

    $(secEl)
      .find("li.timeline__item")
      .each((__, liEl) => {
        const itemTitle = cleanWhitespace(
          $(liEl).find(".timeline__title b").first().text()
        );
        const badges = $(liEl)
          .find(".badge")
          .map((___, b) => cleanWhitespace($(b).text()))
          .get()
          .filter(Boolean);
        const details = cleanWhitespace(
          $(liEl).find(".timeline__content").text()
        );
        if (itemTitle || details) {
          items.push({ title: itemTitle || secTitle, details, badges });
        }
      });

    if (items.length > 0) {
      extraSections.push({
        sectionId: secId,
        sectionTitle: secTitle,
        items,
      });
    }
  });

  const stats: AkbisStats = {
    articleCount: articles.length,
    proceedingCount: proceedings.length,
    bookCount: books.length,
    projectCount: projects.length,
    patentCount: patents.length,
    thesisCount: theses.length,
    courseCount: courses.length,
    awardCount: awards.length,
    membershipCount: memberships.length,
    adminDutyCount: adminDuties.length,
    educationCount: education.length,
    academicHistoryCount: academicHistory.length,
  };

  const data: AkbisDetailedData = {
    education,
    academicHistory,
    books,
    articles,
    proceedings,
    projects,
    courses,
    theses,
    awards,
    patents,
    memberships,
    adminDuties,
    extraSections,
  };

  return {
    akbisUrl,
    akbisId: akbisId || "",
    title,
    fullName,
    photoUrl,
    university,
    faculty,
    department,
    basicField,
    scienceField,
    keywords,
    email,
    phone,
    externalLinks,
    stats,
    data,
  };
}

export async function scrapeAkbisProfile(
  rawUrl: string
): Promise<ScrapedAkbisProfile> {
  const { akbisUrl } = normalizeAkbisUrl(rawUrl);
  const html = await fetchAkbisHtml(akbisUrl);
  return parseAkbisHtml(html, akbisUrl);
}

export async function discoverAllAkbisProfileUrls(
  onUnitProgress?: (done: number, total: number) => void
): Promise<string[]> {
  const homeHtml = await fetchAkbisHtml(`${DEFAULT_AKBIS_ORIGIN}/`);
  const fkdMatches = Array.from(
    new Set(homeHtml.match(/\?fkd=[^"'&\s<>]+/g) || [])
  ).sort();

  const profileUrls = new Set<string>();
  const totalUnits = fkdMatches.length;
  let doneUnits = 0;

  // Fetch unit pages with concurrency = 5
  const queue = [...fkdMatches];
  const workers = Array.from({ length: 5 }, async () => {
    while (queue.length > 0) {
      const fkd = queue.shift();
      if (!fkd) break;
      try {
        const unitHtml = await fetchAkbisHtml(`${DEFAULT_AKBIS_ORIGIN}/${fkd}`);
        const matches = unitHtml.match(/detay\/\?A_ID=[^"'&\s<>]+/g) || [];
        for (const rel of matches) {
          profileUrls.add(`${DEFAULT_AKBIS_ORIGIN}/${rel}`);
        }
      } catch (err) {
        console.error(`[AKBİS Discover] Birim okunamadı (${fkd}):`, err);
      } finally {
        doneUnits++;
        onUnitProgress?.(doneUnits, totalUnits);
      }
    }
  });

  await Promise.all(workers);
  return Array.from(profileUrls);
}
