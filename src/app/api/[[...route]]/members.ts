import { zValidator } from "@hono/zod-validator";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { zipSync } from "fflate";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import writeXlsxFile, { type CellObject } from "write-excel-file/node";
import { z } from "zod";
import { db, type Executor, type Transaction } from "@/db";
import {
  type AuditChange,
  type AuditField,
  accrualTable,
  collectionTable,
  companyTable,
  memberTable,
  parameterTable,
  projectPledgeTable,
  projectTable,
  representativeMemberMapTable,
  sectorTable,
} from "@/db/schema";
import { sendApplicationNotices } from "@/lib/application-notices";
import { type AuditActor, recordAudit } from "@/lib/audit";
import {
  type AuditSpec,
  change,
  describeFields,
  describeRedacted,
  diffFields,
  diffRedacted,
  formatAudit,
} from "@/lib/audit-diff";
import { isoToDisplay, todayInIstanbul } from "@/lib/dates";
import { deleteFiles, readStoredFile } from "@/lib/file-storage";
import { memberName } from "@/lib/member-name";
import {
  hasMemberRecords,
  type MemberRecordCounts,
  memberRecordsText,
} from "@/lib/member-records";
import {
  isEstablished,
  MEMBER_STATUS_LABELS,
  type MemberStatus,
} from "@/lib/member-status";
import { formatAmount } from "@/lib/money";
import { maskNationalId } from "@/lib/national-id";
import { NOTICE_OUTCOME_LABELS } from "@/lib/notice-outcome";
import { memberOrganizationLabel } from "@/lib/organizations";
import { AIDAT_NAME_KEY } from "@/lib/parameters";
import { netgsmClient } from "@/lib/sms/netgsm";
import { compareTr } from "@/lib/turkish";
import {
  createMemberSchema,
  MAX_MEMBER_REQUEST_SIZE,
  updateMemberSchema,
} from "@/lib/zod-schemas/member";
import {
  type MemberDecision,
  memberDecisionSchema,
} from "@/lib/zod-schemas/member-decision";
import {
  applyMemberCompany,
  CompanyNotFoundError,
  companyRedactedLabels,
  deleteCompanyIfOrphaned,
  describeCompany,
  sectorName,
} from "./company-writes";
import { FOREIGN_KEY_VIOLATION, pgErrorCode } from "./db-errors";
import { datedFileName, downloadResponse, memberFileName } from "./download";
import { type AppEnv, actorOf } from "./env";
import { amountCell, dateCell, header, xlsxResponse } from "./excel";
import {
  LOGO_ORIGINAL_ALONE_ERROR,
  logoChangeSide,
  photoAuditValue,
  photoChangeSides,
  requireMultipart,
  type StoredFormFiles,
  type StoredLogo,
  storedFileNames,
  storeFormFiles,
} from "./member-files";
import {
  InvalidOrganizationsError,
  memberOrganizationsText,
  StaleOrganizationsError,
  selectMemberOrganizations,
  selectOrganizationsByMember,
  syncMemberOrganizations,
} from "./member-organizations";
import { memberPdf } from "./member-pdf";
import { idParamSchema, respondWithFirstIssue } from "./validation";

const MEMBER_NOT_FOUND_ERROR = "Üye bulunamadı";
const MISSING_SECTOR_ERROR = "Seçilen sektör bulunamadı";
const MISSING_LINK_ERROR = "Seçilen grup veya görev bulunamadı";
const NO_COMPANY_ERROR = "Üyenin firması yok";
const STATUS_LOCKED_ERROR = "Bu üyenin durumu buradan değiştirilemez";

/** A logo, removeLogo or Faaliyet Belgesi for a member without a company (400) */
class NoCompanyError extends Error {}

/** The member's own fields, logged with their values */
const memberAuditSpec: AuditSpec = {
  firstName: { label: "Adı", format: formatAudit.text },
  lastName: { label: "Soyadı", format: formatAudit.text },
  companyRole: { label: "Firmadaki Görevi", format: formatAudit.text },
  status: { label: "Durum", format: formatAudit.memberStatus },
  memberLoginDate: { label: "Üye Giriş Tarihi", format: formatAudit.date },
  email: { label: "E-posta", format: formatAudit.text },
  mobilePhone: { label: "Cep Telefonu", format: formatAudit.text },
  birthDate: { label: "Doğum Tarihi", format: formatAudit.date },
  poPositiveCardNo: { label: "PO Positive Card No", format: formatAudit.text },
  notes: { label: "Notlar", format: formatAudit.text },
};

/**
 * Data from the membership application. Its values are personal data: the
 * log records only that a value was set or cleared ("•••", see
 * `diffRedacted`), in changes and in create and delete entries alike.
 */
const applicantAuditLabels: Record<string, string> = {
  birthPlace: "Doğum Yeri",
  nationalId: "TC Kimlik No",
  education: "Eğitim Durumu",
  departmentOrProfession: "Mezun olunan bölüm / Meslek",
  otherAssociations: "Dernek, meslek grupları",
  gender: "Cinsiyet",
  referenceName: "Referans",
  identityDocument: "Kimlik Belgesi",
};

/** Staff write the rejection note about the applicant, so it's redacted too */
const REJECTION_NOTE_AUDIT_LABEL = { rejectionNote: "Ret Notu" };

/** Set only by the public application; never changed by staff */
const CONSENT_AUDIT_LABEL = { consentedAt: "Açık Rıza Onayı" };

const requestBodyLimit = bodyLimit({
  maxSize: MAX_MEMBER_REQUEST_SIZE,
  onError: (c) => c.json({ error: "Dosyalar 5 MB'dan küçük olmalıdır" }, 413),
});

/** The member's fields every list shows */
const listColumns = {
  id: memberTable.id,
  firstName: memberTable.firstName,
  lastName: memberTable.lastName,
  status: memberTable.status,
  memberLoginDate: memberTable.memberLoginDate,
  birthDate: memberTable.birthDate,
  mobilePhone: memberTable.mobilePhone,
  email: memberTable.email,
  photo: memberTable.photo,
  companyRole: memberTable.companyRole,
  poPositiveCardNo: memberTable.poPositiveCardNo,
  notes: memberTable.notes,
  createdAt: memberTable.createdAt,
};

/** The application's fields; the TC number is masked before it's sent */
const applicantColumns = {
  birthPlace: memberTable.birthPlace,
  education: memberTable.education,
  departmentOrProfession: memberTable.departmentOrProfession,
  otherAssociations: memberTable.otherAssociations,
  gender: memberTable.gender,
  referenceName: memberTable.referenceName,
  identityDocument: memberTable.identityDocument,
  consentedAt: memberTable.consentedAt,
  rejectionNote: memberTable.rejectionNote,
  updatedAt: memberTable.updatedAt,
};

const companySummaryColumns = {
  id: companyTable.id,
  title: companyTable.title,
  logo: companyTable.logo,
  sectorId: companyTable.sectorId,
  phone: companyTable.phone,
  address: companyTable.address,
  foundingDate: companyTable.foundingDate,
};

const companyDetailColumns = {
  ...companySummaryColumns,
  logoOriginal: companyTable.logoOriginal,
  website: companyTable.website,
  companyIntro: companyTable.companyIntro,
  activityDocument: companyTable.activityDocument,
  employeeCount: companyTable.employeeCount,
};

/** How many members each company has */
function companyMemberCounts() {
  return db
    .select({
      companyId: memberTable.companyId,
      memberCount: sql<number>`count(*)::int`.as("member_count"),
    })
    .from(memberTable)
    .groupBy(memberTable.companyId)
    .as("company_member_count");
}

/** The "Aidat" Tahsilat Türü (none when staff haven't made one) */
const isAidat = and(
  eq(parameterTable.kind, "collection_category"),
  eq(parameterTable.nameKey, AIDAT_NAME_KEY),
);

/** Each member's Aidat tahakkuk total */
function aidatAccrued() {
  return db
    .select({
      memberId: accrualTable.memberId,
      total: sql<string>`sum(${accrualTable.amount})`.as("accrued"),
    })
    .from(accrualTable)
    .innerJoin(parameterTable, eq(accrualTable.categoryId, parameterTable.id))
    .where(isAidat)
    .groupBy(accrualTable.memberId)
    .as("aidat_accrued");
}

/** Each member's Aidat tahsilat total */
function aidatCollected() {
  return db
    .select({
      memberId: collectionTable.memberId,
      total: sql<string>`sum(${collectionTable.amount})`.as("collected"),
    })
    .from(collectionTable)
    .innerJoin(
      parameterTable,
      eq(collectionTable.categoryId, parameterTable.id),
    )
    .where(isAidat)
    .groupBy(collectionTable.memberId)
    .as("aidat_collected");
}

/**
 * Aidat: tahakkuk − tahsilat of the Aidat Tahsilat Türü ("-250.00" when they
 * paid more); null when the member has neither
 */
function aidatBalance(
  accrued: ReturnType<typeof aidatAccrued>,
  collected: ReturnType<typeof aidatCollected>,
) {
  return sql<string | null>`case
    when ${accrued.memberId} is null and ${collected.memberId} is null then null
    else (coalesce(${accrued.total}, 0) - coalesce(${collected.total}, 0))::numeric(14,2)::text
  end`;
}

/** Every member with their company's summary; no TC number or documents */
async function listMembers() {
  const counts = companyMemberCounts();
  const accrued = aidatAccrued();
  const collected = aidatCollected();
  const [rows, organizations] = await Promise.all([
    db
      .select({
        ...listColumns,
        company: companySummaryColumns,
        sectorName: sectorTable.name,
        memberCount: counts.memberCount,
        aidatBalance: aidatBalance(accrued, collected),
      })
      .from(memberTable)
      .leftJoin(companyTable, eq(memberTable.companyId, companyTable.id))
      .leftJoin(sectorTable, eq(companyTable.sectorId, sectorTable.id))
      .leftJoin(counts, eq(counts.companyId, companyTable.id))
      .leftJoin(accrued, eq(accrued.memberId, memberTable.id))
      .leftJoin(collected, eq(collected.memberId, memberTable.id)),
    selectOrganizationsByMember(),
  ]);

  return rows.map(({ company, sectorName, memberCount, ...member }) => ({
    ...member,
    name: memberName(member),
    organizations: (organizations.get(member.id) ?? []).map(
      ({ organization, groupId, groupName, role }) => ({
        organization,
        groupId,
        groupName,
        role,
      }),
    ),
    company: company && {
      ...company,
      sectorName,
      memberCount: memberCount ?? 0,
    },
  }));
}

/** "3,1,2": the listed members' ids in the list's order */
const exportFormSchema = z.object({
  ids: z
    .string()
    .regex(/^(\d{1,10}(,\d{1,10})*)?$/, "Geçersiz üye listesi")
    .transform((text) => (text ? text.split(",").map(Number) : []))
    .refine((ids) => ids.length <= MAX_EXPORT_MEMBERS, "Çok fazla üye seçildi"),
});

const MAX_EXPORT_MEMBERS = 20_000;

/**
 * The given members with everything stored about them and their company,
 * the TC number in full, in the order of `ids` (unknown ids are skipped).
 * Of the files only the photo is read (for the PDF); the logo and
 * documents aren't exported.
 */
async function selectMembersForExport(ids: number[]) {
  if (ids.length === 0) return [];
  const accrued = aidatAccrued();
  const collected = aidatCollected();
  const rows = await db
    .select({
      id: memberTable.id,
      firstName: memberTable.firstName,
      lastName: memberTable.lastName,
      status: memberTable.status,
      companyRole: memberTable.companyRole,
      mobilePhone: memberTable.mobilePhone,
      email: memberTable.email,
      memberLoginDate: memberTable.memberLoginDate,
      birthDate: memberTable.birthDate,
      birthPlace: memberTable.birthPlace,
      nationalId: memberTable.nationalId,
      gender: memberTable.gender,
      education: memberTable.education,
      departmentOrProfession: memberTable.departmentOrProfession,
      referenceName: memberTable.referenceName,
      otherAssociations: memberTable.otherAssociations,
      poPositiveCardNo: memberTable.poPositiveCardNo,
      notes: memberTable.notes,
      rejectionNote: memberTable.rejectionNote,
      createdAt: memberTable.createdAt,
      consentedAt: memberTable.consentedAt,
      photo: memberTable.photo,
      aidatBalance: aidatBalance(accrued, collected),
      companyTitle: companyTable.title,
      sectorName: sectorTable.name,
      companyPhone: companyTable.phone,
      companyAddress: companyTable.address,
      companyWebsite: companyTable.website,
      companyFoundingDate: companyTable.foundingDate,
      companyEmployeeCount: companyTable.employeeCount,
      companyIntro: companyTable.companyIntro,
    })
    .from(memberTable)
    .leftJoin(companyTable, eq(memberTable.companyId, companyTable.id))
    .leftJoin(sectorTable, eq(companyTable.sectorId, sectorTable.id))
    .leftJoin(accrued, eq(accrued.memberId, memberTable.id))
    .leftJoin(collected, eq(collected.memberId, memberTable.id))
    .where(inArray(memberTable.id, ids));

  const organizations = await selectOrganizationsByMember(ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [{ ...row, organizations: organizations.get(id) ?? [] }] : [];
  });
}

type ExportRow = Awaited<ReturnType<typeof selectMembersForExport>>[number];

const EXPORT_GENDER_LABELS = { male: "Erkek", female: "Kadın" } as const;

/** A field's value, written as a typed cell in Excel and as text in the PDF */
type ExportValue =
  | string
  | number
  | { date: string }
  | { amount: string }
  | null;

/** The PDF's sections, in order; Excel ignores them */
const EXPORT_SECTIONS = ["Üyelik", "Kişi", "Firma", "Başvuru"] as const;

/**
 * Every exported field, in the Excel sheet's column order. The PDF shows
 * the same fields grouped by `section`.
 */
const EXPORT_FIELDS: {
  title: string;
  /** Excel column width */
  width: number;
  section: (typeof EXPORT_SECTIONS)[number];
  value: (row: ExportRow) => ExportValue;
}[] = [
  { title: "Adı", width: 16, section: "Kişi", value: (row) => row.firstName },
  { title: "Soyadı", width: 16, section: "Kişi", value: (row) => row.lastName },
  {
    title: "Durum",
    width: 11,
    section: "Üyelik",
    value: (row) => MEMBER_STATUS_LABELS[row.status],
  },
  {
    title: "Firma",
    width: 32,
    section: "Firma",
    value: (row) => row.companyTitle,
  },
  {
    title: "Firmadaki Görevi",
    width: 16,
    section: "Firma",
    value: (row) => row.companyRole,
  },
  {
    title: "Sektör",
    width: 20,
    section: "Firma",
    value: (row) => row.sectorName,
  },
  {
    title: "Cep Telefonu",
    width: 16,
    section: "Kişi",
    value: (row) => row.mobilePhone,
  },
  { title: "E-posta", width: 28, section: "Kişi", value: (row) => row.email },
  {
    title: "Üye Giriş Tarihi",
    width: 14,
    section: "Üyelik",
    value: (row) => row.memberLoginDate && { date: row.memberLoginDate },
  },
  {
    title: "Aidat",
    width: 14,
    section: "Üyelik",
    value: (row) => row.aidatBalance && { amount: row.aidatBalance },
  },
  {
    title: "Organizasyonlar",
    width: 40,
    section: "Üyelik",
    value: (row) =>
      row.organizations.map(memberOrganizationLabel).join(", ") || null,
  },
  {
    title: "Doğum Tarihi",
    width: 13,
    section: "Kişi",
    value: (row) => row.birthDate && { date: row.birthDate },
  },
  {
    title: "Doğum Yeri",
    width: 14,
    section: "Kişi",
    value: (row) => row.birthPlace,
  },
  // text, so Excel keeps all 11 digits as typed
  {
    title: "TC Kimlik No",
    width: 14,
    section: "Kişi",
    value: (row) => row.nationalId,
  },
  {
    title: "Cinsiyet",
    width: 10,
    section: "Kişi",
    value: (row) => row.gender && EXPORT_GENDER_LABELS[row.gender],
  },
  {
    title: "Eğitim Durumu",
    width: 16,
    section: "Kişi",
    value: (row) => row.education,
  },
  {
    title: "Mezun olunan bölüm / Meslek",
    width: 24,
    section: "Kişi",
    value: (row) => row.departmentOrProfession,
  },
  {
    title: "Referans",
    width: 18,
    section: "Başvuru",
    value: (row) => row.referenceName,
  },
  {
    title: "Dernek, meslek grupları",
    width: 28,
    section: "Başvuru",
    value: (row) => row.otherAssociations,
  },
  {
    title: "PO Positive Card No",
    width: 20,
    section: "Kişi",
    value: (row) => row.poPositiveCardNo,
  },
  { title: "Notlar", width: 40, section: "Kişi", value: (row) => row.notes },
  {
    title: "Ret Notu",
    width: 32,
    section: "Başvuru",
    value: (row) => row.rejectionNote,
  },
  {
    title: "Başvuru Tarihi",
    width: 14,
    section: "Başvuru",
    value: (row) => ({ date: todayInIstanbul(row.createdAt) }),
  },
  {
    title: "Açık Rıza Onayı",
    width: 14,
    section: "Başvuru",
    value: (row) =>
      row.consentedAt && { date: todayInIstanbul(row.consentedAt) },
  },
  {
    title: "Firma Telefonu",
    width: 16,
    section: "Firma",
    value: (row) => row.companyPhone,
  },
  {
    title: "Firma Adresi",
    width: 40,
    section: "Firma",
    value: (row) => row.companyAddress,
  },
  {
    title: "Web Sitesi",
    width: 24,
    section: "Firma",
    value: (row) => row.companyWebsite,
  },
  {
    title: "Kuruluş Tarihi",
    width: 14,
    section: "Firma",
    value: (row) =>
      row.companyFoundingDate && { date: row.companyFoundingDate },
  },
  {
    title: "Çalışan Sayısı",
    width: 14,
    section: "Firma",
    value: (row) => row.companyEmployeeCount,
  },
  {
    title: "Firma Tanıtımı",
    width: 40,
    section: "Firma",
    value: (row) => row.companyIntro,
  },
];

function excelCell(value: ExportValue): CellObject | string | null {
  if (value === null || value === "") return null;
  if (typeof value === "string") return value;
  if (typeof value === "number") return { value, type: Number };
  return "date" in value ? dateCell(value.date) : amountCell(value.amount);
}

function pdfText(value: ExportValue): string {
  if (value === null || value === "") return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return "date" in value
    ? isoToDisplay(value.date)
    : formatAmount(value.amount);
}

/** The Üyeler list as an .xlsx, one row per member with their company */
function membersWorkbook(rows: ExportRow[]) {
  return writeXlsxFile(
    [
      EXPORT_FIELDS.map((field) => header(field.title)),
      ...rows.map((row) =>
        EXPORT_FIELDS.map((field) => excelCell(field.value(row))),
      ),
    ],
    {
      sheet: "Üyeler",
      stickyRowsCount: 1,
      columns: EXPORT_FIELDS.map(({ width }) => ({ width })),
    },
  ).toBuffer();
}

/**
 * One member's PDF: every export field by section, with their photo. The
 * Firma section is left out for a member with no company.
 */
async function memberPdfFile(row: ExportRow) {
  const photo = row.photo ? await readStoredFile(row.photo) : null;
  return memberPdf({
    name: memberName(row),
    subtitle:
      [row.companyTitle, row.companyRole].filter(Boolean).join(" · ") || null,
    photo,
    sections: EXPORT_SECTIONS.filter(
      (section) => section !== "Firma" || row.companyTitle !== null,
    ).map((section) => ({
      title: section,
      fields: EXPORT_FIELDS.filter((field) => field.section === section).map(
        (field) => ({ label: field.title, value: pdfText(field.value(row)) }),
      ),
    })),
  });
}

/**
 * A zip of one PDF per member, each named after them; two members with the
 * same name get "… (2).pdf"
 */
async function membersPdfZip(rows: ExportRow[]) {
  const files: Record<string, Uint8Array> = {};
  for (const row of rows) {
    const base = memberFileName(memberName(row), "pdf").slice(0, -4);
    let name = `${base}.pdf`;
    for (let n = 2; name in files; n++) name = `${base} (${n}).pdf`;
    files[name] = await memberPdfFile(row);
  }
  // PDFs and their photos are compressed already
  return zipSync(files, { level: 1 });
}

/**
 * The tahsilatlar, taahhütler and tahakkuk rows of a member. One query at
 * a time: inside a transaction they share one connection.
 */
async function recordCounts(executor: Executor, id: number) {
  const collections = await executor.$count(
    collectionTable,
    eq(collectionTable.memberId, id),
  );
  const pledges = await executor.$count(
    projectPledgeTable,
    eq(projectPledgeTable.memberId, id),
  );
  const accruals = await executor.$count(
    accrualTable,
    eq(accrualTable.memberId, id),
  );
  return { collections, pledges, accruals };
}

/** The member's taahhütler, oldest proje first; totals are left to the page */
function selectMemberPledges(id: number) {
  return db
    .select({
      id: projectPledgeTable.id,
      projectId: projectTable.id,
      projectName: projectTable.name,
      projectNumber: projectTable.number,
      quantity: projectPledgeTable.quantity,
      amount: projectPledgeTable.amount,
    })
    .from(projectPledgeTable)
    .innerJoin(projectTable, eq(projectPledgeTable.projectId, projectTable.id))
    .where(eq(projectPledgeTable.memberId, id))
    .orderBy(asc(projectTable.id), asc(projectPledgeTable.position));
}

/** The member's rows of the Tahakkuk list, in the list's order */
function selectMemberAccruals(id: number) {
  return db
    .select({
      id: accrualTable.id,
      categoryName: parameterTable.name,
      amount: accrualTable.amount,
    })
    .from(accrualTable)
    .innerJoin(parameterTable, eq(accrualTable.categoryId, parameterTable.id))
    .where(eq(accrualTable.memberId, id))
    .orderBy(asc(accrualTable.position), asc(accrualTable.id));
}

/** null counts when a record added during the delete stopped it */
function hasRecordsError(counts: MemberRecordCounts) {
  return `Bu üyeye ait ${memberRecordsText(counts)} var. Silmek yerine pasif yapabilirsiniz.`;
}

/** The member with the application, company, groups and money records */
async function loadMemberDetail(id: number) {
  const counts = companyMemberCounts();
  const [row] = await db
    .select({
      ...listColumns,
      ...applicantColumns,
      nationalId: memberTable.nationalId,
      company: companyDetailColumns,
      sectorName: sectorTable.name,
      memberCount: counts.memberCount,
    })
    .from(memberTable)
    .leftJoin(companyTable, eq(memberTable.companyId, companyTable.id))
    .leftJoin(sectorTable, eq(companyTable.sectorId, sectorTable.id))
    .leftJoin(counts, eq(counts.companyId, companyTable.id))
    .where(eq(memberTable.id, id));
  if (!row) return null;

  const { company, sectorName, memberCount, nationalId, ...member } = row;
  const [otherMembers, organizations, records, pledges, accruals] =
    await Promise.all([
      company
        ? db
            .select({
              id: memberTable.id,
              firstName: memberTable.firstName,
              lastName: memberTable.lastName,
              status: memberTable.status,
            })
            .from(memberTable)
            .where(
              and(
                eq(memberTable.companyId, company.id),
                ne(memberTable.id, id),
              ),
            )
        : [],
      selectMemberOrganizations(id),
      // a member with any of these can't be deleted; the page says so
      recordCounts(db, id),
      selectMemberPledges(id),
      selectMemberAccruals(id),
    ]);

  return {
    ...member,
    name: memberName(member),
    nationalIdMasked: nationalId ? maskNationalId(nationalId) : null,
    company: company && {
      ...company,
      sectorName,
      memberCount: memberCount ?? 0,
      otherMembers: otherMembers
        .map((other) => ({
          id: other.id,
          name: memberName(other),
          status: other.status,
        }))
        .sort((a, b) => compareTr(a.name, b.name)),
    },
    organizations,
    recordCounts: records,
    pledges,
    accruals,
  };
}

type MemberRow = typeof memberTable.$inferSelect;
type CompanyRow = typeof companyTable.$inferSelect;

async function loadCompany(executor: Executor, id: number | null) {
  if (id === null) return null;
  const [company] = await executor
    .select()
    .from(companyTable)
    .where(eq(companyTable.id, id));
  return company ?? null;
}

/** The whole member for create and delete entries, personal data as "•••" */
async function describeMember(
  tx: Transaction,
  member: MemberRow,
  company: CompanyRow | null,
): Promise<AuditField[]> {
  return [
    ...describeFields(memberAuditSpec, member),
    { label: "Fotoğraf", value: photoAuditValue(member.photo) },
    ...describeRedacted(
      {
        ...applicantAuditLabels,
        ...REJECTION_NOTE_AUDIT_LABEL,
        ...CONSENT_AUDIT_LABEL,
      },
      member,
    ),
    ...(company
      ? await describeCompany(tx, company, "Firma: ")
      : [{ label: "Firma", value: "—" }]),
    {
      label: "Organizasyonlar",
      value: await memberOrganizationsText(tx, member.id),
    },
  ];
}

/**
 * Puts an uploaded (or removed) logo and Faaliyet Belgesi on the company.
 * Returns the "Firma: …" changes and the files they replaced, which are
 * deleted only after the commit.
 */
async function applyCompanyFiles(
  tx: Transaction,
  companyId: number,
  files: { logo?: StoredLogo | null; activityDocument?: string },
) {
  if (files.logo === undefined && files.activityDocument === undefined) {
    return { changes: [], replaced: [] };
  }
  const [before] = await tx
    .select({
      logo: companyTable.logo,
      logoOriginal: companyTable.logoOriginal,
      activityDocument: companyTable.activityDocument,
    })
    .from(companyTable)
    .where(eq(companyTable.id, companyId))
    .for("update");

  const logoValues =
    files.logo === undefined
      ? {}
      : {
          logo: files.logo?.logo ?? null,
          logoOriginal: files.logo?.logoOriginal ?? null,
        };
  const documentValues =
    files.activityDocument === undefined
      ? {}
      : { activityDocument: files.activityDocument };
  await tx
    .update(companyTable)
    .set({ ...logoValues, ...documentValues })
    .where(eq(companyTable.id, companyId));

  const changes: AuditChange[] = [
    ...(files.logo === undefined
      ? []
      : change(
          "Firma: Logo",
          logoChangeSide("Eski", before),
          logoChangeSide("Yeni", files.logo),
        )),
    ...diffRedacted(
      { activityDocument: `Firma: ${companyRedactedLabels.activityDocument}` },
      before,
      documentValues,
    ),
  ];
  const replaced = [
    ...(files.logo === undefined ? [] : [before.logo, before.logoOriginal]),
    ...(files.activityDocument === undefined ? [] : [before.activityDocument]),
  ];
  return { changes, replaced };
}

/**
 * A company made by a member's update, as "Firma: …" changes from "—" to
 * each set field (personal ones as "•••"), so the one entry holds it whole
 */
async function createdCompanyChanges(
  tx: Transaction,
  companyId: number | null,
): Promise<AuditChange[]> {
  const company = await loadCompany(tx, companyId);
  if (!company) return [];
  const fields = await describeCompany(tx, company, "Firma: ");
  return fields.flatMap((field) => change(field.label, null, field.value));
}

/** A recorded company deletion when the member was the company's last one */
function removeIfOrphaned(
  tx: Transaction,
  companyId: number | null,
  actor: AuditActor,
) {
  if (companyId === null) return { files: [] };
  return deleteCompanyIfOrphaned(tx, companyId, { actor });
}

/** The response for a refused save, or null when `error` isn't one */
function refusedSaveResponse(error: unknown) {
  if (error instanceof CompanyNotFoundError) {
    return { body: { error: error.message }, status: 400 as const };
  }
  if (error instanceof NoCompanyError) {
    return { body: { error: NO_COMPANY_ERROR }, status: 400 as const };
  }
  if (error instanceof InvalidOrganizationsError) {
    return { body: { error: error.message }, status: 400 as const };
  }
  if (error instanceof StaleOrganizationsError) {
    return { body: { error: error.message }, status: 409 as const };
  }
  // a sector, group or görev deleted while the form was open
  if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) {
    return {
      body: {
        error: violatedConstraint(error).includes("sector")
          ? MISSING_SECTOR_ERROR
          : MISSING_LINK_ERROR,
      },
      status: 400 as const,
    };
  }
  return null;
}

function violatedConstraint(error: unknown) {
  const cause = (error as { cause?: { constraint?: unknown } }).cause;
  return typeof cause?.constraint === "string" ? cause.constraint : "";
}

/** Fields an update leaves alone are undefined; drizzle wants them gone */
function definedValues<T extends Record<string, unknown>>(values: T) {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/** What each decision needs, where it leads and which notice it sends */
const DECISIONS = {
  accept: {
    from: "candidate",
    to: "active",
    action: "application_accept",
    notice: "accepted",
  },
  add_passive: {
    from: "candidate",
    to: "passive",
    action: "application_add_passive",
    notice: null,
  },
  reject: {
    from: "candidate",
    to: "rejected",
    action: "application_reject",
    notice: "rejected",
  },
  reopen: {
    from: "rejected",
    to: "candidate",
    action: "application_reopen",
    notice: null,
  },
} as const satisfies Record<
  MemberDecision["decision"],
  {
    from: MemberStatus;
    to: MemberStatus;
    action: string;
    notice: "accepted" | "rejected" | null;
  }
>;

const STALE_DECISION_ERROR =
  "Bu başvurunun durumu değişmiş. Sayfayı yenileyin.";

type DecisionResult =
  | { kind: "missing" }
  | { kind: "stale" }
  | { kind: "done"; member: MemberRow; companyTitle: string | null };

/**
 * The status change and its audit entry, in one transaction. The update only
 * matches while the member still has the status the decision starts from, so
 * of two simultaneous decisions exactly one gets through. Kabul Et and Pasif
 * olarak ekle also set the sector, which is the company's.
 */
async function applyDecision(
  id: number,
  decision: MemberDecision,
  actor: AuditActor,
): Promise<DecisionResult> {
  const rule = DECISIONS[decision.decision];
  const loginDate =
    "memberLoginDate" in decision
      ? { memberLoginDate: decision.memberLoginDate }
      : {};
  // a rejection note belongs to the rejection only: Tekrar Aday yap clears it
  const rejectionNote =
    decision.decision === "reject"
      ? { rejectionNote: decision.note ?? null }
      : decision.decision === "reopen"
        ? { rejectionNote: null }
        : {};

  return await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(memberTable)
      .where(eq(memberTable.id, id));
    if (!existing) return { kind: "missing" } as const;

    const [member] = await tx
      .update(memberTable)
      .set({ status: rule.to, ...loginDate, ...rejectionNote })
      .where(and(eq(memberTable.id, id), eq(memberTable.status, rule.from)))
      .returning();
    if (!member) return { kind: "stale" } as const;

    let company = await loadCompany(tx, member.companyId);
    let sectorChanges: AuditChange[] = [];
    if ("sectorId" in decision) {
      if (!company && decision.sectorId !== null) throw new NoCompanyError();
      if (company) {
        const before = await sectorName(tx, company.sectorId);
        [company] = await tx
          .update(companyTable)
          .set({ sectorId: decision.sectorId })
          .where(eq(companyTable.id, company.id))
          .returning();
        sectorChanges = change(
          "Firma: Sektör",
          before,
          await sectorName(tx, decision.sectorId),
        );
      }
    }

    await recordAudit(tx, {
      actor,
      action: rule.action,
      entityType: "member",
      entityId: id,
      entityLabel: memberName(member),
      changes: [
        ...diffFields(memberAuditSpec, existing, {
          status: rule.to,
          ...loginDate,
        }),
        ...sectorChanges,
        // written about the applicant, so kept out of the log like their own data
        ...diffRedacted(REJECTION_NOTE_AUDIT_LABEL, existing, rejectionNote),
      ],
    });
    return {
      kind: "done",
      member,
      companyTitle: company?.title ?? null,
    } as const;
  });
}

export const membersRoute = new Hono<AppEnv>()
  .get("/", async (c) => c.json(await listMembers()))
  // The list filters in the browser, so the page posts the ids it lists, in
  // its order. A plain form post: the browser saves the attachment itself
  .post(
    "/export",
    zValidator("form", exportFormSchema, respondWithFirstIssue),
    async (c) => {
      const { ids } = c.req.valid("form");
      const rows = await selectMembersForExport(ids);
      return xlsxResponse(c, await membersWorkbook(rows), "uyeler");
    },
  )
  .post(
    "/export-pdf",
    zValidator("form", exportFormSchema, respondWithFirstIssue),
    async (c) => {
      const { ids } = c.req.valid("form");
      const rows = await selectMembersForExport(ids);
      return downloadResponse(
        c,
        await membersPdfZip(rows),
        datedFileName("uyeler", "zip"),
      );
    },
  )
  .get(
    "/by-representative/:id",
    zValidator("param", idParamSchema, respondWithFirstIssue),
    async (c) => {
      const { id } = c.req.valid("param");
      const [row] = await db
        .select({ id: representativeMemberMapTable.memberId })
        .from(representativeMemberMapTable)
        .where(eq(representativeMemberMapTable.representativeId, id));
      if (!row) return c.json({ error: MEMBER_NOT_FOUND_ERROR }, 404);
      return c.json({ id: row.id }, 200);
    },
  )
  .get(
    "/:id",
    zValidator("param", idParamSchema, respondWithFirstIssue),
    async (c) => {
      const { id } = c.req.valid("param");
      const member = await loadMemberDetail(id);
      if (!member) return c.json({ error: MEMBER_NOT_FOUND_ERROR }, 404);
      return c.json(member, 200);
    },
  )
  .get(
    "/:id/export",
    zValidator("param", idParamSchema, respondWithFirstIssue),
    async (c) => {
      const { id } = c.req.valid("param");
      const [row] = await selectMembersForExport([id]);
      if (!row) return c.json({ error: MEMBER_NOT_FOUND_ERROR }, 404);
      return downloadResponse(
        c,
        await membersWorkbook([row]),
        memberFileName(memberName(row), "xlsx"),
      );
    },
  )
  .get(
    "/:id/export-pdf",
    zValidator("param", idParamSchema, respondWithFirstIssue),
    async (c) => {
      const { id } = c.req.valid("param");
      const [row] = await selectMembersForExport([id]);
      if (!row) return c.json({ error: MEMBER_NOT_FOUND_ERROR }, 404);
      return downloadResponse(
        c,
        await memberPdfFile(row),
        memberFileName(memberName(row), "pdf"),
      );
    },
  )
  .get(
    "/:id/national-id",
    zValidator("param", idParamSchema, respondWithFirstIssue),
    async (c) => {
      const { id } = c.req.valid("param");

      const [member] = await db
        .select({ nationalId: memberTable.nationalId })
        .from(memberTable)
        .where(eq(memberTable.id, id));

      if (!member) return c.json({ error: MEMBER_NOT_FOUND_ERROR }, 404);

      return c.json({ nationalId: member.nationalId }, 200, {
        "Cache-Control": "no-store",
      });
    },
  )
  .post(
    "/",
    requireMultipart,
    requestBodyLimit,
    zValidator("form", createMemberSchema, respondWithFirstIssue),
    async (c) => {
      const {
        company = { mode: "none" },
        organizations = [],
        photo,
        logo,
        logoOriginal,
        identityDocument,
        activityDocument,
        ...fields
      } = c.req.valid("form");

      if (logoOriginal && !logo) {
        return c.json({ error: LOGO_ORIGINAL_ALONE_ERROR }, 400);
      }
      if ((logo || activityDocument) && company.mode === "none") {
        return c.json({ error: NO_COMPANY_ERROR }, 400);
      }

      const files = await storeFormFiles({
        photo,
        logo,
        logoOriginal,
        identityDocument,
        activityDocument,
      });
      if ("error" in files) return c.json({ error: files.error }, 415);
      const { stored } = files;
      const actor = actorOf(c);

      try {
        const { id, replaced } = await db.transaction(async (tx) => {
          const applied = await applyMemberCompany(tx, company, null);
          const companyFiles =
            applied.companyId === null
              ? { changes: [], replaced: [] }
              : await applyCompanyFiles(tx, applied.companyId, {
                  logo: stored.logo,
                  activityDocument: stored.activityDocument,
                });

          const [member] = await tx
            .insert(memberTable)
            .values({
              ...fields,
              companyId: applied.companyId,
              photo: stored.photo ?? null,
              identityDocument: stored.identityDocument ?? null,
            })
            .returning();

          await syncMemberOrganizations(tx, {
            memberId: member.id,
            rows: organizations,
            active: member.status === "active",
            actor,
          });

          await recordAudit(tx, {
            actor,
            action: "create",
            entityType: "member",
            entityId: member.id,
            entityLabel: memberName(member),
            details: await describeMember(
              tx,
              member,
              await loadCompany(tx, applied.companyId),
            ),
            // an existing company edited from the form; a new one is in details
            changes: applied.createdCompany
              ? []
              : [...applied.changes, ...companyFiles.changes],
          });
          return { id: member.id, replaced: companyFiles.replaced };
        });

        await deleteFiles(replaced);
        return c.json({ id, message: "Üye başarıyla kaydedildi" }, 201);
      } catch (error) {
        await deleteFiles(storedFileNames(stored));
        const refused = refusedSaveResponse(error);
        if (refused) return c.json(refused.body, refused.status);
        throw error;
      }
    },
  )
  .patch(
    "/:id",
    requireMultipart,
    requestBodyLimit,
    zValidator("param", idParamSchema, respondWithFirstIssue),
    zValidator("form", updateMemberSchema, respondWithFirstIssue),
    async (c) => {
      const { id } = c.req.valid("param");
      const {
        company,
        organizations,
        photo,
        removePhoto,
        logo,
        logoOriginal,
        removeLogo,
        identityDocument,
        activityDocument,
        ...fields
      } = c.req.valid("form");

      if (logoOriginal && !logo) {
        return c.json({ error: LOGO_ORIGINAL_ALONE_ERROR }, 400);
      }

      const files = await storeFormFiles({
        photo,
        logo,
        logoOriginal,
        identityDocument,
        activityDocument,
      });
      if ("error" in files) return c.json({ error: files.error }, 415);
      const { stored } = files;
      const actor = actorOf(c);

      try {
        const result = await db.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(memberTable)
            .where(eq(memberTable.id, id))
            .for("update");
          if (!existing) return { kind: "missing" } as const;

          if (fields.status !== undefined && !isEstablished(existing.status)) {
            return { kind: "status_locked" } as const;
          }

          const oldCompany = await loadCompany(tx, existing.companyId);
          const applied = company
            ? await applyMemberCompany(tx, company, existing.companyId)
            : {
                companyId: existing.companyId,
                changes: [],
                createdCompany: false,
              };
          const { companyId } = applied;
          const movedCompany = companyId !== existing.companyId;

          // undefined keeps the current logo, null removes it
          const newLogo: StoredLogo | null | undefined =
            stored.logo ?? (removeLogo ? null : undefined);
          if (
            companyId === null &&
            (newLogo !== undefined || stored.activityDocument)
          ) {
            throw new NoCompanyError();
          }
          const companyFiles =
            companyId === null
              ? { changes: [], replaced: [] }
              : await applyCompanyFiles(tx, companyId, {
                  logo: newLogo,
                  activityDocument: stored.activityDocument,
                });

          const newPhoto = photoUpdate(stored, removePhoto);
          const values = definedValues({
            ...fields,
            ...(movedCompany && { companyId }),
            ...(newPhoto !== undefined && { photo: newPhoto }),
            identityDocument: stored.identityDocument,
          });
          if (Object.keys(values).length > 0) {
            await tx
              .update(memberTable)
              .set(values)
              .where(eq(memberTable.id, id));
          }

          let organizationChanges: AuditChange[] = [];
          if (organizations) {
            const before = await memberOrganizationsText(tx, id);
            await syncMemberOrganizations(tx, {
              memberId: id,
              rows: organizations,
              active: (fields.status ?? existing.status) === "active",
              actor,
            });
            organizationChanges = change(
              "Organizasyonlar",
              before,
              await memberOrganizationsText(tx, id),
            );
          }

          // the member's audit entry first, then the company's deletion
          const companyChanges = movedCompany
            ? change(
                "Firma",
                oldCompany?.title,
                (await loadCompany(tx, companyId))?.title,
              )
            : [];
          const changes = [
            ...diffFields(memberAuditSpec, existing, fields),
            ...diffRedacted(applicantAuditLabels, existing, {
              ...fields,
              identityDocument: stored.identityDocument,
            }),
            ...(newPhoto === undefined
              ? []
              : change(
                  "Fotoğraf",
                  ...photoChangeSides(existing.photo, newPhoto),
                )),
            ...companyChanges,
            // a company made by this save is recorded whole, files included
            ...(applied.createdCompany
              ? await createdCompanyChanges(tx, companyId)
              : [...applied.changes, ...companyFiles.changes]),
            ...organizationChanges,
          ];
          if (changes.length > 0) {
            await recordAudit(tx, {
              actor,
              action: "update",
              entityType: "member",
              entityId: id,
              entityLabel: memberName({
                firstName: fields.firstName ?? existing.firstName,
                lastName: fields.lastName ?? existing.lastName,
              }),
              changes,
            });
          }

          const orphan = movedCompany
            ? await removeIfOrphaned(tx, existing.companyId, actor)
            : { files: [] };

          return {
            kind: "done" as const,
            replaced: [
              ...(newPhoto === undefined ? [] : [existing.photo]),
              ...(stored.identityDocument ? [existing.identityDocument] : []),
              ...companyFiles.replaced,
              ...orphan.files,
            ],
          };
        });

        if (result.kind !== "done") {
          await deleteFiles(storedFileNames(stored));
          if (result.kind === "missing") {
            return c.json({ error: MEMBER_NOT_FOUND_ERROR }, 404);
          }
          return c.json({ error: STATUS_LOCKED_ERROR }, 409);
        }

        // only now: a failed save keeps the old files
        await deleteFiles(result.replaced);
        return c.json({ id, message: "Üye güncellendi" }, 200);
      } catch (error) {
        await deleteFiles(storedFileNames(stored));
        const refused = refusedSaveResponse(error);
        if (refused) return c.json(refused.body, refused.status);
        throw error;
      }
    },
  )
  .delete(
    "/:id",
    zValidator("param", idParamSchema, respondWithFirstIssue),
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = actorOf(c);

      const result = await db
        .transaction(async (tx) => {
          // tahsilatlar, taahhütler and tahakkuk rows keep their member:
          // refuse while it has any
          const counts = await recordCounts(tx, id);
          if (hasMemberRecords(counts)) return { refused: counts };

          const [member] = await tx
            .select()
            .from(memberTable)
            .where(eq(memberTable.id, id))
            .for("update");
          if (!member) return null;

          // its Organizasyon rows cascade away with it, so name them now
          const details = await describeMember(
            tx,
            member,
            await loadCompany(tx, member.companyId),
          );

          await tx.delete(memberTable).where(eq(memberTable.id, id));
          await recordAudit(tx, {
            actor,
            action: "delete",
            entityType: "member",
            entityId: id,
            entityLabel: memberName(member),
            details,
          });
          const orphan = await removeIfOrphaned(tx, member.companyId, actor);

          return {
            files: [member.photo, member.identityDocument, ...orphan.files],
          };
        })
        .catch((error) => {
          // a tahsilat or taahhüt added between the count and the delete
          if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) {
            return { refused: null };
          }
          throw error;
        });

      if (!result) return c.json({ error: MEMBER_NOT_FOUND_ERROR }, 404);
      if ("refused" in result) {
        return c.json({ error: hasRecordsError(result.refused ?? null) }, 409);
      }
      // after the commit, so a failed delete keeps the member's files
      await deleteFiles(result.files);

      return c.json({ message: "Üye silindi" }, 200);
    },
  )
  .post(
    "/:id/decision",
    zValidator("param", idParamSchema, respondWithFirstIssue),
    zValidator("json", memberDecisionSchema, respondWithFirstIssue),
    async (c) => {
      const { id } = c.req.valid("param");
      const decision = c.req.valid("json");
      const rule = DECISIONS[decision.decision];

      let result: DecisionResult;
      try {
        result = await applyDecision(id, decision, actorOf(c));
      } catch (error) {
        if (error instanceof NoCompanyError) {
          return c.json({ error: NO_COMPANY_ERROR }, 400);
        }
        if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) {
          return c.json({ error: MISSING_SECTOR_ERROR }, 400);
        }
        throw error;
      }
      if (result.kind === "missing") {
        return c.json({ error: MEMBER_NOT_FOUND_ERROR }, 404);
      }
      if (result.kind === "stale") {
        return c.json({ error: STALE_DECISION_ERROR }, 409);
      }

      // the decision is committed; from here on nothing may undo it
      if (!rule.notice) return c.json({ status: rule.to, notices: null }, 200);

      const { member, companyTitle } = result;
      const notices = await sendApplicationNotices(rule.notice, {
        name: memberName(member),
        companyTitle: companyTitle ?? "",
        email: member.email,
        mobilePhone: member.mobilePhone,
      });
      try {
        await recordAudit(db, {
          actor: actorOf(c),
          action: "application_notice",
          entityType: "member",
          entityId: id,
          entityLabel: memberName(member),
          details: [
            { label: "E-posta", value: NOTICE_OUTCOME_LABELS[notices.email] },
            { label: "SMS", value: NOTICE_OUTCOME_LABELS[notices.sms] },
            ...(netgsmClient().dryRun
              ? [{ label: "Mod", value: "Deneme (SMS gönderilmedi)" }]
              : []),
          ],
        });
      } catch (error) {
        console.error("Application notice audit entry failed", error);
      }

      return c.json({ status: rule.to, notices }, 200);
    },
  );

/** undefined keeps the current photo, null removes it */
function photoUpdate(stored: StoredFormFiles, removePhoto?: boolean) {
  if (stored.photo) return stored.photo;
  return removePhoto ? null : undefined;
}
