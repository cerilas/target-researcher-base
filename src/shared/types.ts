export interface ExternalProfileLink {
  platform: string;
  label: string;
  url: string;
  identifier?: string;
}

export interface EducationItem {
  degree: string;
  years: string;
  university: string;
  facultyOrInstitute: string;
  departmentOrProgram: string;
  country: string;
}

export interface AcademicHistoryItem {
  title: string;
  years: string;
  university: string;
  faculty: string;
  department: string;
  division: string;
}

export interface BookItem {
  index: number;
  title: string;
  chapterTitle?: string;
  authors: string;
  publisherInfo: string;
  isbn?: string;
  year?: string;
  badges: string[];
}

export interface ArticleItem {
  index: number;
  title: string;
  authors: string;
  journal: string;
  publicationInfo: string;
  year?: string;
  badges: string[];
}

export interface ProceedingItem {
  index: number;
  title: string;
  authors: string;
  conference: string;
  venueAndDate: string;
  year?: string;
  badges: string[];
}

export interface ProjectItem {
  index: number;
  title: string;
  dateRange: string;
  projectType: string;
  role: string;
  scope: string;
  status: string;
  badges: string[];
}

export interface CourseItem {
  level: string;
  index: number;
  term: string;
  courseName: string;
  language: string;
  hours: string;
}

export interface ThesisItem {
  level: string;
  index: number;
  status: string;
  title: string;
  studentName: string;
  source: string;
  year: string;
}

export interface AwardItem {
  year: string;
  organizationType: string;
  title: string;
  organization: string;
  category: string;
}

export interface PatentItem {
  index: number;
  title: string;
  applicants: string;
  inventors: string;
  patentInfo: string;
  year?: string;
  badges: string[];
}

export interface MembershipItem {
  index: number;
  organization: string;
  role: string;
  year: string;
  badges: string[];
}

export interface AdminDutyItem {
  years: string;
  scope: string;
  title: string;
  organization: string;
  details: string;
}

export interface ExtraSectionItem {
  sectionId: string;
  sectionTitle: string;
  items: Array<{
    title: string;
    details: string;
    badges: string[];
  }>;
}

export interface AkbisStats {
  articleCount: number;
  proceedingCount: number;
  bookCount: number;
  projectCount: number;
  patentCount: number;
  thesisCount: number;
  courseCount: number;
  awardCount: number;
  membershipCount: number;
  adminDutyCount: number;
  educationCount: number;
  academicHistoryCount: number;
}

export interface AkbisDetailedData {
  education: EducationItem[];
  academicHistory: AcademicHistoryItem[];
  books: BookItem[];
  articles: ArticleItem[];
  proceedings: ProceedingItem[];
  projects: ProjectItem[];
  courses: CourseItem[];
  theses: ThesisItem[];
  awards: AwardItem[];
  patents: PatentItem[];
  memberships: MembershipItem[];
  adminDuties: AdminDutyItem[];
  extraSections: ExtraSectionItem[];
}

export interface ScrapedAkbisProfile {
  akbisUrl: string;
  akbisId: string;
  title: string;
  fullName: string;
  photoUrl: string | null;
  university: string;
  faculty: string;
  department: string;
  basicField: string;
  scienceField: string;
  keywords: string[];
  email: string | null;
  phone: string | null;
  externalLinks: ExternalProfileLink[];
  stats: AkbisStats;
  data: AkbisDetailedData;
}

export interface ConsultingArea {
  id: string;
  title: string;
  description: string;
  targetSectors: string[];
  evidence: string;
  source:
    | "ai"
    | "professor_edited"
    | "professor_added"
    | "admin_edited"
    | "admin_added";
}

export type WorkflowStatus =
  | "scraped"
  | "invited"
  | "cv_uploaded"
  | "ai_generated"
  | "approved";

export type SyncStatus = "pending" | "syncing" | "synced" | "error";

export interface CvMeta {
  id: number;
  filename: string;
  mimeType: string;
  fileSize: number;
  uploadedAt: string;
}

export interface ResearcherSummary {
  id: number;
  akbisUrl: string;
  akbisId: string | null;
  title: string | null;
  fullName: string;
  photoUrl: string | null;
  university: string | null;
  faculty: string | null;
  department: string | null;
  basicField: string | null;
  scienceField: string | null;
  keywords: string[];
  email: string | null;
  phone: string | null;
  stats: AkbisStats;
  syncStatus: SyncStatus;
  syncError: string | null;
  lastSyncedAt: string | null;
  inviteToken: string | null;
  inviteCreatedAt: string | null;
  inviteOpenedAt: string | null;
  workflowStatus: WorkflowStatus;
  approvedConsultingAreas: ConsultingArea[];
  aiSuggestedAreas: ConsultingArea[];
  professorNotes: string | null;
  approvedAt: string | null;
  latestCv: CvMeta | null;
  createdAt: string;
  updatedAt: string;
}

export interface ResearcherDetail extends ResearcherSummary {
  externalLinks: ExternalProfileLink[];
  akbisData: AkbisDetailedData;
}

export interface SyncLogItem {
  id: number;
  researcherId: number | null;
  researcherName?: string | null;
  triggerType: string;
  status: string;
  message: string | null;
  itemsSummary: Partial<AkbisStats> | null;
  createdAt: string;
}
