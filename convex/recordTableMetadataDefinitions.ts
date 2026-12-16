/**
 * Shared record-table metadata definitions.
 *
 * This is the source of truth for both the Convex metadata seeder and the
 * static demo runtime. Keep it free of Convex/server imports so the browser
 * demo can bundle it safely.
 */

import { ROUTINE_MOTION_TAGS } from "../shared/proceduralMotions";
import { DOMAIN_RECORD_TABLE_OBJECTS } from "./recordTableDomainObjects";
import { BUSINESS_REGISTER_RECORD_TABLE_OBJECTS } from "./recordTableBusinessRegisterObjects";
import { BILL_RECORD_TABLE_OBJECTS } from "./recordTableBillObjects";
import { BOOKS_RECORD_TABLE_OBJECTS } from "./recordTableBooksObjects";

// Field types the registry understands — keep in sync with
// src/platform/record-engine/types/FieldType.ts
export const FIELD_TYPES = {
  TEXT: "TEXT",
  NUMBER: "NUMBER",
  CURRENCY: "CURRENCY",
  BOOLEAN: "BOOLEAN",
  DATE: "DATE",
  DATE_TIME: "DATE_TIME",
  SELECT: "SELECT",
  MULTI_SELECT: "MULTI_SELECT",
  EMAIL: "EMAIL",
  PHONE: "PHONE",
  LINK: "LINK",
  RELATION: "RELATION",
  RATING: "RATING",
  UUID: "UUID",
  ARRAY: "ARRAY",
} as const;

export type SeedField = {
  name: string;
  label: string;
  fieldType: string;
  icon?: string;
  description?: string;
  config?: Record<string, unknown>;
  isSystem?: boolean;
  isHidden?: boolean;
  isReadOnly?: boolean;
};

export type SeedViewColumn = {
  fieldName: string;
  size?: number;
  position?: number;
};

/** A seeded view filter, expressed by field NAME (resolved to fieldMetadataId at
 * seed time). Mirrors the runtime ViewFilter shape in
 * src/platform/record-engine/types/View.ts. */
export type SeedViewFilter = { fieldName: string; operator: string; value: unknown };

export type SeedViewType = "table" | "kanban" | "board" | "calendar";

/** A seeded default sort, by field NAME (resolved to fieldMetadataId at seed time). */
export type SeedViewSort = { fieldName: string; direction: "asc" | "desc" };

export type SeedView = {
  name: string;
  columns?: SeedViewColumn[];
  filters?: SeedViewFilter[];
  /** Applied when the view is first created; later changes belong to people. */
  sorts?: SeedViewSort[];
  type?: SeedViewType;
  /** Grouping field NAME, resolved to views.kanbanFieldMetadataId at seed time. */
  kanbanFieldName?: string;
  openRecordIn?: "drawer" | "page";
};

export type SeedObject = {
  nameSingular: string;
  namePlural: string;      // must match the Convex table name
  labelSingular: string;
  labelPlural: string;
  icon?: string;
  iconColor?: string;
  routePath?: string;
  labelIdentifierFieldName: string;
  fields: SeedField[];
  defaultView: SeedView & {
    columns: SeedViewColumn[];
  };
  /** Additional seeded shared views beyond the default (e.g. an unfiltered
   * "All" view). Seeded idempotently by name; columns default to the default
   * view's columns. */
  extraViews?: SeedView[];
};

/* --------------------------- Object definitions --------------------------- */

export const RECORD_TABLE_OBJECTS: SeedObject[] = [
  {
    nameSingular: "member",
    namePlural: "members",
    labelSingular: "Member",
    labelPlural: "Members",
    icon: "Users",
    iconColor: "blue",
    routePath: "/app/members",
    // People are stored as first + last name; the first-name column opens the
    // record and record titles read the whole name (see recordTitleText).
    labelIdentifierFieldName: "firstName",
    fields: [
      { name: "firstName", label: "First name", fieldType: FIELD_TYPES.TEXT, icon: "User", isSystem: true },
      { name: "lastName", label: "Last name", fieldType: FIELD_TYPES.TEXT, icon: "User", isSystem: true },
      { name: "email", label: "Email", fieldType: FIELD_TYPES.EMAIL, icon: "Mail" },
      { name: "phone", label: "Phone", fieldType: FIELD_TYPES.PHONE, icon: "Phone" },
      { name: "address", label: "Address", fieldType: FIELD_TYPES.TEXT, icon: "MapPin" },
      // ARRAY has no inline editor yet — keep it read-only rather than rendering a broken TEXT input.
      { name: "aliases", label: "Aliases", fieldType: FIELD_TYPES.ARRAY, icon: "Tag", isReadOnly: true },
      {
        name: "membershipClass",
        label: "Class",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "Regular", label: "Regular", color: "blue" },
            { value: "Honorary", label: "Honorary", color: "purple" },
            { value: "Student", label: "Student", color: "teal" },
            { value: "Associate", label: "Associate", color: "gray" },
          ],
        },
      },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Active", label: "Active", color: "green" },
            { value: "Inactive", label: "Inactive", color: "gray" },
            { value: "Suspended", label: "Suspended", color: "red" },
          ],
        },
      },
      { name: "votingRights", label: "Voting", fieldType: FIELD_TYPES.BOOLEAN, icon: "Vote" },
      { name: "joinedAt", label: "Joined", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "leftAt", label: "Left", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "notes", label: "Notes", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
    ],
    defaultView: {
      name: "All members",
      columns: [
        { fieldName: "firstName", size: 160 },
        { fieldName: "lastName", size: 160 },
        { fieldName: "membershipClass", size: 140 },
        { fieldName: "status", size: 120 },
        { fieldName: "votingRights", size: 110 },
        { fieldName: "joinedAt", size: 140 },
        { fieldName: "email", size: 240 },
      ],
    },
    extraViews: [
      {
        name: "Board",
        type: "kanban",
        kanbanFieldName: "status",
        columns: [
          { fieldName: "firstName", size: 160 },
          { fieldName: "lastName", size: 160 },
          { fieldName: "status", size: 120 },
          { fieldName: "membershipClass", size: 140 },
          { fieldName: "email", size: 240 },
          { fieldName: "joinedAt", size: 140 },
        ],
      },
    ],
  },
  {
    nameSingular: "director",
    namePlural: "directors",
    labelSingular: "Director",
    labelPlural: "Directors",
    icon: "ShieldCheck",
    iconColor: "violet",
    routePath: "/app/directors",
    // People are stored as first + last name; the first-name column opens the
    // record and record titles read the whole name (see recordTitleText).
    labelIdentifierFieldName: "firstName",
    fields: [
      { name: "firstName", label: "First name", fieldType: FIELD_TYPES.TEXT, icon: "User", isSystem: true },
      { name: "lastName", label: "Last name", fieldType: FIELD_TYPES.TEXT, icon: "User", isSystem: true },
      { name: "email", label: "Email", fieldType: FIELD_TYPES.EMAIL, icon: "Mail" },
      {
        name: "position",
        label: "Position",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Briefcase",
        config: {
          options: [
            { value: "President", label: "President", color: "blue" },
            { value: "Vice President", label: "Vice President", color: "teal" },
            { value: "Secretary", label: "Secretary", color: "purple" },
            { value: "Treasurer", label: "Treasurer", color: "green" },
            { value: "Director", label: "Director", color: "gray" },
          ],
        },
      },
      { name: "isBCResident", label: "BC resident", fieldType: FIELD_TYPES.BOOLEAN, icon: "MapPin" },
      { name: "consentOnFile", label: "Consent to act", fieldType: FIELD_TYPES.BOOLEAN, icon: "FileCheck", isReadOnly: true },
      { name: "termStart", label: "Term start", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "termEnd", label: "Term end", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "resignedAt", label: "Resigned", fieldType: FIELD_TYPES.DATE, icon: "LogOut" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Active", label: "Active", color: "green" },
            { value: "NeedsReview", label: "Needs review", color: "amber" },
            { value: "Resigned", label: "Resigned", color: "amber" },
            { value: "Inactive", label: "Inactive", color: "gray" },
          ],
        },
      },
      { name: "aliases", label: "Aliases", fieldType: FIELD_TYPES.ARRAY, icon: "Tag", isReadOnly: true },
      { name: "notes", label: "Notes", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
    ],
    defaultView: {
      name: "All directors",
      columns: [
        { fieldName: "firstName", size: 150 },
        { fieldName: "lastName", size: 150 },
        { fieldName: "position", size: 160 },
        { fieldName: "status", size: 120 },
        { fieldName: "termStart", size: 140 },
        { fieldName: "termEnd", size: 140 },
        { fieldName: "isBCResident", size: 110 },
        { fieldName: "consentOnFile", size: 120 },
      ],
    },
    // Opened by default: the current register, with former directors one
    // filter (or the "All directors" view) away.
    extraViews: [
      {
        name: "Current directors",
        filters: [{ fieldName: "status", operator: "in", value: ["Active", "NeedsReview"] }],
      },
    ],
  },
  {
    nameSingular: "roleHolder",
    namePlural: "roleHolders",
    labelSingular: "Role holder",
    labelPlural: "Role holders",
    icon: "UsersRound",
    iconColor: "blue",
    routePath: "/app/role-holders",
    labelIdentifierFieldName: "fullName",
    fields: [
      { name: "fullName", label: "Name", fieldType: FIELD_TYPES.TEXT, icon: "User", isSystem: true },
      { name: "firstName", label: "First name", fieldType: FIELD_TYPES.TEXT, icon: "User" },
      { name: "middleName", label: "Middle name", fieldType: FIELD_TYPES.TEXT, icon: "User" },
      { name: "lastName", label: "Last name", fieldType: FIELD_TYPES.TEXT, icon: "User" },
      {
        name: "roleType",
        label: "Role",
        fieldType: FIELD_TYPES.SELECT,
        icon: "UserCheck",
        config: {
          options: [
            { value: "officer", label: "Officer", color: "blue" },
            { value: "director", label: "Director", color: "purple" },
            { value: "shareholder", label: "Shareholder", color: "green" },
            { value: "controller", label: "Individual with significant control", color: "amber" },
            { value: "member", label: "Member", color: "teal" },
            { value: "shareholder_representative", label: "Rep of non-natural role holder", color: "violet" },
            { value: "trustee", label: "Trustee", color: "purple" },
            { value: "incorporator", label: "Incorporator", color: "blue" },
            { value: "attorney_for_service", label: "Attorney for service", color: "teal" },
            { value: "chief_officer___manager", label: "Chief officer / manager", color: "blue" },
            { value: "authorized_contact_person", label: "Authorized contact person", color: "gray" },
            { value: "authorized_filer", label: "Authorized filer", color: "green" },
            { value: "authorized_representative", label: "Other", color: "gray" },
            { value: "treasury", label: "Treasury", color: "amber" },
          ],
        },
      },
      {
        name: "officerTitle",
        label: "Officer title",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Briefcase",
        config: {
          options: [
            { value: "assistant_secretary", label: "Assistant Secretary", color: "gray" },
            { value: "assistant_treasurer", label: "Assistant Treasurer", color: "gray" },
            { value: "authorized_signing_officer", label: "Authorized Signing Officer", color: "blue" },
            { value: "chair", label: "Chair", color: "purple" },
            { value: "chairman", label: "Chairman", color: "purple" },
            { value: "chair_person", label: "Chair Person", color: "purple" },
            { value: "chairwoman", label: "Chairwoman", color: "purple" },
            { value: "chief_administrative_officer", label: "Chief Administrative Officer", color: "blue" },
            { value: "chief_executive_officer", label: "Chief Executive Officer", color: "blue" },
            { value: "chief_financial_officer", label: "Chief Financial Officer", color: "green" },
            { value: "chief_information_officer", label: "Chief Information Officer", color: "teal" },
            { value: "chief_manager", label: "Chief Manager", color: "blue" },
            { value: "chief_operating_officer", label: "Chief Operating Officer", color: "blue" },
            { value: "comptroller", label: "Comptroller", color: "green" },
            { value: "executive_director", label: "Executive Director", color: "purple" },
            { value: "general_manager", label: "General Manager", color: "teal" },
            { value: "managing_director", label: "Managing Director", color: "purple" },
            { value: "other", label: "Other (untitled)", color: "gray" },
            { value: "president", label: "President", color: "blue" },
            { value: "secretary", label: "Secretary", color: "purple" },
            { value: "secretary_treasurer", label: "Secretary-Treasurer", color: "green" },
            { value: "treasurer", label: "Treasurer", color: "green" },
            { value: "vice_chair", label: "Vice-Chair", color: "violet" },
            { value: "vice_president", label: "Vice-President", color: "violet" },
          ],
        },
      },
      {
        name: "directorTerm",
        label: "Director term",
        fieldType: FIELD_TYPES.SELECT,
        icon: "CalendarRange",
        config: {
          options: [
            { value: "none_specified", label: "None specified", color: "gray" },
            { value: "until_the_next_annual_general_meeting", label: "Until the next AGM", color: "blue" },
            { value: "1_year", label: "1 year", color: "teal" },
            { value: "2_years", label: "2 years", color: "teal" },
            { value: "3_years", label: "3 years", color: "teal" },
            { value: "4_years", label: "4 years", color: "teal" },
            { value: "5_years", label: "5 years", color: "teal" },
            { value: "other", label: "Other", color: "gray" },
          ],
        },
      },
      { name: "email", label: "Email", fieldType: FIELD_TYPES.EMAIL, icon: "Mail" },
      { name: "phone", label: "Phone", fieldType: FIELD_TYPES.PHONE, icon: "Phone" },
      { name: "membershipId", label: "Membership ID", fieldType: FIELD_TYPES.TEXT, icon: "Hash" },
      { name: "membershipClassName", label: "Membership / right class", fieldType: FIELD_TYPES.TEXT, icon: "Tags" },
      { name: "authorizedRepresentative", label: "Authorized representative", fieldType: FIELD_TYPES.BOOLEAN, icon: "BadgeCheck" },
      { name: "startDate", label: "Start date", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "endDate", label: "End date", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "referenceDate", label: "Reference date", fieldType: FIELD_TYPES.DATE, icon: "CalendarClock" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "current", label: "Current", color: "green" },
            { value: "proposed", label: "Proposed", color: "blue" },
            { value: "former", label: "Former", color: "gray" },
            { value: "needs_review", label: "Needs review", color: "amber" },
          ],
        },
      },
      { name: "occupation", label: "Occupation", fieldType: FIELD_TYPES.TEXT, icon: "Briefcase" },
      { name: "signerTag", label: "Signer tag", fieldType: FIELD_TYPES.TEXT, icon: "PenLine" },
      { name: "dateOfBirth", label: "Date of birth", fieldType: FIELD_TYPES.DATE, icon: "Cake" },
      { name: "ageOver18", label: "Age over 18", fieldType: FIELD_TYPES.BOOLEAN, icon: "BadgeCheck" },
      { name: "nonNaturalPerson", label: "Non-natural person", fieldType: FIELD_TYPES.BOOLEAN, icon: "Building2" },
      { name: "natureOfControl", label: "Nature of control", fieldType: FIELD_TYPES.TEXT, icon: "Network" },
      { name: "notes", label: "Notes", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
    ],
    defaultView: {
      name: "All role holders",
      columns: [
        { fieldName: "fullName", size: 220 },
        { fieldName: "roleType", size: 210 },
        { fieldName: "officerTitle", size: 190 },
        { fieldName: "email", size: 220 },
        { fieldName: "membershipClassName", size: 190 },
        { fieldName: "startDate", size: 130 },
        { fieldName: "endDate", size: 130 },
        { fieldName: "status", size: 130 },
      ],
    },
  },
  {
    nameSingular: "filing",
    namePlural: "filings",
    labelSingular: "Filing",
    labelPlural: "Filings",
    icon: "FileText",
    iconColor: "amber",
    routePath: "/app/filings",
    labelIdentifierFieldName: "kind",
    fields: [
      {
        name: "kind",
        label: "Kind",
        fieldType: FIELD_TYPES.SELECT,
        icon: "FileText",
        isSystem: true,
        config: {
          options: [
            { value: "RegistryRecord", label: "Registry record", color: "gray" },
            // Stored filing kind codes (shared/jurisdictionWorkspace.ts), so
            // the table shows labels instead of raw enums (G-17).
            { value: "AnnualReport", label: "Annual report", color: "blue" },
            { value: "BCSocietyAnnualReport", label: "BC society annual report", color: "blue" },
            { value: "BCCompanyAnnualReport", label: "BC company annual report", color: "blue" },
            { value: "BCExtraProvincialAnnualReport", label: "BC extra-provincial annual report", color: "blue" },
            { value: "ChangeOfDirectors", label: "Change of directors", color: "purple" },
            { value: "ChangeOfAddress", label: "Change of address", color: "teal" },
            { value: "BylawAmendment", label: "Bylaw amendment", color: "purple" },
            { value: "ConstitutionAlteration", label: "Constitution alteration", color: "purple" },
            { value: "FederalAnnualReturn", label: "Federal annual return", color: "blue" },
            { value: "FederalIscUpdate", label: "Federal ISC update", color: "amber" },
            { value: "FederalDirectorChange", label: "Federal director change", color: "purple" },
            { value: "FederalRegisteredOfficeChange", label: "Federal registered office change", color: "teal" },
            { value: "OntarioInitialReturn", label: "Ontario initial return", color: "blue" },
            { value: "OntarioAnnualReturn", label: "Ontario annual return", color: "blue" },
            { value: "OntarioNoticeOfChange", label: "Ontario notice of change", color: "teal" },
            { value: "T2", label: "CRA T2", color: "green" },
            { value: "T1044", label: "CRA T1044 (NPO)", color: "green" },
            { value: "T3010", label: "CRA T3010 (charity)", color: "green" },
            { value: "T4", label: "T4 / T4A", color: "green" },
            { value: "GSTHST", label: "GST/HST return", color: "green" },
            { value: "Annual Report", label: "Annual Report", color: "blue" },
            { value: "Statement of Directors", label: "Statement of Directors", color: "purple" },
            { value: "Charity Return", label: "Charity Return", color: "green" },
            { value: "Financial Statement", label: "Financial Statement", color: "teal" },
            { value: "Other", label: "Other", color: "gray" },
          ],
        },
      },
      { name: "periodLabel", label: "Period", fieldType: FIELD_TYPES.TEXT, icon: "Calendar" },
      { name: "jurisdictionCode", label: "Jurisdiction", fieldType: FIELD_TYPES.TEXT, icon: "MapPin" },
      {
        name: "contextKind",
        label: "Context",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Network",
        config: {
          options: [
            { value: "home", label: "Home", color: "blue" },
            { value: "extra_provincial", label: "Extra-provincial", color: "purple" },
            { value: "branch", label: "Branch", color: "teal" },
            { value: "business_name", label: "Business name", color: "amber" },
          ],
        },
      },
      { name: "sourceRegistrationId", label: "Source registration", fieldType: FIELD_TYPES.TEXT, icon: "Link", isReadOnly: true },
      { name: "dueDate", label: "Due", fieldType: FIELD_TYPES.DATE, icon: "CalendarClock" },
      { name: "filedAt", label: "Filed", fieldType: FIELD_TYPES.DATE, icon: "Check" },
      {
        name: "submissionMethod",
        label: "Method",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Send",
        config: {
          options: [
            { value: "Online", label: "Online", color: "blue" },
            { value: "Mail", label: "Mail", color: "amber" },
            { value: "In person", label: "In person", color: "purple" },
            { value: "Email", label: "Email", color: "teal" },
          ],
        },
      },
      { name: "confirmationNumber", label: "Confirmation #", fieldType: FIELD_TYPES.TEXT, icon: "Hash" },
      {
        name: "feePaidCents",
        label: "Fee",
        fieldType: FIELD_TYPES.CURRENCY,
        icon: "DollarSign",
        config: { currencyCode: "CAD", isCents: true },
      },
      { name: "registryUrl", label: "Registry link", fieldType: FIELD_TYPES.LINK, icon: "ExternalLink" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Upcoming", label: "Upcoming", color: "gray" },
            { value: "Due", label: "Due", color: "amber" },
            { value: "Overdue", label: "Overdue", color: "red" },
            { value: "Filed", label: "Filed", color: "green" },
            { value: "Attested", label: "Attested", color: "blue" },
          ],
        },
      },
      { name: "evidenceNotes", label: "Evidence notes", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
      // Written by the attestation workflow — shouldn't be manually edited.
      { name: "attestedAtISO", label: "Attested", fieldType: FIELD_TYPES.DATE_TIME, icon: "ShieldCheck", isReadOnly: true },
    ],
    defaultView: {
      name: "All filings",
      columns: [
        { fieldName: "kind", size: 200 },
        { fieldName: "periodLabel", size: 120 },
        { fieldName: "jurisdictionCode", size: 130 },
        { fieldName: "contextKind", size: 150 },
        { fieldName: "status", size: 130 },
        { fieldName: "dueDate", size: 140 },
        { fieldName: "filedAt", size: 140 },
        { fieldName: "feePaidCents", size: 120 },
        { fieldName: "confirmationNumber", size: 160 },
      ],
    },
    extraViews: [
      {
        name: "Board",
        type: "kanban",
        kanbanFieldName: "status",
        columns: [
          { fieldName: "kind", size: 200 },
          { fieldName: "status", size: 130 },
          { fieldName: "periodLabel", size: 120 },
          { fieldName: "dueDate", size: 140 },
          { fieldName: "jurisdictionCode", size: 130 },
        ],
      },
    ],
  },

  {
    nameSingular: "deadline",
    namePlural: "deadlines",
    labelSingular: "Deadline",
    labelPlural: "Deadlines",
    icon: "Calendar",
    iconColor: "yellow",
    routePath: "/app/deadlines",
    labelIdentifierFieldName: "title",
    fields: [
      { name: "title", label: "Title", fieldType: FIELD_TYPES.TEXT, icon: "Tag", isSystem: true },
      { name: "description", label: "Description", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
      { name: "dueDate", label: "Due", fieldType: FIELD_TYPES.DATE, icon: "CalendarClock" },
      {
        name: "category",
        label: "Category",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "Governance", label: "Governance", color: "blue" },
            { value: "Tax", label: "Tax", color: "amber" },
            { value: "Payroll", label: "Payroll", color: "purple" },
            { value: "Privacy", label: "Privacy", color: "teal" },
            { value: "Other", label: "Other", color: "gray" },
          ],
        },
      },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "CheckCircle",
        config: {
          options: [
            { value: "open", label: "Open", color: "blue" },
            { value: "complete", label: "Complete", color: "green" },
            { value: "closed", label: "Closed", color: "gray" },
          ],
        },
      },
      {
        name: "recurrence",
        label: "Recurrence",
        fieldType: FIELD_TYPES.SELECT,
        icon: "RefreshCw",
        config: {
          options: [
            { value: "None", label: "None", color: "gray" },
            { value: "Monthly", label: "Monthly", color: "blue" },
            { value: "Quarterly", label: "Quarterly", color: "teal" },
            { value: "Annual", label: "Annual", color: "purple" },
          ],
        },
      },
    ],
    defaultView: {
      name: "All deadlines",
      columns: [
        { fieldName: "status", size: 120 },
        { fieldName: "title", size: 260 },
        { fieldName: "dueDate", size: 140 },
        { fieldName: "category", size: 140 },
        { fieldName: "recurrence", size: 140 },
      ],
    },
  },

  /* -------------------------- Log-ish objects -------------------------- */
  // These back pages like AuditLog / WorkflowRuns / Outbox. All columns
  // are read-only (the underlying rows are machine-written); the pages
  // continue to own their own Convex queries and mutations — we only
  // declare metadata here so the RecordTable UI (search/filter/sort/
  // column visibility/saved views) works uniformly.
  {
    nameSingular: "auditLogEntry",
    namePlural: "auditLogEntries",
    labelSingular: "Audit log entry",
    labelPlural: "Audit log",
    icon: "Shield",
    iconColor: "red",
    routePath: "/app/audit-log",
    labelIdentifierFieldName: "summary",
    fields: [
      { name: "createdAtISO", label: "When", fieldType: FIELD_TYPES.DATE_TIME, icon: "Clock", isReadOnly: true, isSystem: true },
      { name: "actor", label: "Actor", fieldType: FIELD_TYPES.TEXT, icon: "User", isReadOnly: true },
      { name: "entityType", label: "Entity", fieldType: FIELD_TYPES.TEXT, icon: "Tag", isReadOnly: true },
      { name: "entityId", label: "Entity ID", fieldType: FIELD_TYPES.UUID, icon: "Hash", isReadOnly: true },
      { name: "action", label: "Action", fieldType: FIELD_TYPES.TEXT, icon: "Activity", isReadOnly: true },
      { name: "summary", label: "Summary", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isReadOnly: true, isSystem: true },
    ],
    defaultView: {
      name: "All activity",
      columns: [
        { fieldName: "createdAtISO", size: 180 },
        { fieldName: "actor", size: 180 },
        { fieldName: "entityType", size: 140 },
        { fieldName: "action", size: 160 },
        { fieldName: "summary", size: 320 },
      ],
    },
  },
  {
    nameSingular: "workflowRun",
    namePlural: "workflowRuns",
    labelSingular: "Workflow run",
    labelPlural: "Workflow runs",
    icon: "History",
    iconColor: "gray",
    routePath: "/app/workflow-runs",
    labelIdentifierFieldName: "workflowName",
    fields: [
      // `workflowName` / `recipeLabel` are projected in by the page from
      // the `workflows` + `catalog` queries before records hit the table.
      { name: "workflowName", label: "Workflow", fieldType: FIELD_TYPES.TEXT, icon: "Workflow", isReadOnly: true, isSystem: true },
      { name: "recipeLabel", label: "Recipe", fieldType: FIELD_TYPES.TEXT, icon: "Tag", isReadOnly: true },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        isReadOnly: true,
        config: {
          options: [
            { value: "success", label: "success", color: "green" },
            { value: "running", label: "running", color: "amber" },
            { value: "failed", label: "failed", color: "red" },
          ],
        },
      },
      { name: "provider", label: "Provider", fieldType: FIELD_TYPES.TEXT, icon: "Plug", isReadOnly: true },
      { name: "triggeredBy", label: "Triggered", fieldType: FIELD_TYPES.TEXT, icon: "Zap", isReadOnly: true },
      { name: "startedAtISO", label: "Started", fieldType: FIELD_TYPES.DATE_TIME, icon: "Clock", isReadOnly: true },
      { name: "completedAtISO", label: "Completed", fieldType: FIELD_TYPES.DATE_TIME, icon: "CheckCircle", isReadOnly: true },
    ],
    defaultView: {
      name: "Recent runs",
      columns: [
        { fieldName: "workflowName", size: 220 },
        { fieldName: "recipeLabel", size: 180 },
        { fieldName: "status", size: 120 },
        { fieldName: "provider", size: 160 },
        { fieldName: "triggeredBy", size: 140 },
        { fieldName: "startedAtISO", size: 180 },
        { fieldName: "completedAtISO", size: 180 },
      ],
    },
  },
  {
    nameSingular: "outboxMessage",
    namePlural: "outboxMessages",
    labelSingular: "Outbox message",
    labelPlural: "Outbox",
    icon: "Inbox",
    iconColor: "orange",
    routePath: "/app/outbox",
    labelIdentifierFieldName: "subject",
    fields: [
      { name: "subject", label: "Subject", fieldType: FIELD_TYPES.TEXT, icon: "Mail", isReadOnly: true, isSystem: true },
      { name: "fromEmail", label: "From", fieldType: FIELD_TYPES.EMAIL, icon: "Send", isReadOnly: true },
      { name: "fromName", label: "From name", fieldType: FIELD_TYPES.TEXT, icon: "User", isReadOnly: true, isHidden: true },
      { name: "replyTo", label: "Reply-To", fieldType: FIELD_TYPES.EMAIL, icon: "Reply", isReadOnly: true, isHidden: true },
      { name: "to", label: "To", fieldType: FIELD_TYPES.EMAIL, icon: "User", isReadOnly: true },
      { name: "cc", label: "CC", fieldType: FIELD_TYPES.EMAIL, icon: "Users", isReadOnly: true, isHidden: true },
      { name: "bcc", label: "BCC", fieldType: FIELD_TYPES.EMAIL, icon: "Users", isReadOnly: true, isHidden: true },
      {
        // State-machine status — mutated via markSent/cancel rather than inline edit.
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        isReadOnly: true,
        config: {
          options: [
            { value: "draft", label: "draft", color: "gray" },
            { value: "ready", label: "ready", color: "amber" },
            { value: "sent", label: "sent", color: "green" },
            { value: "cancelled", label: "cancelled", color: "red" },
          ],
        },
      },
      { name: "attachmentCount", label: "Attachments", fieldType: FIELD_TYPES.NUMBER, icon: "Paperclip", isReadOnly: true },
      { name: "createdAtISO", label: "Created", fieldType: FIELD_TYPES.DATE_TIME, icon: "Clock", isReadOnly: true },
      { name: "sentAtISO", label: "Sent", fieldType: FIELD_TYPES.DATE_TIME, icon: "Check", isReadOnly: true },
      { name: "sentChannel", label: "Channel", fieldType: FIELD_TYPES.TEXT, icon: "Send", isReadOnly: true },
    ],
    defaultView: {
      name: "All pending emails",
      columns: [
        { fieldName: "subject", size: 280 },
        { fieldName: "to", size: 240 },
        { fieldName: "fromEmail", size: 190 },
        { fieldName: "status", size: 110 },
        { fieldName: "createdAtISO", size: 180 },
        { fieldName: "sentAtISO", size: 180 },
      ],
    },
  },

  /* ------------------------- Config / governance ------------------------- */
  // These are small reference tables (auditors, court orders, training
  // records, etc). The rows are maintained by hand through the record
  // table inline edit + the page's existing "New …" drawer.
  {
    nameSingular: "auditorAppointment",
    namePlural: "auditorAppointments",
    labelSingular: "Auditor appointment",
    labelPlural: "Auditor appointments",
    icon: "Calculator",
    iconColor: "green",
    routePath: "/app/auditors",
    labelIdentifierFieldName: "firmName",
    fields: [
      { name: "firmName", label: "Firm", fieldType: FIELD_TYPES.TEXT, icon: "Building", isSystem: true },
      {
        name: "engagementType",
        label: "Engagement",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Briefcase",
        config: {
          options: [
            { value: "Audit", label: "Audit", color: "green" },
            { value: "ReviewEngagement", label: "Review engagement", color: "blue" },
            { value: "CompilationEngagement", label: "Compilation engagement", color: "teal" },
          ],
        },
      },
      { name: "fiscalYear", label: "Fiscal year", fieldType: FIELD_TYPES.TEXT, icon: "Calendar" },
      {
        name: "appointedBy",
        label: "Appointed by",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Users",
        config: {
          options: [
            { value: "Directors", label: "Directors", color: "purple" },
            { value: "Members", label: "Members", color: "blue" },
          ],
        },
      },
      { name: "appointedAtISO", label: "Appointed on", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "independenceAttested", label: "Independent", fieldType: FIELD_TYPES.BOOLEAN, icon: "ShieldCheck" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Active", label: "Active", color: "green" },
            { value: "Completed", label: "Completed", color: "gray" },
            { value: "Resigned", label: "Resigned", color: "amber" },
            { value: "Replaced", label: "Replaced", color: "gray" },
          ],
        },
      },
      { name: "notes", label: "Notes", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
    ],
    defaultView: {
      name: "All appointments",
      columns: [
        { fieldName: "firmName", size: 220 },
        { fieldName: "engagementType", size: 170 },
        { fieldName: "fiscalYear", size: 110 },
        { fieldName: "appointedBy", size: 140 },
        { fieldName: "appointedAtISO", size: 140 },
        { fieldName: "independenceAttested", size: 120 },
        { fieldName: "status", size: 130 },
      ],
    },
  },
  {
    nameSingular: "courtOrder",
    namePlural: "courtOrders",
    labelSingular: "Court order",
    labelPlural: "Court orders",
    icon: "Gavel",
    iconColor: "red",
    routePath: "/app/court-orders",
    labelIdentifierFieldName: "title",
    fields: [
      { name: "title", label: "Title", fieldType: FIELD_TYPES.TEXT, icon: "Gavel", isSystem: true },
      { name: "court", label: "Court", fieldType: FIELD_TYPES.TEXT, icon: "Building" },
      { name: "fileNumber", label: "File #", fieldType: FIELD_TYPES.TEXT, icon: "Hash" },
      { name: "orderDate", label: "Date", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "description", label: "Description", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Active", label: "Active", color: "amber" },
            { value: "Satisfied", label: "Satisfied", color: "green" },
            { value: "Vacated", label: "Vacated", color: "gray" },
          ],
        },
      },
      { name: "notes", label: "Notes", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
    ],
    defaultView: {
      name: "All court orders",
      columns: [
        { fieldName: "title", size: 260 },
        { fieldName: "court", size: 220 },
        { fieldName: "fileNumber", size: 120 },
        { fieldName: "orderDate", size: 150 },
        { fieldName: "status", size: 120 },
      ],
    },
  },
  {
    nameSingular: "pipaTraining",
    namePlural: "pipaTrainings",
    labelSingular: "PIPA training record",
    labelPlural: "PIPA training",
    icon: "ShieldCheck",
    iconColor: "green",
    routePath: "/app/pipa-training",
    labelIdentifierFieldName: "participantName",
    fields: [
      { name: "participantName", label: "Participant", fieldType: FIELD_TYPES.TEXT, icon: "User", isSystem: true },
      { name: "participantEmail", label: "Email", fieldType: FIELD_TYPES.EMAIL, icon: "Mail" },
      {
        name: "role",
        label: "Role",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "Director", label: "Director", color: "purple" },
            { value: "Staff", label: "Staff", color: "blue" },
            { value: "Volunteer", label: "Volunteer", color: "teal" },
          ],
        },
      },
      {
        name: "topic",
        label: "Topic",
        fieldType: FIELD_TYPES.SELECT,
        icon: "BookOpen",
        config: {
          options: [
            { value: "PIPA", label: "PIPA", color: "blue" },
            { value: "CASL", label: "CASL", color: "amber" },
            { value: "Privacy-refresh", label: "Privacy refresh", color: "teal" },
          ],
        },
      },
      { name: "completedAtISO", label: "Completed", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "nextDueAtISO", label: "Next due", fieldType: FIELD_TYPES.DATE, icon: "CalendarClock" },
      { name: "trainer", label: "Trainer", fieldType: FIELD_TYPES.TEXT, icon: "User" },
      { name: "notes", label: "Notes", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
    ],
    defaultView: {
      name: "All training records",
      columns: [
        { fieldName: "participantName", size: 200 },
        { fieldName: "role", size: 120 },
        { fieldName: "topic", size: 140 },
        { fieldName: "completedAtISO", size: 140 },
        { fieldName: "nextDueAtISO", size: 160 },
        { fieldName: "trainer", size: 160 },
      ],
    },
  },
  {
    // Proxies — each row shows "grantor → holder" for a meeting. The
    // meetingId lookup happens in the page (it joins against a meetings
    // query); the field stays as plain TEXT so the record table can
    // display it via `renderCell`.
    nameSingular: "proxy",
    namePlural: "proxies",
    labelSingular: "Proxy",
    labelPlural: "Proxies",
    icon: "UserCheck",
    iconColor: "blue",
    routePath: "/app/proxies",
    labelIdentifierFieldName: "grantorName",
    fields: [
      { name: "meetingTitle", label: "Meeting", fieldType: FIELD_TYPES.TEXT, icon: "Calendar", isReadOnly: true },
      { name: "grantorName", label: "Grantor", fieldType: FIELD_TYPES.TEXT, icon: "User", isSystem: true },
      { name: "proxyHolderName", label: "Proxy holder", fieldType: FIELD_TYPES.TEXT, icon: "UserCheck" },
      { name: "signedAtISO", label: "Signed", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "revokedAtISO", label: "Revoked", fieldType: FIELD_TYPES.DATE, icon: "LogOut", isReadOnly: true },
      {
        // Derived from `revokedAtISO` — projected in by the page.
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        isReadOnly: true,
        config: {
          options: [
            { value: "Active", label: "Active", color: "green" },
            { value: "Revoked", label: "Revoked", color: "red" },
          ],
        },
      },
      { name: "instructions", label: "Instructions", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
    ],
    defaultView: {
      name: "All proxies",
      columns: [
        { fieldName: "meetingTitle", size: 220 },
        { fieldName: "grantorName", size: 180 },
        { fieldName: "proxyHolderName", size: 180 },
        { fieldName: "signedAtISO", size: 130 },
        { fieldName: "status", size: 110 },
        { fieldName: "instructions", size: 300 },
      ],
    },
  },
  {
    // Director attestations — one row per Active director, joined with
    // their current-year attestation. The page projects `name`,
    // `position`, `signed`, `allTrue` and `signedAtISO` onto each row
    // before handing them to the table. The underlying Convex table is
    // `directorAttestations` but the rows are truly virtual.
    nameSingular: "directorAttestation",
    namePlural: "directorAttestations",
    labelSingular: "Director attestation",
    labelPlural: "Attestations",
    icon: "ShieldCheck",
    iconColor: "red",
    routePath: "/app/attestations",
    labelIdentifierFieldName: "name",
    fields: [
      { name: "name", label: "Director", fieldType: FIELD_TYPES.TEXT, icon: "User", isReadOnly: true, isSystem: true },
      {
        name: "position",
        label: "Position",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Briefcase",
        isReadOnly: true,
        config: {
          options: [
            { value: "President", label: "President", color: "blue" },
            { value: "Vice President", label: "Vice President", color: "teal" },
            { value: "Secretary", label: "Secretary", color: "purple" },
            { value: "Treasurer", label: "Treasurer", color: "green" },
            { value: "Director", label: "Director", color: "gray" },
          ],
        },
      },
      { name: "signed", label: "Signed", fieldType: FIELD_TYPES.BOOLEAN, icon: "PenLine", isReadOnly: true },
      { name: "allTrue", label: "All clauses true", fieldType: FIELD_TYPES.BOOLEAN, icon: "Check", isReadOnly: true },
      { name: "signedAtISO", label: "Signed on", fieldType: FIELD_TYPES.DATE_TIME, icon: "Calendar", isReadOnly: true },
    ],
    defaultView: {
      name: "Current year",
      columns: [
        { fieldName: "name", size: 220 },
        { fieldName: "position", size: 150 },
        { fieldName: "signed", size: 110 },
        { fieldName: "allTrue", size: 150 },
        { fieldName: "signedAtISO", size: 180 },
      ],
    },
  },
  {
    nameSingular: "customFieldDefinition",
    namePlural: "customFieldDefinitions",
    labelSingular: "Custom field",
    labelPlural: "Custom fields",
    icon: "Sliders",
    iconColor: "purple",
    routePath: "/app/custom-fields",
    labelIdentifierFieldName: "label",
    fields: [
      {
        name: "entityType",
        label: "Category",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        // entityType is immutable after create — the page disables the
        // input when editing. The record table's inline edit only runs
        // on fields that aren't `isReadOnly`; leaving it editable here
        // is the normal case for new-record creation.
        config: {
          options: [
            { value: "members", label: "Members", color: "blue" },
            { value: "directors", label: "Directors", color: "violet" },
            { value: "volunteers", label: "Volunteers", color: "teal" },
            { value: "employees", label: "Employees", color: "green" },
          ],
        },
      },
      { name: "label", label: "Label", fieldType: FIELD_TYPES.TEXT, icon: "Type", isSystem: true },
      // `key` is the machine-readable id — locked after create. The page
      // blocks editing via the disabled attribute; flagging the column
      // read-only keeps the record table consistent.
      { name: "key", label: "Key", fieldType: FIELD_TYPES.TEXT, icon: "Hash", isReadOnly: true },
      {
        name: "kind",
        label: "Kind",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "text", label: "Text", color: "gray" },
            { value: "number", label: "Number", color: "blue" },
            { value: "date", label: "Date", color: "teal" },
            { value: "boolean", label: "Checkbox", color: "green" },
            { value: "email", label: "Email", color: "purple" },
            { value: "phone", label: "Phone", color: "amber" },
          ],
        },
      },
      { name: "required", label: "Required", fieldType: FIELD_TYPES.BOOLEAN, icon: "Asterisk" },
      { name: "description", label: "Description", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
    ],
    defaultView: {
      name: "All definitions",
      columns: [
        { fieldName: "entityType", size: 130 },
        { fieldName: "label", size: 220 },
        { fieldName: "key", size: 220 },
        { fieldName: "kind", size: 130 },
        { fieldName: "required", size: 110 },
      ],
    },
  },
  {
    // Transparency publications — the `publications` table backs the
    // Transparency page. Listing here lets the page re-use the record
    // table for search/filter/sort while the page keeps ownership of
    // the publish-flow drawer.
    nameSingular: "publication",
    namePlural: "publications",
    labelSingular: "Publication",
    labelPlural: "Publications",
    icon: "Globe",
    iconColor: "blue",
    routePath: "/app/transparency",
    labelIdentifierFieldName: "title",
    fields: [
      { name: "title", label: "Title", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isSystem: true },
      {
        name: "category",
        label: "Category",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "AnnualReport", label: "Annual report", color: "blue" },
            { value: "Bylaws", label: "Bylaws", color: "purple" },
            { value: "AGM", label: "AGM", color: "amber" },
            { value: "Policy", label: "Policy", color: "teal" },
            { value: "Notice", label: "Notice", color: "red" },
            { value: "Resource", label: "Resource", color: "green" },
            { value: "Custom", label: "Custom", color: "gray" },
          ],
        },
      },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Draft", label: "Draft", color: "gray" },
            { value: "Published", label: "Published", color: "green" },
            { value: "Archived", label: "Archived", color: "red" },
          ],
        },
      },
      { name: "publishedAtISO", label: "Published", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "summary", label: "Summary", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
      { name: "url", label: "External URL", fieldType: FIELD_TYPES.LINK, icon: "ExternalLink" },
    ],
    defaultView: {
      name: "All publications",
      columns: [
        { fieldName: "title", size: 260 },
        { fieldName: "category", size: 150 },
        { fieldName: "status", size: 130 },
        { fieldName: "publishedAtISO", size: 140 },
        { fieldName: "summary", size: 300 },
      ],
    },
  },
  {
    // Workflows. `recipeLabel` and `triggerLabel` are projected by the
    // page from the recipe catalog + the workflow's trigger config.
    nameSingular: "workflow",
    namePlural: "workflows",
    labelSingular: "Workflow",
    labelPlural: "Workflows",
    icon: "Workflow",
    iconColor: "orange",
    routePath: "/app/workflows",
    labelIdentifierFieldName: "name",
    fields: [
      { name: "name", label: "Name", fieldType: FIELD_TYPES.TEXT, icon: "Workflow", isSystem: true },
      { name: "recipeLabel", label: "Recipe", fieldType: FIELD_TYPES.TEXT, icon: "Tag", isReadOnly: true },
      { name: "triggerLabel", label: "Trigger", fieldType: FIELD_TYPES.TEXT, icon: "Clock", isReadOnly: true },
      {
        name: "provider",
        label: "Provider",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Server",
        config: {
          options: [
            { value: "internal", label: "internal", color: "gray" },
            { value: "n8n", label: "n8n", color: "blue" },
          ],
        },
      },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "active", label: "active", color: "green" },
            { value: "paused", label: "paused", color: "amber" },
          ],
        },
      },
      { name: "lastRunAtISO", label: "Last run", fieldType: FIELD_TYPES.DATE_TIME, icon: "Clock", isReadOnly: true },
      { name: "nextRunAtISO", label: "Next run", fieldType: FIELD_TYPES.DATE_TIME, icon: "CalendarClock", isReadOnly: true },
    ],
    defaultView: {
      name: "All workflows",
      columns: [
        { fieldName: "name", size: 240 },
        { fieldName: "triggerLabel", size: 180 },
        { fieldName: "provider", size: 120 },
        { fieldName: "status", size: 110 },
        { fieldName: "lastRunAtISO", size: 180 },
        { fieldName: "nextRunAtISO", size: 180 },
      ],
    },
  },
  {
    // API clients. Paired with apiTokens below — both are rendered on
    // the single ApiKeys page with two stacked record tables.
    nameSingular: "apiClient",
    namePlural: "apiClients",
    labelSingular: "API client",
    labelPlural: "API clients",
    icon: "KeyRound",
    iconColor: "gray",
    routePath: "/app/api-keys",
    labelIdentifierFieldName: "name",
    fields: [
      { name: "name", label: "Name", fieldType: FIELD_TYPES.TEXT, icon: "KeyRound", isSystem: true },
      { name: "description", label: "Description", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
      {
        name: "kind",
        label: "Kind",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "user", label: "user", color: "blue" },
            { value: "service", label: "service", color: "purple" },
            { value: "integration", label: "integration", color: "teal" },
          ],
        },
      },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "active", label: "active", color: "green" },
            { value: "disabled", label: "disabled", color: "amber" },
            { value: "revoked", label: "revoked", color: "red" },
          ],
        },
      },
      { name: "createdAtISO", label: "Created", fieldType: FIELD_TYPES.DATE_TIME, icon: "Clock", isReadOnly: true },
    ],
    defaultView: {
      name: "All clients",
      columns: [
        { fieldName: "name", size: 220 },
        { fieldName: "kind", size: 130 },
        { fieldName: "status", size: 130 },
        { fieldName: "createdAtISO", size: 180 },
      ],
    },
  },
  {
    // API tokens. `clientName` is projected by the page from the
    // `apiClients` query (the page already has both in memory).
    nameSingular: "apiToken",
    namePlural: "apiTokens",
    labelSingular: "API token",
    labelPlural: "API tokens",
    icon: "KeyRound",
    iconColor: "gray",
    routePath: "/app/api-keys",
    labelIdentifierFieldName: "name",
    fields: [
      { name: "name", label: "Name", fieldType: FIELD_TYPES.TEXT, icon: "KeyRound", isSystem: true },
      { name: "clientName", label: "Client", fieldType: FIELD_TYPES.TEXT, icon: "User", isReadOnly: true },
      { name: "tokenStart", label: "Token", fieldType: FIELD_TYPES.TEXT, icon: "Hash", isReadOnly: true },
      { name: "scopes", label: "Scopes", fieldType: FIELD_TYPES.ARRAY, icon: "ListChecks", isReadOnly: true },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        isReadOnly: true,
        config: {
          options: [
            { value: "active", label: "active", color: "green" },
            { value: "revoked", label: "revoked", color: "red" },
            { value: "expired", label: "expired", color: "gray" },
          ],
        },
      },
      { name: "createdAtISO", label: "Created", fieldType: FIELD_TYPES.DATE_TIME, icon: "Clock", isReadOnly: true },
    ],
    defaultView: {
      name: "All tokens",
      columns: [
        { fieldName: "name", size: 220 },
        { fieldName: "clientName", size: 180 },
        { fieldName: "tokenStart", size: 140 },
        { fieldName: "scopes", size: 220 },
        { fieldName: "status", size: 120 },
        { fieldName: "createdAtISO", size: 180 },
      ],
    },
  },
  {
    // Access custody / secret vault. The raw vault entries have many
    // more fields; this view exposes the ones Ops looks at daily —
    // detail and reveal flow still live in the Secrets page drawer.
    nameSingular: "secretVaultItem",
    namePlural: "secretVaultItems",
    labelSingular: "Access record",
    labelPlural: "Access records",
    icon: "LockKeyhole",
    iconColor: "red",
    routePath: "/app/secrets",
    labelIdentifierFieldName: "name",
    fields: [
      { name: "name", label: "Record", fieldType: FIELD_TYPES.TEXT, icon: "LockKeyhole", isSystem: true },
      { name: "service", label: "Service", fieldType: FIELD_TYPES.TEXT, icon: "Server" },
      {
        name: "credentialType",
        label: "Credential",
        fieldType: FIELD_TYPES.SELECT,
        icon: "KeyRound",
        config: {
          options: [
            { value: "recovery_key", label: "Recovery key", color: "amber" },
            { value: "registry_key", label: "Registry key", color: "blue" },
            { value: "api_key", label: "API key", color: "teal" },
            { value: "password", label: "Password", color: "purple" },
            { value: "certificate", label: "Certificate", color: "green" },
            { value: "other", label: "Other", color: "gray" },
          ],
        },
      },
      { name: "custodianPersonName", label: "Custodian", fieldType: FIELD_TYPES.TEXT, icon: "User" },
      {
        name: "storageMode",
        label: "Storage",
        fieldType: FIELD_TYPES.SELECT,
        icon: "ShieldAlert",
        config: {
          options: [
            { value: "stored_encrypted", label: "Stored encrypted", color: "green" },
            { value: "external_reference", label: "External vault", color: "gray" },
            { value: "encrypted_elsewhere", label: "Encrypted elsewhere", color: "teal" },
            { value: "not_stored", label: "Not retained", color: "amber" },
          ],
        },
      },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "NeedsReview", label: "Needs review", color: "amber" },
            { value: "Active", label: "Active", color: "green" },
            { value: "Rotated", label: "Rotated", color: "gray" },
            { value: "Revoked", label: "Revoked", color: "red" },
          ],
        },
      },
      { name: "rotationDueAtISO", label: "Next review", fieldType: FIELD_TYPES.DATE, icon: "CalendarClock" },
      { name: "lastVerifiedAtISO", label: "Last reviewed", fieldType: FIELD_TYPES.DATE, icon: "Calendar", isReadOnly: true },
    ],
    defaultView: {
      name: "All access records",
      columns: [
        { fieldName: "name", size: 220 },
        { fieldName: "credentialType", size: 140 },
        { fieldName: "custodianPersonName", size: 180 },
        { fieldName: "storageMode", size: 170 },
        { fieldName: "status", size: 140 },
        { fieldName: "rotationDueAtISO", size: 150 },
      ],
    },
  },
  {
    // Retention review rows. These are *derived* from `documents` —
    // the page projects each into `{ title, category, retentionYears,
    // daysOverdue, flagged, createdAtISO }`. No direct table writes
    // from the record grid; all actions (flag / archive) stay on the
    // page's row-action buttons.
    nameSingular: "retentionRow",
    namePlural: "retentionRows",
    labelSingular: "Retention row",
    labelPlural: "Retention review",
    icon: "Archive",
    iconColor: "gray",
    routePath: "/app/retention",
    labelIdentifierFieldName: "title",
    fields: [
      { name: "title", label: "Title", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isReadOnly: true, isSystem: true },
      { name: "category", label: "Category", fieldType: FIELD_TYPES.TEXT, icon: "Tag", isReadOnly: true },
      { name: "createdAtISO", label: "Created", fieldType: FIELD_TYPES.DATE, icon: "Calendar", isReadOnly: true },
      { name: "retentionYears", label: "Retention (yrs)", fieldType: FIELD_TYPES.NUMBER, icon: "Clock", isReadOnly: true },
      { name: "daysOverdue", label: "Overdue (days)", fieldType: FIELD_TYPES.NUMBER, icon: "AlertTriangle", isReadOnly: true },
      { name: "flagged", label: "Flagged", fieldType: FIELD_TYPES.BOOLEAN, icon: "Flag", isReadOnly: true },
    ],
    defaultView: {
      name: "Expired records",
      columns: [
        { fieldName: "title", size: 260 },
        { fieldName: "category", size: 150 },
        { fieldName: "createdAtISO", size: 130 },
        { fieldName: "retentionYears", size: 130 },
        { fieldName: "daysOverdue", size: 140 },
        { fieldName: "flagged", size: 110 },
      ],
    },
  },
  {
    // Reconciliation rows — derived from `financialTransactions` joined
    // with auto-match candidates. Keep the table purely informative; the
    // side-panel in the Reconciliation page drives the match/unmatch
    // mutations via the original buttons, not through inline edit.
    nameSingular: "reconciliationTransaction",
    namePlural: "reconciliationTransactions",
    labelSingular: "Reconciliation row",
    labelPlural: "Reconciliation",
    icon: "Scale",
    iconColor: "green",
    routePath: "/app/reconciliation",
    labelIdentifierFieldName: "description",
    fields: [
      { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, icon: "Calendar", isReadOnly: true },
      { name: "description", label: "Description", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isReadOnly: true, isSystem: true },
      { name: "counterparty", label: "Counterparty", fieldType: FIELD_TYPES.TEXT, icon: "User", isReadOnly: true },
      {
        name: "amountCents",
        label: "Amount",
        fieldType: FIELD_TYPES.CURRENCY,
        icon: "DollarSign",
        isReadOnly: true,
        config: { currencyCode: "CAD", isCents: true },
      },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        isReadOnly: true,
        config: {
          options: [
            { value: "Reconciled", label: "Reconciled", color: "green" },
            { value: "Has suggestion", label: "Has suggestion", color: "amber" },
            { value: "Unmatched", label: "Unmatched", color: "red" },
          ],
        },
      },
    ],
    defaultView: {
      name: "All transactions",
      // Newest first: a bank feed runs to hundreds of rows.
      sorts: [{ fieldName: "date", direction: "desc" }],
      columns: [
        { fieldName: "date", size: 130 },
        { fieldName: "description", size: 300 },
        { fieldName: "counterparty", size: 200 },
        { fieldName: "amountCents", size: 140 },
        { fieldName: "status", size: 150 },
      ],
    },
  },
  {
    // Wave counterparty transactions (vendor / customer detail page).
    // All columns are read-only — edits to category / account live
    // upstream in Wave. `accountName` is projected client-side from
    // the row's joined `account` / `accountResource` objects so we
    // don't need a RELATION field.
    nameSingular: "counterpartyTransaction",
    namePlural: "counterpartyTransactions",
    labelSingular: "Linked transaction",
    labelPlural: "Linked transactions",
    icon: "Database",
    iconColor: "green",
    routePath: "/app/financials",
    labelIdentifierFieldName: "description",
    fields: [
      { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, icon: "Calendar", isReadOnly: true },
      { name: "description", label: "Description", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isReadOnly: true, isSystem: true },
      { name: "externalId", label: "External ID", fieldType: FIELD_TYPES.TEXT, icon: "Hash", isReadOnly: true },
      { name: "accountName", label: "Account", fieldType: FIELD_TYPES.TEXT, icon: "Wallet", isReadOnly: true },
      { name: "category", label: "Category", fieldType: FIELD_TYPES.TEXT, icon: "Tag", isReadOnly: true },
      {
        name: "amountCents",
        label: "Amount",
        fieldType: FIELD_TYPES.CURRENCY,
        icon: "DollarSign",
        isReadOnly: true,
        config: { currencyCode: "CAD", isCents: true },
      },
    ],
    defaultView: {
      name: "All linked transactions",
      columns: [
        { fieldName: "date", size: 120 },
        { fieldName: "description", size: 280 },
        { fieldName: "accountName", size: 180 },
        { fieldName: "category", size: 160 },
        { fieldName: "amountCents", size: 140 },
      ],
    },
  },
  {
    // Wave account transactions (account detail page). Slightly
    // different shape from `counterpartyTransaction` — here the
    // `counterparty` is shown as a subtext next to the description
    // and `accountName` is static context (the parent account). Kept
    // as its own metadata entry so the default column order matches
    // what Ops looks at on the account page.
    nameSingular: "accountTransaction",
    namePlural: "accountTransactions",
    labelSingular: "Account transaction",
    labelPlural: "Account transactions",
    icon: "Database",
    iconColor: "green",
    routePath: "/app/financials",
    labelIdentifierFieldName: "description",
    fields: [
      { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, icon: "Calendar", isReadOnly: true },
      { name: "description", label: "Description", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isReadOnly: true, isSystem: true },
      { name: "counterparty", label: "Counterparty", fieldType: FIELD_TYPES.TEXT, icon: "User", isReadOnly: true },
      { name: "accountName", label: "Account", fieldType: FIELD_TYPES.TEXT, icon: "Wallet", isReadOnly: true },
      { name: "category", label: "Category", fieldType: FIELD_TYPES.TEXT, icon: "Tag", isReadOnly: true },
      {
        name: "amountCents",
        label: "Amount",
        fieldType: FIELD_TYPES.CURRENCY,
        icon: "DollarSign",
        isReadOnly: true,
        config: { currencyCode: "CAD", isCents: true },
      },
    ],
    defaultView: {
      name: "All account transactions",
      columns: [
        { fieldName: "date", size: 120 },
        { fieldName: "description", size: 280 },
        { fieldName: "accountName", size: 180 },
        { fieldName: "category", size: 160 },
        { fieldName: "amountCents", size: 140 },
      ],
    },
  },
  {
    // Organization history — profile facts. Editable label/value +
    // confidence + status selects. Source-document chips stay as a
    // renderCell escape hatch in the page.
    nameSingular: "profileFact",
    namePlural: "profileFacts",
    labelSingular: "Profile fact",
    labelPlural: "Profile facts",
    icon: "FileText",
    iconColor: "blue",
    routePath: "/app/org-history",
    labelIdentifierFieldName: "label",
    fields: [
      { name: "label", label: "Fact", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isSystem: true },
      { name: "value", label: "Value", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
      {
        name: "confidence",
        label: "Confidence",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Gauge",
        config: {
          options: [
            { value: "High", label: "High", color: "green" },
            { value: "Medium", label: "Medium", color: "blue" },
            { value: "Review", label: "Review", color: "amber" },
          ],
        },
      },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Draft", label: "Draft", color: "gray" },
            { value: "Verified", label: "Verified", color: "green" },
            { value: "NeedsReview", label: "Needs review", color: "amber" },
            { value: "Archived", label: "Archived", color: "red" },
          ],
        },
      },
      { name: "sourceIds", label: "Source documents", fieldType: FIELD_TYPES.ARRAY, icon: "Archive", isReadOnly: true },
    ],
    defaultView: {
      name: "All facts",
      columns: [
        { fieldName: "label", size: 220 },
        { fieldName: "value", size: 300 },
        { fieldName: "confidence", size: 140 },
        { fieldName: "status", size: 140 },
        { fieldName: "sourceIds", size: 260 },
      ],
    },
  },
  {
    nameSingular: "conflict",
    namePlural: "conflicts",
    labelSingular: "Conflict disclosure",
    labelPlural: "Conflicts of interest",
    icon: "AlertTriangle",
    iconColor: "red",
    routePath: "/app/conflicts",
    labelIdentifierFieldName: "contractOrMatter",
    fields: [
      { name: "director", label: "Director", fieldType: FIELD_TYPES.TEXT, icon: "User", isReadOnly: true },
      { name: "declaredAt", label: "Declared", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "contractOrMatter", label: "Contract / matter", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isSystem: true },
      { name: "natureOfInterest", label: "Nature of interest", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
      { name: "abstainedFromVote", label: "Abstained", fieldType: FIELD_TYPES.BOOLEAN, icon: "CheckCircle" },
      { name: "leftRoom", label: "Left room", fieldType: FIELD_TYPES.BOOLEAN, icon: "DoorOpen" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        isReadOnly: true,
        config: {
          options: [
            { value: "Open", label: "Open", color: "amber" },
            { value: "Resolved", label: "Resolved", color: "green" },
          ],
        },
      },
    ],
    defaultView: {
      name: "All disclosures",
      columns: [
        { fieldName: "director", size: 180 },
        { fieldName: "declaredAt", size: 120 },
        { fieldName: "contractOrMatter", size: 240 },
        { fieldName: "abstainedFromVote", size: 110 },
        { fieldName: "leftRoom", size: 110 },
        { fieldName: "status", size: 140 },
      ],
    },
  },
  {
    nameSingular: "memberProposal",
    namePlural: "memberProposals",
    labelSingular: "Member proposal",
    labelPlural: "Member proposals",
    icon: "Vote",
    iconColor: "purple",
    routePath: "/app/proposals",
    labelIdentifierFieldName: "title",
    fields: [
      { name: "title", label: "Title", fieldType: FIELD_TYPES.TEXT, icon: "Tag", isSystem: true },
      { name: "submittedByName", label: "Submitted by", fieldType: FIELD_TYPES.TEXT, icon: "User" },
      { name: "submittedAtISO", label: "Date", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "signatureCount", label: "Signatures", fieldType: FIELD_TYPES.NUMBER, icon: "PenLine" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        isReadOnly: true,
        config: {
          options: [
            { value: "Submitted", label: "Submitted", color: "amber" },
            { value: "MeetsThreshold", label: "Meets threshold", color: "green" },
            { value: "Included", label: "Included", color: "blue" },
            { value: "Rejected", label: "Rejected", color: "red" },
          ],
        },
      },
      { name: "includedInAgenda", label: "Agenda", fieldType: FIELD_TYPES.BOOLEAN, icon: "ListChecks", isReadOnly: true },
    ],
    defaultView: {
      name: "All proposals",
      columns: [
        { fieldName: "title", size: 260 },
        { fieldName: "submittedByName", size: 180 },
        { fieldName: "submittedAtISO", size: 120 },
        { fieldName: "signatureCount", size: 160 },
        { fieldName: "status", size: 150 },
        { fieldName: "includedInAgenda", size: 110 },
      ],
    },
  },
  {
    nameSingular: "employee",
    namePlural: "employees",
    labelSingular: "Employee",
    labelPlural: "Employees",
    icon: "Users",
    iconColor: "blue",
    routePath: "/app/employees",
    labelIdentifierFieldName: "name",
    fields: [
      { name: "name", label: "Name", fieldType: FIELD_TYPES.TEXT, icon: "User", isReadOnly: true },
      { name: "role", label: "Role", fieldType: FIELD_TYPES.TEXT, icon: "Briefcase" },
      {
        name: "employmentType",
        label: "Type",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "FullTime", label: "Full-time", color: "blue" },
            { value: "PartTime", label: "Part-time", color: "teal" },
            { value: "Casual", label: "Casual", color: "amber" },
            { value: "Contractor", label: "Contractor", color: "purple" },
          ],
        },
      },
      { name: "startDate", label: "Start", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "status", label: "Status", fieldType: FIELD_TYPES.TEXT, icon: "Activity", isReadOnly: true },
      // Annual salary in cents, so the column right-aligns, sorts and sums as
      // money. Hourly staff have no annual figure: the page renders their wage
      // with "/hr" and the numeric value stays empty rather than mixing units.
      {
        name: "compensation",
        label: "Compensation",
        description: "Annual salary. Hourly wages are shown per hour and are not included in totals.",
        fieldType: FIELD_TYPES.CURRENCY,
        icon: "DollarSign",
        isReadOnly: true,
        config: { currencyCode: "CAD", isCents: true },
      },
    ],
    defaultView: {
      name: "All employees",
      columns: [
        { fieldName: "name", size: 220 },
        { fieldName: "role", size: 180 },
        { fieldName: "employmentType", size: 130 },
        { fieldName: "startDate", size: 120 },
        { fieldName: "status", size: 130 },
        { fieldName: "compensation", size: 160 },
      ],
    },
  },
  {
    nameSingular: "donationReceipt",
    namePlural: "donationReceipts",
    labelSingular: "Donation receipt",
    labelPlural: "Donation receipts",
    icon: "Receipt",
    iconColor: "pink",
    routePath: "/app/receipts",
    labelIdentifierFieldName: "donorName",
    fields: [
      { name: "receiptNumber", label: "#", fieldType: FIELD_TYPES.TEXT, icon: "Hash", isReadOnly: true },
      { name: "donorName", label: "Donor", fieldType: FIELD_TYPES.TEXT, icon: "User", isSystem: true, isReadOnly: true },
      { name: "receivedOnISO", label: "Received", fieldType: FIELD_TYPES.DATE, icon: "Calendar", isReadOnly: true },
      { name: "amountCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, icon: "DollarSign", isReadOnly: true, config: { currencyCode: "CAD", isCents: true } },
      { name: "eligibleAmountCents", label: "Eligible", fieldType: FIELD_TYPES.CURRENCY, icon: "DollarSign", isReadOnly: true, config: { currencyCode: "CAD", isCents: true } },
      { name: "status", label: "Status", fieldType: FIELD_TYPES.TEXT, icon: "Activity", isReadOnly: true },
    ],
    defaultView: {
      name: "All receipts",
      columns: [
        { fieldName: "receiptNumber", size: 140 },
        { fieldName: "donorName", size: 220 },
        { fieldName: "receivedOnISO", size: 120 },
        { fieldName: "amountCents", size: 130 },
        { fieldName: "eligibleAmountCents", size: 130 },
        { fieldName: "status", size: 240 },
      ],
    },
  },
  {
    nameSingular: "inspection",
    namePlural: "inspections",
    labelSingular: "Records inspection",
    labelPlural: "Records inspections",
    icon: "Eye",
    iconColor: "gray",
    routePath: "/app/inspections",
    labelIdentifierFieldName: "inspectorName",
    fields: [
      { name: "inspectedAtISO", label: "Date", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "inspectorName", label: "Inspector", fieldType: FIELD_TYPES.TEXT, icon: "User", isSystem: true },
      { name: "inspectorType", label: "Type", fieldType: FIELD_TYPES.TEXT, icon: "Tag", isReadOnly: true },
      { name: "recordsRequested", label: "Records requested", fieldType: FIELD_TYPES.TEXT, icon: "FileText" },
      {
        name: "deliveryMethod",
        label: "Delivery",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Send",
        config: {
          options: [
            { value: "in-person", label: "In-person", color: "blue" },
            { value: "electronic", label: "Electronic", color: "teal" },
          ],
        },
      },
      { name: "feeCents", label: "Fee", fieldType: FIELD_TYPES.CURRENCY, icon: "DollarSign", isReadOnly: true, config: { currencyCode: "CAD", isCents: true } },
      { name: "copies", label: "Copies", fieldType: FIELD_TYPES.TEXT, icon: "Copy", isReadOnly: true },
    ],
    defaultView: {
      name: "All inspections",
      columns: [
        { fieldName: "inspectedAtISO", size: 120 },
        { fieldName: "inspectorName", size: 180 },
        { fieldName: "inspectorType", size: 100 },
        { fieldName: "recordsRequested", size: 240 },
        { fieldName: "deliveryMethod", size: 120 },
        { fieldName: "feeCents", size: 130 },
        { fieldName: "copies", size: 140 },
      ],
    },
  },
  {
    nameSingular: "writtenResolution",
    namePlural: "writtenResolutions",
    labelSingular: "Written resolution",
    labelPlural: "Written resolutions",
    icon: "PenLine",
    iconColor: "purple",
    routePath: "/app/written-resolutions",
    labelIdentifierFieldName: "title",
    fields: [
      { name: "title", label: "Title", fieldType: FIELD_TYPES.TEXT, icon: "Tag", isSystem: true },
      {
        name: "kind",
        label: "Kind",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "Ordinary", label: "Ordinary", color: "gray" },
            { value: "Special", label: "Special", color: "amber" },
          ],
        },
      },
      { name: "circulatedAtISO", label: "Circulated", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "signatureCount", label: "Signatures", fieldType: FIELD_TYPES.NUMBER, icon: "PenLine", isReadOnly: true },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        isReadOnly: true,
        config: {
          options: [
            { value: "Draft", label: "Draft", color: "gray" },
            { value: "Circulating", label: "Circulating", color: "amber" },
            { value: "Carried", label: "Carried", color: "green" },
            { value: "Failed", label: "Failed", color: "red" },
          ],
        },
      },
    ],
    defaultView: {
      name: "All written resolutions",
      columns: [
        { fieldName: "title", size: 280 },
        { fieldName: "kind", size: 120 },
        { fieldName: "circulatedAtISO", size: 120 },
        { fieldName: "signatureCount", size: 160 },
        { fieldName: "status", size: 130 },
      ],
    },
  },
  {
    nameSingular: "minuteBookItem",
    namePlural: "minuteBookItems",
    labelSingular: "Minute book record",
    labelPlural: "Minute book records",
    icon: "BookOpen",
    iconColor: "purple",
    routePath: "/app/minute-book",
    labelIdentifierFieldName: "title",
    fields: [
      { name: "title", label: "Record", fieldType: FIELD_TYPES.TEXT, icon: "BookOpen", isSystem: true },
      {
        name: "recordType",
        label: "Type",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "constitution", label: "Constitution", color: "purple" },
            { value: "bylaws", label: "Bylaws", color: "purple" },
            { value: "minutes", label: "Minutes", color: "blue" },
            { value: "resolution", label: "Resolution", color: "teal" },
            { value: "written_resolution", label: "Written resolution", color: "teal" },
            { value: "filing", label: "Filing", color: "amber" },
            { value: "policy", label: "Policy", color: "green" },
            { value: "ledger", label: "Ledger", color: "gray" },
            { value: "document", label: "Document", color: "blue" },
            { value: "package", label: "Package", color: "violet" },
            { value: "financial_statement", label: "Financial statement", color: "green" },
            { value: "workflow_package_document", label: "Workflow package document", color: "violet" },
            { value: "paper_minute_book_archive", label: "Paper minute-book archive", color: "gray" },
            { value: "minute_book_record", label: "Minute-book record", color: "blue" },
            { value: "imported_record", label: "Imported record", color: "gray" },
            { value: "other", label: "Other", color: "gray" },
          ],
        },
      },
      { name: "linkedSource", label: "Linked source", fieldType: FIELD_TYPES.TEXT, icon: "Link", isReadOnly: true },
      { name: "effectiveDate", label: "Effective", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Draft", label: "Draft", color: "gray" },
            { value: "Current", label: "Current", color: "green" },
            { value: "NeedsReview", label: "Needs review", color: "amber" },
            { value: "Archived", label: "Archived", color: "gray" },
            { value: "Superseded", label: "Superseded", color: "red" },
          ],
        },
      },
      { name: "archivedAtISO", label: "Archived", fieldType: FIELD_TYPES.DATE, icon: "Archive" },
      { name: "notes", label: "Notes", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
    ],
    defaultView: {
      name: "Record spine",
      columns: [
        { fieldName: "title", size: 280 },
        { fieldName: "linkedSource", size: 240 },
        { fieldName: "effectiveDate", size: 130 },
        { fieldName: "status", size: 140 },
      ],
    },
  },
  {
    nameSingular: "minute",
    namePlural: "minutes",
    labelSingular: "Minutes",
    labelPlural: "Minutes",
    icon: "FileText",
    iconColor: "turquoise",
    routePath: "/app/minutes",
    labelIdentifierFieldName: "meeting",
    fields: [
      { name: "meeting", label: "Meeting", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isReadOnly: true },
      { name: "heldAt", label: "Held", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "quorum", label: "Quorum", fieldType: FIELD_TYPES.TEXT, icon: "CheckCircle", isReadOnly: true },
      { name: "motionCount", label: "Motions", fieldType: FIELD_TYPES.NUMBER, icon: "Gavel", isReadOnly: true },
      { name: "actions", label: "Actions", fieldType: FIELD_TYPES.TEXT, icon: "ListTodo", isReadOnly: true },
      { name: "approved", label: "Approved", fieldType: FIELD_TYPES.TEXT, icon: "ClipboardCheck", isReadOnly: true },
    ],
    defaultView: {
      name: "All minutes",
      columns: [
        { fieldName: "meeting", size: 280 },
        { fieldName: "heldAt", size: 120 },
        { fieldName: "quorum", size: 110 },
        { fieldName: "motionCount", size: 100 },
        { fieldName: "actions", size: 130 },
        { fieldName: "approved", size: 130 },
      ],
    },
  },
  {
    nameSingular: "meeting",
    namePlural: "meetings",
    labelSingular: "Meeting",
    labelPlural: "Meetings",
    icon: "Calendar",
    iconColor: "orange",
    routePath: "/app/meetings",
    labelIdentifierFieldName: "title",
    fields: [
      { name: "title", label: "Title", fieldType: FIELD_TYPES.TEXT, icon: "Calendar", isSystem: true },
      {
        name: "type",
        label: "Type",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "Board", label: "Board", color: "blue" },
            { value: "Committee", label: "Committee", color: "teal" },
            { value: "AGM", label: "AGM", color: "purple" },
            { value: "SGM", label: "SGM", color: "amber" },
          ],
        },
      },
      { name: "scheduledAt", label: "When", fieldType: FIELD_TYPES.DATE_TIME, icon: "Clock" },
      { name: "location", label: "Location", fieldType: FIELD_TYPES.TEXT, icon: "MapPin" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Scheduled", label: "Scheduled", color: "blue" },
            { value: "Held", label: "Held", color: "green" },
            { value: "HeldMinutesMissing", label: "Held — minutes missing", color: "amber" },
            { value: "Cancelled", label: "Cancelled", color: "gray" },
            { value: "Draft", label: "Draft (source)", color: "purple" },
          ],
        },
      },
      { name: "minutes", label: "Minutes", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isReadOnly: true },
      // Review-at-scale columns (ui-meetings F24). Derived on the page from the
      // meeting row and the light minutes summaries; read-only in the table.
      { name: "body", label: "Body", fieldType: FIELD_TYPES.TEXT, icon: "Users", isReadOnly: true },
      {
        name: "sourceReviewStatus",
        label: "Source review",
        fieldType: FIELD_TYPES.SELECT,
        icon: "ClipboardCheck",
        isReadOnly: true,
        config: {
          options: [
            { value: "imported_needs_review", label: "Needs review", color: "amber" },
            { value: "source_reviewed", label: "Reviewed", color: "green" },
            { value: "rejected", label: "Rejected", color: "red" },
            { value: "not_applicable", label: "Not imported", color: "gray" },
          ],
        },
      },
      { name: "motionCount", label: "Motions", fieldType: FIELD_TYPES.NUMBER, icon: "Gavel", isReadOnly: true },
      { name: "presentCount", label: "Present", fieldType: FIELD_TYPES.NUMBER, icon: "Users", isReadOnly: true },
      {
        name: "datePrecision",
        label: "Date precision",
        fieldType: FIELD_TYPES.SELECT,
        icon: "CalendarClock",
        isReadOnly: true,
        config: {
          options: [
            { value: "date", label: "Date only", color: "gray" },
            { value: "datetime", label: "Date and time", color: "blue" },
          ],
        },
      },
      { name: "duplicateCount", label: "Same-day duplicates", fieldType: FIELD_TYPES.NUMBER, icon: "Copy", isReadOnly: true },
      // Derived on the page: held, but no minutes started.
      { name: "minutesMissing", label: "Minutes missing", fieldType: FIELD_TYPES.BOOLEAN, icon: "FileText", isReadOnly: true },
    ],
    defaultView: {
      name: "All meetings",
      columns: [
        { fieldName: "title", size: 240 },
        { fieldName: "type", size: 120 },
        { fieldName: "scheduledAt", size: 210 },
        { fieldName: "location", size: 180 },
        { fieldName: "status", size: 120 },
        { fieldName: "minutes", size: 110 },
        { fieldName: "sourceReviewStatus", size: 130 },
        { fieldName: "motionCount", size: 90 },
      ],
    },
    // Review queues are ordinary filtered views, so they can be tweaked,
    // cleared or saved like any other table filter.
    extraViews: [
      {
        name: "Needs source review",
        filters: [{ fieldName: "sourceReviewStatus", operator: "in", value: ["imported_needs_review"] }],
      },
      {
        name: "Held, no minutes",
        filters: [{ fieldName: "minutesMissing", operator: "isTrue", value: true }],
      },
      {
        name: "Same-day duplicates",
        filters: [{ fieldName: "duplicateCount", operator: "gt", value: 0 }],
      },
      {
        name: "Board",
        type: "kanban",
        kanbanFieldName: "status",
        columns: [
          { fieldName: "title", size: 240 },
          { fieldName: "status", size: 120 },
          { fieldName: "type", size: 120 },
          { fieldName: "scheduledAt", size: 180 },
          { fieldName: "location", size: 180 },
        ],
      },
    ],
  },
  {
    nameSingular: "meetingTemplate",
    namePlural: "meetingTemplates",
    labelSingular: "Meeting template",
    labelPlural: "Meeting templates",
    icon: "BookOpen",
    iconColor: "orange",
    routePath: "/app/meeting-templates",
    labelIdentifierFieldName: "name",
    fields: [
      { name: "name", label: "Name", fieldType: FIELD_TYPES.TEXT, icon: "BookOpen", isReadOnly: true, isSystem: true },
      {
        name: "meetingType",
        label: "Meeting type",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        isReadOnly: true,
        config: {
          options: [
            { value: "Board", label: "Board", color: "blue" },
            { value: "Committee", label: "Committee", color: "teal" },
            { value: "AGM", label: "AGM", color: "purple" },
            { value: "SGM", label: "SGM", color: "amber" },
            { value: "Other", label: "Other", color: "gray" },
          ],
        },
      },
      { name: "isDefault", label: "Default", fieldType: FIELD_TYPES.BOOLEAN, icon: "Star", isReadOnly: true },
      { name: "itemCount", label: "Agenda items", fieldType: FIELD_TYPES.NUMBER, icon: "List", isReadOnly: true },
      { name: "updatedAtISO", label: "Updated", fieldType: FIELD_TYPES.DATE_TIME, icon: "Clock", isReadOnly: true },
    ],
    defaultView: {
      name: "All meeting templates",
      openRecordIn: "page",
      columns: [
        { fieldName: "name", size: 280 },
        { fieldName: "meetingType", size: 140 },
        { fieldName: "isDefault", size: 120 },
        { fieldName: "itemCount", size: 130 },
        { fieldName: "updatedAtISO", size: 180 },
      ],
    },
  },
  {
    nameSingular: "committee",
    namePlural: "committees",
    labelSingular: "Committee",
    labelPlural: "Committees",
    icon: "Users",
    iconColor: "pink",
    routePath: "/app/committees",
    labelIdentifierFieldName: "name",
    fields: [
      { name: "name", label: "Committee", fieldType: FIELD_TYPES.TEXT, icon: "Users", isReadOnly: true, isSystem: true },
      { name: "mission", label: "Mission", fieldType: FIELD_TYPES.TEXT, icon: "Target", isReadOnly: true },
      { name: "description", label: "Description", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isReadOnly: true },
      {
        name: "cadence",
        label: "Cadence",
        fieldType: FIELD_TYPES.SELECT,
        icon: "RefreshCw",
        isReadOnly: true,
        config: {
          options: [
            { value: "Weekly", label: "Weekly", color: "blue" },
            { value: "Biweekly", label: "Biweekly", color: "teal" },
            { value: "Monthly", label: "Monthly", color: "purple" },
            { value: "Quarterly", label: "Quarterly", color: "amber" },
            { value: "Ad-hoc", label: "Ad-hoc", color: "gray" },
            { value: "Unknown", label: "Not set", color: "gray" },
          ],
        },
      },
      { name: "cadenceNotes", label: "Cadence notes", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote", isReadOnly: true },
      { name: "nextMeetingAt", label: "Next meeting", fieldType: FIELD_TYPES.DATE_TIME, icon: "CalendarClock", isReadOnly: true },
      { name: "color", label: "Color", fieldType: FIELD_TYPES.TEXT, icon: "Palette", isReadOnly: true },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        isReadOnly: true,
        config: {
          options: [
            { value: "Active", label: "Active", color: "green" },
            { value: "Inactive", label: "Inactive", color: "gray" },
            { value: "NeedsReview", label: "Needs review", color: "amber" },
          ],
        },
      },
      { name: "memberCount", label: "Members", fieldType: FIELD_TYPES.NUMBER, icon: "Users", isReadOnly: true },
      { name: "goalCount", label: "Goals", fieldType: FIELD_TYPES.NUMBER, icon: "Target", isReadOnly: true },
      { name: "openTaskCount", label: "Open tasks", fieldType: FIELD_TYPES.NUMBER, icon: "ListTodo", isReadOnly: true },
    ],
    defaultView: {
      name: "All committees",
      columns: [
        { fieldName: "name", size: 260 },
        { fieldName: "status", size: 120 },
        { fieldName: "cadence", size: 130 },
        { fieldName: "nextMeetingAt", size: 220 },
        { fieldName: "memberCount", size: 110 },
        { fieldName: "goalCount", size: 90 },
        { fieldName: "openTaskCount", size: 110 },
      ],
    },
    extraViews: [
      {
        name: "Board",
        type: "kanban",
        kanbanFieldName: "status",
        columns: [
          { fieldName: "name", size: 260 },
          { fieldName: "status", size: 120 },
          { fieldName: "cadence", size: 130 },
          { fieldName: "nextMeetingAt", size: 220 },
          { fieldName: "memberCount", size: 110 },
        ],
      },
    ],
  },
  {
    nameSingular: "insurancePolicy",
    namePlural: "insurancePolicies",
    labelSingular: "Insurance policy",
    labelPlural: "Insurance policies",
    icon: "Shield",
    iconColor: "green",
    routePath: "/app/insurance",
    labelIdentifierFieldName: "insurer",
    fields: [
      {
        name: "kind",
        label: "Kind",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "DirectorsOfficers", label: "Directors & Officers", color: "purple" },
            { value: "GeneralLiability", label: "General Liability", color: "blue" },
            { value: "PropertyCasualty", label: "Property & Casualty", color: "teal" },
            { value: "CyberLiability", label: "Cyber Liability", color: "amber" },
            { value: "Other", label: "Other", color: "gray" },
          ],
        },
      },
      { name: "insurer", label: "Insurer", fieldType: FIELD_TYPES.TEXT, icon: "Shield", isSystem: true },
      { name: "policyNumber", label: "Policy #", fieldType: FIELD_TYPES.TEXT, icon: "Hash" },
      { name: "coverageCents", label: "Coverage", fieldType: FIELD_TYPES.CURRENCY, icon: "DollarSign", isReadOnly: true, config: { currencyCode: "CAD", isCents: true } },
      { name: "premiumCents", label: "Premium", fieldType: FIELD_TYPES.CURRENCY, icon: "DollarSign", isReadOnly: true, config: { currencyCode: "CAD", isCents: true } },
      { name: "period", label: "Coverage dates", fieldType: FIELD_TYPES.TEXT, icon: "Calendar", isReadOnly: true },
      { name: "renewalDate", label: "Renewal", fieldType: FIELD_TYPES.DATE, icon: "Clock", isReadOnly: true },
    ],
    defaultView: {
      name: "Insurance policies",
      columns: [
        { fieldName: "kind", size: 160 },
        { fieldName: "insurer", size: 260 },
        { fieldName: "policyNumber", size: 140 },
        { fieldName: "coverageCents", size: 130 },
        { fieldName: "premiumCents", size: 130 },
        { fieldName: "period", size: 200 },
        { fieldName: "renewalDate", size: 150 },
      ],
    },
  },
  {
    nameSingular: "serviceProvider",
    namePlural: "serviceProviders",
    labelSingular: "Service provider",
    labelPlural: "Service providers",
    icon: "Briefcase",
    iconColor: "purple",
    routePath: "/app/service-providers",
    labelIdentifierFieldName: "firmName",
    fields: [
      { name: "firmName", label: "Firm", fieldType: FIELD_TYPES.TEXT, icon: "Building", isSystem: true },
      {
        name: "function",
        label: "Role",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Briefcase",
        config: {
          options: [
            { value: "lawyer", label: "Lawyer", color: "purple" },
            { value: "accountant", label: "Accountant", color: "green" },
            { value: "banker", label: "Banker", color: "blue" },
            { value: "transfer_agent", label: "Transfer agent", color: "teal" },
            { value: "auditor", label: "Auditor", color: "amber" },
            { value: "registered_agent", label: "Registered agent", color: "pink" },
            { value: "other", label: "Other", color: "gray" },
          ],
        },
      },
      { name: "contactName", label: "Contact", fieldType: FIELD_TYPES.TEXT, icon: "User" },
      { name: "firmLocation", label: "Location", fieldType: FIELD_TYPES.TEXT, icon: "MapPin" },
      { name: "appointedOn", label: "Appointed", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "removedOn", label: "Removed", fieldType: FIELD_TYPES.DATE, icon: "LogOut" },
      {
        // Derived on the page from removedOn and today's date.
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        isReadOnly: true,
        config: {
          options: [
            { value: "active", label: "Active", color: "green" },
            { value: "former", label: "Former", color: "gray" },
          ],
        },
      },
    ],
    defaultView: {
      name: "All providers",
      columns: [
        { fieldName: "firmName", size: 240 },
        { fieldName: "function", size: 150 },
        { fieldName: "contactName", size: 200 },
        { fieldName: "status", size: 110 },
        { fieldName: "appointedOn", size: 140 },
        { fieldName: "removedOn", size: 140 },
        { fieldName: "firmLocation", size: 180 },
      ],
    },
    extraViews: [
      {
        name: "Active providers",
        filters: [{ fieldName: "status", operator: "in", value: ["active"] }],
      },
    ],
  },
  {
    nameSingular: "volunteerApplication",
    namePlural: "volunteerApplications",
    labelSingular: "Volunteer application",
    labelPlural: "Volunteer applications",
    icon: "UserPlus",
    iconColor: "pink",
    routePath: "/app/volunteers",
    labelIdentifierFieldName: "applicant",
    fields: [
      { name: "applicant", label: "Applicant", fieldType: FIELD_TYPES.TEXT, icon: "UserPlus", isSystem: true },
      { name: "roleWanted", label: "Role", fieldType: FIELD_TYPES.TEXT, icon: "Briefcase" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Submitted", label: "Submitted", color: "amber" },
            { value: "Reviewing", label: "Reviewing", color: "blue" },
            { value: "Approved", label: "Approved", color: "green" },
            { value: "Declined", label: "Declined", color: "red" },
            { value: "Converted", label: "Converted", color: "teal" },
          ],
        },
      },
      {
        name: "source",
        label: "Source",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "public", label: "public", color: "blue" },
            { value: "portal", label: "portal", color: "teal" },
            { value: "admin", label: "admin", color: "gray" },
          ],
        },
      },
      { name: "submittedAtISO", label: "Submitted", fieldType: FIELD_TYPES.DATE, icon: "Clock", isReadOnly: true },
    ],
    defaultView: {
      name: "Applications",
      columns: [
        { fieldName: "applicant", size: 260 },
        { fieldName: "roleWanted", size: 180 },
        { fieldName: "status", size: 130 },
        { fieldName: "source", size: 120 },
        { fieldName: "submittedAtISO", size: 150 },
      ],
    },
  },
  {
    nameSingular: "volunteer",
    namePlural: "volunteers",
    labelSingular: "Volunteer",
    labelPlural: "Volunteers",
    icon: "HandHeart",
    iconColor: "pink",
    routePath: "/app/volunteers",
    labelIdentifierFieldName: "name",
    fields: [
      { name: "name", label: "Volunteer", fieldType: FIELD_TYPES.TEXT, icon: "HandHeart", isSystem: true },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Prospect", label: "Prospect", color: "gray" },
            { value: "Applied", label: "Applied", color: "amber" },
            { value: "Active", label: "Active", color: "green" },
            { value: "Paused", label: "Paused", color: "blue" },
            { value: "Inactive", label: "Inactive", color: "gray" },
            { value: "Declined", label: "Declined", color: "red" },
          ],
        },
      },
      { name: "committee", label: "Committee", fieldType: FIELD_TYPES.TEXT, icon: "Users", isReadOnly: true },
      {
        name: "trainingStatus",
        label: "Training",
        fieldType: FIELD_TYPES.SELECT,
        icon: "GraduationCap",
        config: {
          options: [
            { value: "Pending", label: "Pending", color: "amber" },
            { value: "InProgress", label: "InProgress", color: "blue" },
            { value: "Complete", label: "Complete", color: "green" },
          ],
        },
      },
      { name: "screeningRequired", label: "Screening", fieldType: FIELD_TYPES.BOOLEAN, icon: "ShieldCheck" },
      { name: "renewalDueAtISO", label: "Renewal due", fieldType: FIELD_TYPES.DATE, icon: "Clock" },
    ],
    defaultView: {
      name: "Volunteer roster",
      columns: [
        { fieldName: "name", size: 240 },
        { fieldName: "status", size: 120 },
        { fieldName: "committee", size: 180 },
        { fieldName: "trainingStatus", size: 130 },
        { fieldName: "screeningRequired", size: 140 },
        { fieldName: "renewalDueAtISO", size: 150 },
      ],
    },
  },
  {
    nameSingular: "volunteerScreening",
    namePlural: "volunteerScreenings",
    labelSingular: "Screening check",
    labelPlural: "Screening checks",
    icon: "ShieldCheck",
    iconColor: "green",
    routePath: "/app/volunteers",
    labelIdentifierFieldName: "volunteerName",
    fields: [
      { name: "volunteerName", label: "Volunteer", fieldType: FIELD_TYPES.TEXT, icon: "HandHeart", isSystem: true },
      {
        name: "kind",
        label: "Check",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "CriminalRecordCheck", label: "CriminalRecordCheck", color: "purple" },
            { value: "ReferenceCheck", label: "ReferenceCheck", color: "blue" },
            { value: "Orientation", label: "Orientation", color: "teal" },
            { value: "PolicyAttestation", label: "PolicyAttestation", color: "amber" },
            { value: "Training", label: "Training", color: "gray" },
          ],
        },
      },
      { name: "provider", label: "Provider", fieldType: FIELD_TYPES.TEXT, icon: "Building" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "needed", label: "needed", color: "amber" },
            { value: "requested", label: "requested", color: "blue" },
            { value: "clear", label: "clear", color: "green" },
            { value: "failed", label: "failed", color: "red" },
            { value: "expired", label: "expired", color: "red" },
            { value: "waived", label: "waived", color: "gray" },
          ],
        },
      },
      { name: "requestedAtISO", label: "Requested", fieldType: FIELD_TYPES.DATE, icon: "Clock", isReadOnly: true },
      { name: "expiresAtISO", label: "Expires", fieldType: FIELD_TYPES.DATE, icon: "Clock", isReadOnly: true },
    ],
    defaultView: {
      name: "Screening checks",
      columns: [
        { fieldName: "volunteerName", size: 220 },
        { fieldName: "kind", size: 180 },
        { fieldName: "provider", size: 130 },
        { fieldName: "status", size: 120 },
        { fieldName: "requestedAtISO", size: 140 },
        { fieldName: "expiresAtISO", size: 140 },
      ],
    },
  },
  {
    nameSingular: "commitment",
    namePlural: "commitments",
    labelSingular: "Commitment",
    labelPlural: "Commitments",
    icon: "ClipboardList",
    iconColor: "blue",
    routePath: "/app/commitments",
    labelIdentifierFieldName: "title",
    fields: [
      { name: "title", label: "Requirement", fieldType: FIELD_TYPES.TEXT, icon: "ClipboardList", isSystem: true },
      {
        name: "category",
        label: "Category",
        fieldType: FIELD_TYPES.SELECT,
        icon: "FileText",
        config: {
          options: [
            { value: "Contract", label: "Contract", color: "blue" },
            { value: "Grant", label: "Grant", color: "green" },
            { value: "Facility", label: "Facility", color: "teal" },
            { value: "Governance", label: "Governance", color: "purple" },
            { value: "Privacy", label: "Privacy", color: "amber" },
            { value: "Funding", label: "Funding", color: "pink" },
            { value: "Other", label: "Other", color: "gray" },
          ],
        },
      },
      { name: "source", label: "Source", fieldType: FIELD_TYPES.TEXT, icon: "Link", isReadOnly: true },
      {
        name: "reviewStatus",
        label: "Review",
        fieldType: FIELD_TYPES.SELECT,
        icon: "AlertTriangle",
        config: {
          options: [
            { value: "NeedsReview", label: "Needs review", color: "amber" },
            { value: "Verified", label: "Verified", color: "green" },
            { value: "Rejected", label: "Rejected", color: "red" },
          ],
        },
      },
      {
        name: "cadence",
        label: "Cadence",
        fieldType: FIELD_TYPES.SELECT,
        icon: "CalendarClock",
        config: {
          options: [
            { value: "Once", label: "Once", color: "gray" },
            { value: "Monthly", label: "Monthly", color: "blue" },
            { value: "Quarterly", label: "Quarterly", color: "teal" },
            { value: "Annual", label: "Annual", color: "green" },
            { value: "Every 2 years", label: "Every 2 years", color: "purple" },
            { value: "Custom", label: "Custom", color: "amber" },
          ],
        },
      },
      { name: "nextDueDate", label: "Next due", fieldType: FIELD_TYPES.DATE, icon: "CalendarClock" },
      { name: "lastCompletedAtISO", label: "Last done", fieldType: FIELD_TYPES.DATE, icon: "CheckCircle2", isReadOnly: true },
      { name: "tasks", label: "Tasks", fieldType: FIELD_TYPES.TEXT, icon: "ListTodo", isReadOnly: true },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "CheckCircle2",
        config: {
          options: [
            { value: "Active", label: "Active", color: "green" },
            { value: "Watching", label: "Watching", color: "blue" },
            { value: "Paused", label: "Paused", color: "amber" },
            { value: "Closed", label: "Closed", color: "gray" },
          ],
        },
      },
    ],
    defaultView: {
      name: "All commitments",
      columns: [
        { fieldName: "title", size: 320 },
        { fieldName: "category", size: 130 },
        { fieldName: "source", size: 180 },
        { fieldName: "reviewStatus", size: 140 },
        { fieldName: "cadence", size: 120 },
        { fieldName: "nextDueDate", size: 150 },
        { fieldName: "lastCompletedAtISO", size: 150 },
        { fieldName: "tasks", size: 160 },
        { fieldName: "status", size: 110 },
      ],
    },
  },
  {
    nameSingular: "agreement",
    namePlural: "agreements",
    labelSingular: "Agreement",
    labelPlural: "Agreements",
    icon: "FileText",
    iconColor: "teal",
    routePath: "/app/agreements",
    labelIdentifierFieldName: "title",
    fields: [
      { name: "title", label: "Agreement", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isSystem: true },
      { name: "counterparty", label: "Counterparty", fieldType: FIELD_TYPES.TEXT, icon: "Users", isReadOnly: true },
      {
        name: "kind",
        label: "Kind",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "service", label: "Service", color: "blue" },
            { value: "funding", label: "Funding", color: "green" },
            { value: "lease", label: "Lease", color: "teal" },
            { value: "consulting", label: "Consulting", color: "purple" },
            { value: "MOU", label: "MOU", color: "amber" },
            { value: "partnership", label: "Partnership", color: "pink" },
            { value: "employment", label: "Employment", color: "blue" },
            { value: "licence", label: "Licence", color: "purple" },
            { value: "data_sharing", label: "Data sharing", color: "amber" },
            { value: "other", label: "Other", color: "gray" },
          ],
        },
      },
      {
        name: "effectiveStatus",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "CheckCircle2",
        isReadOnly: true,
        config: {
          options: [
            { value: "draft", label: "Draft", color: "gray" },
            { value: "negotiating", label: "Negotiating", color: "blue" },
            { value: "active", label: "Active", color: "green" },
            { value: "expired", label: "Expired", color: "amber" },
            { value: "terminated", label: "Terminated", color: "red" },
            { value: "superseded", label: "Superseded", color: "purple" },
            { value: "unknown", label: "Unknown", color: "gray" },
          ],
        },
      },
      { name: "term", label: "Term", fieldType: FIELD_TYPES.TEXT, icon: "CalendarClock", isReadOnly: true },
      { name: "valueCents", label: "Value", fieldType: FIELD_TYPES.CURRENCY, icon: "DollarSign", isReadOnly: true, config: { isCents: true, currencyField: "currency" } },
      { name: "renewalDue", label: "Renewal due", fieldType: FIELD_TYPES.DATE, icon: "CalendarClock", isReadOnly: true },
      { name: "signing", label: "Signing authority", fieldType: FIELD_TYPES.TEXT, icon: "ShieldAlert", isReadOnly: true },
      {
        name: "reviewStatus",
        label: "Review",
        fieldType: FIELD_TYPES.SELECT,
        icon: "AlertTriangle",
        isReadOnly: true,
        config: {
          options: [
            { value: "NeedsReview", label: "Needs review", color: "amber" },
            { value: "Verified", label: "Verified", color: "green" },
            { value: "Rejected", label: "Rejected", color: "red" },
          ],
        },
      },
      { name: "effectiveDate", label: "Effective", fieldType: FIELD_TYPES.DATE, icon: "CalendarClock", isReadOnly: true },
      { name: "endDate", label: "Ends", fieldType: FIELD_TYPES.DATE, icon: "CalendarClock", isReadOnly: true },
    ],
    defaultView: {
      name: "All agreements",
      columns: [
        { fieldName: "title", size: 300 },
        { fieldName: "effectiveStatus", size: 120 },
        { fieldName: "counterparty", size: 200 },
        { fieldName: "kind", size: 120 },
        { fieldName: "term", size: 200 },
        { fieldName: "valueCents", size: 120 },
        { fieldName: "renewalDue", size: 140 },
        { fieldName: "signing", size: 180 },
        { fieldName: "reviewStatus", size: 130 },
      ],
    },
    extraViews: [
      {
        name: "Active agreements",
        filters: [{ fieldName: "effectiveStatus", operator: "in", value: ["active", "negotiating"] }],
      },
      {
        name: "Needs review",
        filters: [{ fieldName: "reviewStatus", operator: "eq", value: "NeedsReview" }],
      },
    ],
  },
  {
    nameSingular: "asset",
    namePlural: "assets",
    labelSingular: "Asset",
    labelPlural: "Assets",
    icon: "Package",
    iconColor: "amber",
    routePath: "/app/assets",
    labelIdentifierFieldName: "name",
    fields: [
      { name: "assetTag", label: "Tag", fieldType: FIELD_TYPES.TEXT, icon: "QrCode" },
      { name: "name", label: "Asset", fieldType: FIELD_TYPES.TEXT, icon: "Package", isSystem: true },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "PackageCheck",
        config: {
          options: [
            { value: "Available", label: "Available", color: "green" },
            { value: "Checked out", label: "Checked out", color: "blue" },
            { value: "In maintenance", label: "In maintenance", color: "amber" },
            { value: "Needs review", label: "Needs review", color: "amber" },
            { value: "Disposed", label: "Disposed", color: "gray" },
            { value: "Lost", label: "Lost", color: "red" },
          ],
        },
      },
      { name: "custodian", label: "Custody", fieldType: FIELD_TYPES.TEXT, icon: "User", isReadOnly: true },
      { name: "location", label: "Location", fieldType: FIELD_TYPES.TEXT, icon: "MapPin" },
      { name: "quantityOnHand", label: "On hand", fieldType: FIELD_TYPES.NUMBER, icon: "Hash", isReadOnly: true },
      { name: "value", label: "Value", fieldType: FIELD_TYPES.CURRENCY, icon: "DollarSign", isReadOnly: true, config: { currencyCode: "CAD", isCents: true } },
      { name: "nextMaintenanceDate", label: "Maintenance", fieldType: FIELD_TYPES.DATE, icon: "Wrench", isReadOnly: true },
      { name: "purchaseEvidence", label: "Purchase evidence", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isReadOnly: true },
      { name: "category", label: "Category", fieldType: FIELD_TYPES.TEXT, icon: "Tag", isReadOnly: true },
      { name: "needsAttention", label: "Needs attention", fieldType: FIELD_TYPES.BOOLEAN, icon: "AlertTriangle", isReadOnly: true, config: { trueLabel: "Needs attention", falseLabel: "OK" } },
    ],
    defaultView: {
      name: "All inventory",
      columns: [
        { fieldName: "assetTag", size: 130 },
        { fieldName: "name", size: 260 },
        { fieldName: "status", size: 140 },
        { fieldName: "custodian", size: 180 },
        { fieldName: "location", size: 150 },
        { fieldName: "quantityOnHand", size: 110 },
        { fieldName: "value", size: 120 },
        { fieldName: "nextMaintenanceDate", size: 150 },
        { fieldName: "purchaseEvidence", size: 170 },
      ],
    },
    extraViews: [
      {
        name: "Board",
        type: "kanban",
        kanbanFieldName: "status",
        columns: [
          { fieldName: "name", size: 260 },
          { fieldName: "status", size: 140 },
          { fieldName: "assetTag", size: 130 },
          { fieldName: "custodian", size: 180 },
          { fieldName: "location", size: 150 },
        ],
      },
      { name: "Needs attention", filters: [{ fieldName: "needsAttention", operator: "isTrue", value: true }] },
      { name: "Disposed", filters: [{ fieldName: "status", operator: "eq", value: "Disposed" }] },
    ],
  },
  {
    nameSingular: "document",
    namePlural: "documents",
    labelSingular: "Document",
    labelPlural: "Documents",
    icon: "FolderOpen",
    iconColor: "gray",
    routePath: "/app/documents",
    labelIdentifierFieldName: "title",
    fields: [
      { name: "title", label: "Title", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isSystem: true },
      {
        name: "category",
        label: "Category",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "Constitution", label: "Constitution", color: "purple" },
            { value: "Bylaws", label: "Bylaws", color: "purple" },
            { value: "Minutes", label: "Minutes", color: "green" },
            { value: "FinancialStatement", label: "Financial Statement", color: "amber" },
            { value: "Policy", label: "Policy", color: "blue" },
            { value: "Filing", label: "Filing", color: "teal" },
            { value: "Agreement", label: "Agreement", color: "amber" },
            { value: "Library", label: "Library", color: "teal" },
            { value: "WorkflowGenerated", label: "Workflow Generated", color: "purple" },
            { value: "Other", label: "Other", color: "gray" },
          ],
        },
      },
      { name: "createdAtISO", label: "Added", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "retentionYears", label: "Retention", fieldType: FIELD_TYPES.NUMBER, icon: "Clock" },
      { name: "tags", label: "Tags", fieldType: FIELD_TYPES.ARRAY, icon: "Tag", isReadOnly: true },
      { name: "flagged", label: "Flags", fieldType: FIELD_TYPES.TEXT, icon: "Flag", isReadOnly: true },
      // Derived by documents:browse (findings D-12, D-14, D-15).
      {
        name: "reviewStatus",
        label: "Review status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "CheckCircle2",
        isReadOnly: true,
        config: {
          options: [
            { value: "none", label: "Not reviewed", color: "gray" },
            { value: "needs_review", label: "Needs review", color: "amber" },
            { value: "in_review", label: "In review", color: "blue" },
            { value: "needs_signature", label: "Needs signature", color: "amber" },
            { value: "approved", label: "Approved", color: "green" },
            { value: "blocked", label: "Blocked", color: "red" },
          ],
        },
      },
      { name: "sourceDate", label: "Source date", fieldType: FIELD_TYPES.TEXT, icon: "CalendarClock", isReadOnly: true },
      { name: "sourceSystemLabel", label: "Source", fieldType: FIELD_TYPES.TEXT, icon: "Link", isReadOnly: true },
      {
        name: "sourceVersionStatus",
        label: "Version",
        fieldType: FIELD_TYPES.SELECT,
        icon: "History",
        isReadOnly: true,
        config: {
          options: [
            { value: "draft", label: "Draft", color: "gray" },
            { value: "revised", label: "Revised", color: "amber" },
            { value: "final", label: "Final", color: "blue" },
            { value: "approved", label: "Approved", color: "green" },
            { value: "signed", label: "Signed", color: "purple" },
          ],
        },
      },
      { name: "linkedRecordCount", label: "Linked records", fieldType: FIELD_TYPES.NUMBER, icon: "Link", isReadOnly: true },
    ],
    defaultView: {
      name: "All documents",
      columns: [
        { fieldName: "title", size: 300 },
        { fieldName: "category", size: 160 },
        { fieldName: "reviewStatus", size: 140 },
        { fieldName: "sourceDate", size: 120 },
        { fieldName: "sourceSystemLabel", size: 130 },
        { fieldName: "sourceVersionStatus", size: 110 },
        { fieldName: "linkedRecordCount", size: 120 },
        { fieldName: "createdAtISO", size: 120 },
        { fieldName: "retentionYears", size: 110 },
        { fieldName: "tags", size: 220 },
        { fieldName: "flagged", size: 100 },
      ],
    },
    // Triage columns first (finding D-15). Existing workspaces keep their
    // "All documents" column order; this view gives them the review layout.
    extraViews: [
      {
        name: "Review and provenance",
        columns: [
          { fieldName: "title", size: 320 },
          { fieldName: "reviewStatus", size: 140 },
          { fieldName: "category", size: 170 },
          { fieldName: "sourceDate", size: 120 },
          { fieldName: "sourceSystemLabel", size: 130 },
          { fieldName: "sourceVersionStatus", size: 110 },
          { fieldName: "linkedRecordCount", size: 120 },
          { fieldName: "tags", size: 200 },
        ],
      },
    ],
  },
  {
    nameSingular: "financialTransaction",
    namePlural: "financialTransactions",
    labelSingular: "Transaction",
    labelPlural: "Transactions",
    icon: "PiggyBank",
    iconColor: "green",
    routePath: "/app/financials",
    labelIdentifierFieldName: "description",
    fields: [
      { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, icon: "Calendar" },
      { name: "description", label: "Description", fieldType: FIELD_TYPES.TEXT, icon: "FileText", isSystem: true },
      { name: "account", label: "Account", fieldType: FIELD_TYPES.TEXT, icon: "Landmark", isReadOnly: true },
      { name: "category", label: "Category", fieldType: FIELD_TYPES.TEXT, icon: "Tag" },
      { name: "amountCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, icon: "DollarSign", config: { currencyCode: "CAD", isCents: true } },
      { name: "items", label: "Purchase links", fieldType: FIELD_TYPES.TEXT, icon: "Link", isReadOnly: true },
      { name: "counterparty", label: "To / from", fieldType: FIELD_TYPES.TEXT, icon: "Building2", isReadOnly: true },
      { name: "method", label: "Method", fieldType: FIELD_TYPES.TEXT, icon: "CreditCard", isReadOnly: true },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        isReadOnly: true,
        config: {
          options: [
            { value: "posted", label: "Posted", color: "gray" },
            { value: "pending", label: "Pending", color: "amber" },
          ],
        },
      },
      { name: "memo", label: "Notes", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote" },
      // The restricted fund of a single-line transaction (split lines carry
      // their own); the page shows the fund's name and edits it in grid mode.
      { name: "fundRestrictionId", label: "Fund", fieldType: FIELD_TYPES.TEXT, icon: "PiggyBank" },
      {
        name: "receiptStatus",
        label: "Receipt",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Paperclip",
        isReadOnly: true,
        config: {
          options: [
            { value: "attached", label: "Attached", color: "green" },
            { value: "missing", label: "Missing", color: "red" },
          ],
        },
      },
      // How the category was set. Lines with a category but no stamp came in
      // categorised from the bank feed or bookkeeping sync ("Imported").
      {
        name: "categorizedBy",
        label: "Categorised by",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Zap",
        isReadOnly: true,
        config: {
          options: [
            { value: "rule", label: "Rule", color: "purple" },
            { value: "suggestion", label: "Suggested", color: "blue" },
            { value: "manual", label: "Manual", color: "gray" },
            { value: "imported", label: "Imported", color: "teal" },
          ],
        },
      },
      // Derived on the transactions page: why a line needs someone's attention.
      {
        name: "attention",
        label: "Needs attention",
        fieldType: FIELD_TYPES.MULTI_SELECT,
        icon: "AlertTriangle",
        isReadOnly: true,
        config: {
          options: [
            { value: "uncategorized", label: "No category", color: "amber" },
            { value: "receipt", label: "Receipt missing", color: "red" },
            { value: "unreviewed", label: "Not reviewed", color: "blue" },
            { value: "flagged", label: "Flagged for review", color: "orange" },
          ],
        },
      },
      // Derived on the transactions page: the review queue a line sits in. The
      // toolbar's All / To review / Reviewed choice is a filter on this field.
      {
        name: "reviewState",
        label: "Review",
        fieldType: FIELD_TYPES.SELECT,
        icon: "CheckCheck",
        isReadOnly: true,
        config: {
          options: [
            { value: "to_review", label: "To review", color: "blue" },
            { value: "reviewed", label: "Reviewed", color: "green" },
          ],
        },
      },
      // Derived: every way the line's category was set (a ruled line can also
      // be matched). The toolbar's method quick filter is a filter on this field.
      {
        name: "categorisationMethods",
        label: "Categorisation method",
        fieldType: FIELD_TYPES.MULTI_SELECT,
        icon: "Zap",
        isReadOnly: true,
        config: {
          options: [
            { value: "rule", label: "Rule", color: "purple" },
            { value: "auto", label: "Suggestion / auto", color: "blue" },
            { value: "manual", label: "Manual", color: "gray" },
            { value: "matched", label: "Matched", color: "green" },
            { value: "uncategorised", label: "Uncategorised", color: "amber" },
            { value: "flagged", label: "Flagged for review", color: "orange" },
          ],
        },
      },
      // Derived: the line's tags (split lines included). The page supplies the
      // workspace's tags as options; the toolbar's tag quick filter uses it.
      { name: "tagIds", label: "Tags", fieldType: FIELD_TYPES.MULTI_SELECT, icon: "Tags", isReadOnly: true, config: { options: [] } },
    ],
    // Column set and widths follow the common bank-ledger layout: who first
    // (the identifier column), then date, a right-aligned amount, where the
    // money moved, how it is categorised (and the fund), notes and the
    // receipt indicator.
    defaultView: {
      name: "Recent transactions",
      sorts: [{ fieldName: "date", direction: "desc" }],
      columns: [
        { fieldName: "description", size: 272 },
        { fieldName: "date", size: 102 },
        { fieldName: "amountCents", size: 130 },
        { fieldName: "account", size: 180 },
        { fieldName: "method", size: 170 },
        { fieldName: "category", size: 200 },
        { fieldName: "fundRestrictionId", size: 150 },
        { fieldName: "memo", size: 300 },
        { fieldName: "receiptStatus", size: 104 },
        { fieldName: "status", size: 104 },
        { fieldName: "items", size: 150 },
      ],
    },
    extraViews: [
      {
        name: "To review",
        sorts: [{ fieldName: "date", direction: "desc" }],
        filters: [{ fieldName: "category", operator: "isEmpty", value: null }],
      },
      {
        name: "Money in",
        sorts: [{ fieldName: "date", direction: "desc" }],
        filters: [{ fieldName: "amountCents", operator: "gt", value: 0 }],
      },
      {
        name: "Money out",
        sorts: [{ fieldName: "date", direction: "desc" }],
        filters: [{ fieldName: "amountCents", operator: "lt", value: 0 }],
      },
      {
        name: "Card",
        sorts: [{ fieldName: "date", direction: "desc" }],
        filters: [{ fieldName: "account", operator: "eq", value: "Organization Visa" }],
      },
      {
        name: "Missing receipts",
        sorts: [{ fieldName: "date", direction: "desc" }],
        filters: [{ fieldName: "receiptStatus", operator: "in", value: ["missing"] }],
      },
      {
        name: "Needs attention",
        sorts: [{ fieldName: "date", direction: "desc" }],
        filters: [{ fieldName: "attention", operator: "isNotEmpty", value: null }],
      },
      {
        name: "Categorised by rule",
        sorts: [{ fieldName: "date", direction: "desc" }],
        filters: [{ fieldName: "categorizedBy", operator: "in", value: ["rule"] }],
      },
    ],
  },
  {
    nameSingular: "communicationTemplate",
    namePlural: "communicationTemplates",
    labelSingular: "Template",
    labelPlural: "Templates",
    icon: "Mail",
    iconColor: "orange",
    routePath: "/app/communications",
    labelIdentifierFieldName: "name",
    fields: [
      { name: "name", label: "Name", fieldType: FIELD_TYPES.TEXT, icon: "Mail", isSystem: true },
      {
        name: "kind",
        label: "Kind",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "notice", label: "Notice", color: "blue" },
            { value: "renewal", label: "Renewal", color: "green" },
            { value: "digest", label: "Digest", color: "teal" },
            { value: "newsletter", label: "Newsletter", color: "purple" },
            { value: "reminder", label: "Reminder", color: "amber" },
          ],
        },
      },
      {
        name: "channel",
        label: "Channel",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Send",
        config: {
          options: [
            { value: "email", label: "Email", color: "blue" },
            { value: "inApp", label: "In-app", color: "teal" },
            { value: "sms", label: "SMS", color: "green" },
            { value: "mail", label: "Postal mail", color: "amber" },
            { value: "manual", label: "Manual", color: "gray" },
          ],
        },
      },
      { name: "audience", label: "Audience", fieldType: FIELD_TYPES.TEXT, icon: "Users" },
      { name: "updatedAtISO", label: "Updated", fieldType: FIELD_TYPES.DATE_TIME, icon: "Clock", isReadOnly: true },
    ],
    defaultView: {
      name: "Templates",
      columns: [
        { fieldName: "name", size: 240 },
        { fieldName: "kind", size: 130 },
        { fieldName: "channel", size: 130 },
        { fieldName: "audience", size: 180 },
        { fieldName: "updatedAtISO", size: 170 },
      ],
    },
  },
  {
    nameSingular: "communicationSegment",
    namePlural: "communicationSegments",
    labelSingular: "Saved segment",
    labelPlural: "Saved segments",
    icon: "Filter",
    iconColor: "orange",
    routePath: "/app/communications",
    labelIdentifierFieldName: "name",
    fields: [
      { name: "name", label: "Name", fieldType: FIELD_TYPES.TEXT, icon: "Filter", isSystem: true },
      {
        name: "includeAudience",
        label: "Base audience",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Users",
        config: {
          options: [
            { value: "all_members", label: "All members", color: "blue" },
            { value: "voting_members", label: "Voting members", color: "purple" },
            { value: "directors", label: "Directors", color: "teal" },
            { value: "overdue_subscribers", label: "Overdue subscribers", color: "amber" },
            { value: "volunteers", label: "Volunteers", color: "green" },
            { value: "custom", label: "Custom member subset", color: "gray" },
          ],
        },
      },
      { name: "filters", label: "Filters", fieldType: FIELD_TYPES.TEXT, icon: "SlidersHorizontal", isReadOnly: true },
      { name: "updatedAtISO", label: "Updated", fieldType: FIELD_TYPES.DATE_TIME, icon: "Clock", isReadOnly: true },
    ],
    defaultView: {
      name: "Saved segments",
      columns: [
        { fieldName: "name", size: 220 },
        { fieldName: "includeAudience", size: 180 },
        { fieldName: "filters", size: 300 },
        { fieldName: "updatedAtISO", size: 170 },
      ],
    },
  },
  {
    nameSingular: "communicationCampaign",
    namePlural: "communicationCampaigns",
    labelSingular: "Campaign",
    labelPlural: "Campaign history",
    icon: "Send",
    iconColor: "orange",
    routePath: "/app/communications",
    labelIdentifierFieldName: "subject",
    fields: [
      { name: "subject", label: "Subject", fieldType: FIELD_TYPES.TEXT, icon: "Send", isSystem: true },
      { name: "audience", label: "Audience", fieldType: FIELD_TYPES.TEXT, icon: "Users" },
      {
        name: "channel",
        label: "Channel",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Send",
        config: {
          options: [
            { value: "email", label: "Email", color: "blue" },
            { value: "inApp", label: "In-app", color: "teal" },
            { value: "sms", label: "SMS", color: "green" },
            { value: "mail", label: "Postal mail", color: "amber" },
            { value: "manual", label: "Manual", color: "gray" },
          ],
        },
      },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "draft", label: "draft", color: "gray" },
            { value: "sending", label: "sending", color: "blue" },
            { value: "sent", label: "sent", color: "green" },
            { value: "partial", label: "partial", color: "amber" },
            { value: "failed", label: "failed", color: "red" },
          ],
        },
      },
      { name: "counts", label: "Results", fieldType: FIELD_TYPES.TEXT, icon: "BarChart", isReadOnly: true },
      { name: "sentAtISO", label: "Sent", fieldType: FIELD_TYPES.DATE_TIME, icon: "Clock", isReadOnly: true },
    ],
    defaultView: {
      name: "Campaign history",
      columns: [
        { fieldName: "subject", size: 240 },
        { fieldName: "audience", size: 160 },
        { fieldName: "channel", size: 120 },
        { fieldName: "status", size: 120 },
        { fieldName: "counts", size: 200 },
        { fieldName: "sentAtISO", size: 170 },
      ],
    },
  },
  {
    nameSingular: "communicationDelivery",
    namePlural: "communicationDeliveries",
    labelSingular: "Delivery",
    labelPlural: "Delivery log",
    icon: "Inbox",
    iconColor: "orange",
    routePath: "/app/communications",
    labelIdentifierFieldName: "recipientName",
    fields: [
      { name: "recipientName", label: "Recipient", fieldType: FIELD_TYPES.TEXT, icon: "User", isSystem: true },
      { name: "channel", label: "Channel", fieldType: FIELD_TYPES.TEXT, icon: "Send" },
      { name: "provider", label: "Provider", fieldType: FIELD_TYPES.TEXT, icon: "Building" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "queued", label: "queued", color: "gray" },
            { value: "sent", label: "sent", color: "green" },
            { value: "opened", label: "opened", color: "teal" },
            { value: "bounced", label: "bounced", color: "red" },
            { value: "failed", label: "failed", color: "red" },
            { value: "skipped", label: "skipped", color: "amber" },
            { value: "unsubscribed", label: "unsubscribed", color: "blue" },
          ],
        },
      },
      { name: "subject", label: "Subject", fieldType: FIELD_TYPES.TEXT, icon: "Mail" },
      { name: "proofOfNotice", label: "Proof", fieldType: FIELD_TYPES.TEXT, icon: "ShieldCheck", isReadOnly: true },
    ],
    defaultView: {
      name: "Delivery log",
      columns: [
        { fieldName: "recipientName", size: 240 },
        { fieldName: "channel", size: 120 },
        { fieldName: "provider", size: 130 },
        { fieldName: "status", size: 130 },
        { fieldName: "subject", size: 220 },
        { fieldName: "proofOfNotice", size: 160 },
      ],
    },
    extraViews: [
      { name: "Problems", filters: [{ fieldName: "status", operator: "in", value: ["failed", "bounced"] }] },
      { name: "Suppressed", filters: [{ fieldName: "status", operator: "in", value: ["skipped", "unsubscribed"] }] },
      { name: "Email", filters: [{ fieldName: "channel", operator: "eq", value: "email" }] },
      { name: "SMS", filters: [{ fieldName: "channel", operator: "eq", value: "sms" }] },
    ],
  },
  {
    nameSingular: "grantApplication",
    namePlural: "grantApplications",
    labelSingular: "Grant application",
    labelPlural: "Grant applications",
    icon: "Inbox",
    iconColor: "green",
    routePath: "/app/grants",
    labelIdentifierFieldName: "projectTitle",
    fields: [
      { name: "projectTitle", label: "Request", fieldType: FIELD_TYPES.TEXT, icon: "Inbox", isSystem: true },
      { name: "program", label: "Program", fieldType: FIELD_TYPES.TEXT, icon: "BadgeDollarSign", isReadOnly: true },
      { name: "amountRequestedCents", label: "Requested", fieldType: FIELD_TYPES.CURRENCY, icon: "DollarSign", config: { currencyCode: "CAD", isCents: true } },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Submitted", label: "Submitted", color: "amber" },
            { value: "Reviewing", label: "Reviewing", color: "blue" },
            { value: "Shortlisted", label: "Shortlisted", color: "purple" },
            { value: "Approved", label: "Approved", color: "green" },
            { value: "Declined", label: "Declined", color: "red" },
            { value: "Converted", label: "Converted", color: "teal" },
          ],
        },
      },
      { name: "submittedAtISO", label: "Submitted", fieldType: FIELD_TYPES.DATE, icon: "Clock", isReadOnly: true },
    ],
    defaultView: {
      name: "Applications",
      columns: [
        { fieldName: "projectTitle", size: 260 },
        { fieldName: "program", size: 180 },
        { fieldName: "amountRequestedCents", size: 140 },
        { fieldName: "status", size: 130 },
        { fieldName: "submittedAtISO", size: 150 },
      ],
    },
  },
  {
    nameSingular: "grant",
    namePlural: "grants",
    labelSingular: "Grant",
    labelPlural: "Grants",
    icon: "BadgeDollarSign",
    iconColor: "green",
    routePath: "/app/grants",
    labelIdentifierFieldName: "title",
    fields: [
      { name: "title", label: "Grant", fieldType: FIELD_TYPES.TEXT, icon: "BadgeDollarSign", isSystem: true },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Prospecting", label: "Prospecting", color: "gray" },
            { value: "Drafting", label: "Drafting", color: "amber" },
            { value: "Submitted", label: "Submitted", color: "blue" },
            { value: "Awarded", label: "Awarded", color: "green" },
            { value: "Declined", label: "Declined", color: "red" },
            { value: "Active", label: "Active", color: "green" },
            { value: "Closed", label: "Closed", color: "gray" },
          ],
        },
      },
      { name: "readiness", label: "Readiness", fieldType: FIELD_TYPES.TEXT, icon: "CheckCircle2", isReadOnly: true },
      { name: "amountAwardedCents", label: "Awarded", fieldType: FIELD_TYPES.CURRENCY, icon: "DollarSign", config: { currencyCode: "CAD", isCents: true } },
      { name: "nextAction", label: "Next action", fieldType: FIELD_TYPES.TEXT, icon: "ArrowRight" },
      { name: "applicationDueDate", label: "Application due", fieldType: FIELD_TYPES.DATE, icon: "Clock" },
      { name: "sources", label: "Sources", fieldType: FIELD_TYPES.TEXT, icon: "Link", isReadOnly: true },
      { name: "publicIntake", label: "Public intake", fieldType: FIELD_TYPES.TEXT, icon: "Globe", isReadOnly: true },
      { name: "committee", label: "Committee", fieldType: FIELD_TYPES.TEXT, icon: "Users", isReadOnly: true },
    ],
    defaultView: {
      name: "Grant pipeline",
      columns: [
        { fieldName: "title", size: 260 },
        { fieldName: "status", size: 130 },
        { fieldName: "readiness", size: 140 },
        { fieldName: "amountAwardedCents", size: 140 },
        { fieldName: "nextAction", size: 200 },
        { fieldName: "applicationDueDate", size: 150 },
        { fieldName: "sources", size: 110 },
        { fieldName: "publicIntake", size: 130 },
        { fieldName: "committee", size: 180 },
      ],
    },
  },
  {
    nameSingular: "grantTransaction",
    namePlural: "grantTransactions",
    labelSingular: "Ledger entry",
    labelPlural: "Restricted-fund ledger",
    icon: "FileText",
    iconColor: "green",
    routePath: "/app/grants",
    labelIdentifierFieldName: "grantTitle",
    fields: [
      { name: "grantTitle", label: "Grant", fieldType: FIELD_TYPES.TEXT, icon: "BadgeDollarSign", isSystem: true, isReadOnly: true },
      { name: "date", label: "Date", fieldType: FIELD_TYPES.DATE, icon: "Clock" },
      {
        name: "direction",
        label: "Direction",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Tag",
        config: {
          options: [
            { value: "inflow", label: "inflow", color: "green" },
            { value: "outflow", label: "outflow", color: "red" },
            { value: "commitment", label: "commitment", color: "blue" },
            { value: "adjustment", label: "adjustment", color: "amber" },
          ],
        },
      },
      { name: "description", label: "Description", fieldType: FIELD_TYPES.TEXT, icon: "FileText" },
      { name: "amountCents", label: "Amount", fieldType: FIELD_TYPES.CURRENCY, icon: "DollarSign", config: { currencyCode: "CAD", isCents: true } },
    ],
    defaultView: {
      name: "Restricted-fund ledger",
      columns: [
        { fieldName: "grantTitle", size: 220 },
        { fieldName: "date", size: 130 },
        { fieldName: "direction", size: 140 },
        { fieldName: "description", size: 280 },
        { fieldName: "amountCents", size: 140 },
      ],
    },
  },
  {
    nameSingular: "grantReport",
    namePlural: "grantReports",
    labelSingular: "Grant report",
    labelPlural: "Grant reports",
    icon: "FileText",
    iconColor: "green",
    routePath: "/app/grants",
    labelIdentifierFieldName: "grantTitle",
    fields: [
      { name: "grantTitle", label: "Grant", fieldType: FIELD_TYPES.TEXT, icon: "BadgeDollarSign", isSystem: true, isReadOnly: true },
      { name: "title", label: "Report", fieldType: FIELD_TYPES.TEXT, icon: "FileText" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Upcoming", label: "Upcoming", color: "blue" },
            { value: "Due", label: "Due", color: "amber" },
            { value: "Submitted", label: "Submitted", color: "green" },
            { value: "Overdue", label: "Overdue", color: "red" },
          ],
        },
      },
      { name: "dueAtISO", label: "Due", fieldType: FIELD_TYPES.DATE, icon: "Clock" },
      { name: "submittedAtISO", label: "Submitted", fieldType: FIELD_TYPES.DATE, icon: "Clock" },
      { name: "spendingToDateCents", label: "Spend", fieldType: FIELD_TYPES.CURRENCY, icon: "DollarSign", config: { currencyCode: "CAD", isCents: true } },
    ],
    defaultView: {
      name: "Grant reports",
      columns: [
        { fieldName: "grantTitle", size: 200 },
        { fieldName: "title", size: 220 },
        { fieldName: "status", size: 130 },
        { fieldName: "dueAtISO", size: 140 },
        { fieldName: "submittedAtISO", size: 150 },
        { fieldName: "spendingToDateCents", size: 140 },
      ],
    },
  },
  {
    nameSingular: "motion",
    namePlural: "motions",
    labelSingular: "Motion",
    labelPlural: "Motions",
    icon: "Gavel",
    iconColor: "orange",
    routePath: "/app/motions",
    labelIdentifierFieldName: "title",
    fields: [
      { name: "title", label: "Motion", fieldType: FIELD_TYPES.TEXT, icon: "Gavel", isSystem: true },
      { name: "text", label: "Motion text", fieldType: FIELD_TYPES.TEXT, icon: "FileText" },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Backlog", label: "Backlog", color: "gray" },
            { value: "Draft", label: "Draft", color: "gray" },
            { value: "Agenda", label: "Agenda", color: "blue" },
            { value: "Moved", label: "Moved", color: "teal" },
            { value: "Tabled", label: "Tabled", color: "amber" },
            { value: "Deferred", label: "Deferred", color: "orange" },
            { value: "Withdrawn", label: "Withdrawn", color: "gray" },
            { value: "Voted", label: "Voted", color: "green" },
            { value: "Archived", label: "Archived", color: "gray" },
          ],
        },
      },
      {
        name: "outcome",
        label: "Outcome",
        fieldType: FIELD_TYPES.SELECT,
        icon: "CheckCircle2",
        config: {
          options: [
            { value: "Carried", label: "Carried", color: "green" },
            { value: "Defeated", label: "Defeated", color: "red" },
          ],
        },
      },
      {
        name: "tags",
        label: "Labels",
        fieldType: FIELD_TYPES.MULTI_SELECT,
        icon: "Tag",
        description:
          "Free-form labels. Adjournment and 'accept previous minutes' are auto-applied and hidden by the default view.",
        config: {
          options: [
            { value: "governance", label: "Governance", color: "purple" },
            { value: "finance", label: "Finance", color: "green" },
            { value: "membership", label: "Membership", color: "blue" },
            { value: "operations", label: "Operations", color: "teal" },
            { value: "bylaws", label: "Bylaws", color: "amber" },
            { value: "privacy", label: "Privacy", color: "pink" },
            { value: "adjournment", label: "Adjournment", color: "gray" },
            { value: "previous-minutes", label: "Previous minutes", color: "gray" },
            { value: "approve-agenda", label: "Approve agenda", color: "gray" },
            { value: "receive-reports", label: "Receive reports", color: "gray" },
            { value: "recess", label: "Recess", color: "gray" },
            { value: "routine", label: "Routine", color: "gray" },
          ],
        },
      },
      { name: "resolutionTypeLabel", label: "Resolution type", fieldType: FIELD_TYPES.TEXT, icon: "Scale" },
      {
        name: "decidedBy",
        label: "Decided by",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Vote",
        config: {
          options: [
            { value: "vote", label: "Vote", color: "blue" },
            { value: "consent", label: "Consent", color: "teal" },
            { value: "automatic", label: "Automatic", color: "gray" },
          ],
        },
      },
      { name: "movedBy", label: "Moved by", fieldType: FIELD_TYPES.TEXT, icon: "User" },
      { name: "secondedBy", label: "Seconded by", fieldType: FIELD_TYPES.TEXT, icon: "User" },
      { name: "votesFor", label: "For", fieldType: FIELD_TYPES.NUMBER, icon: "Vote" },
      { name: "votesAgainst", label: "Against", fieldType: FIELD_TYPES.NUMBER, icon: "Vote" },
      { name: "abstentions", label: "Abstain", fieldType: FIELD_TYPES.NUMBER, icon: "Vote" },
      {
        name: "backlogPriority",
        label: "Priority",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Flag",
        config: {
          options: [
            { value: "high", label: "High", color: "red" },
            { value: "normal", label: "Normal", color: "blue" },
            { value: "low", label: "Low", color: "gray" },
          ],
        },
      },
      // Derived in the Phase-2 record adapter (meeting title from primaryMeetingId).
      { name: "meeting", label: "Meeting", fieldType: FIELD_TYPES.TEXT, icon: "Calendar", isReadOnly: true },
      { name: "source", label: "Source", fieldType: FIELD_TYPES.TEXT, icon: "Link", isReadOnly: true },
      { name: "createdAtISO", label: "Created", fieldType: FIELD_TYPES.DATE, icon: "Clock", isReadOnly: true },
    ],
    defaultView: {
      name: "Motions",
      // Hide routine bookkeeping (adjournment, accept-previous-minutes, etc.) by
      // default; the "All motions" view below shows everything. The value stays
      // in sync with the procedural catalogue via ROUTINE_MOTION_TAGS.
      filters: [{ fieldName: "tags", operator: "notIn", value: ROUTINE_MOTION_TAGS }],
      columns: [
        { fieldName: "title", size: 320 },
        { fieldName: "status", size: 120 },
        { fieldName: "outcome", size: 110 },
        { fieldName: "tags", size: 200 },
        { fieldName: "resolutionTypeLabel", size: 150 },
        { fieldName: "movedBy", size: 150 },
        { fieldName: "meeting", size: 180 },
        { fieldName: "createdAtISO", size: 140 },
      ],
    },
    extraViews: [
      {
        name: "Board",
        type: "kanban",
        kanbanFieldName: "status",
        filters: [{ fieldName: "tags", operator: "notIn", value: ROUTINE_MOTION_TAGS }],
        columns: [
          { fieldName: "title", size: 320 },
          { fieldName: "status", size: 120 },
          { fieldName: "outcome", size: 110 },
          { fieldName: "tags", size: 200 },
          { fieldName: "meeting", size: 180 },
        ],
      },
      // Unfiltered — shows routine motions too.
      { name: "All motions" },
    ],
  },
  {
    nameSingular: "task",
    namePlural: "tasks",
    labelSingular: "Task",
    labelPlural: "Tasks",
    icon: "ListTodo",
    iconColor: "turquoise",
    routePath: "/app/tasks",
    labelIdentifierFieldName: "title",
    fields: [
      {
        name: "title",
        label: "Task",
        fieldType: FIELD_TYPES.TEXT,
        icon: "ListTodo",
        isSystem: true,
        isReadOnly: true,
      },
      {
        name: "status",
        label: "Status",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Activity",
        config: {
          options: [
            { value: "Todo", label: "To do", color: "gray" },
            { value: "InProgress", label: "In progress", color: "blue" },
            { value: "Blocked", label: "Blocked", color: "red" },
            { value: "Done", label: "Done", color: "green" },
            { value: "Unknown", label: "Unknown (from source)", color: "amber" },
            { value: "Cancelled", label: "Cancelled", color: "gray" },
          ],
        },
      },
      {
        name: "priority",
        label: "Priority",
        fieldType: FIELD_TYPES.SELECT,
        icon: "Flag",
        config: {
          options: [
            { value: "Low", label: "Low", color: "gray" },
            { value: "Medium", label: "Medium", color: "blue" },
            { value: "High", label: "High", color: "amber" },
            { value: "Urgent", label: "Urgent", color: "red" },
          ],
        },
      },
      { name: "assignee", label: "Assignee", fieldType: FIELD_TYPES.TEXT, icon: "User" },
      { name: "dueDate", label: "Due", fieldType: FIELD_TYPES.DATE, icon: "CalendarClock" },
      { name: "startDate", label: "Start date", fieldType: FIELD_TYPES.DATE, icon: "CalendarClock" },
      {
        name: "responsibleUserIds",
        label: "Responsible",
        fieldType: FIELD_TYPES.RELATION,
        icon: "Users",
        isReadOnly: true,
        config: {
          targetObjectNamePlural: "users",
          targetLabelFieldName: "displayName",
          kind: "many-to-many",
        },
      },
      {
        name: "committeeId",
        label: "Committee",
        fieldType: FIELD_TYPES.RELATION,
        icon: "UsersRound",
        isReadOnly: true,
        config: {
          targetObjectNamePlural: "committees",
          targetLabelFieldName: "name",
          kind: "many-to-one",
        },
      },
      {
        name: "linkedTo",
        label: "Linked to",
        fieldType: FIELD_TYPES.MULTI_SELECT,
        icon: "Link",
        isReadOnly: true,
        config: {
          options: [
            { value: "meeting", label: "Meeting", color: "blue" },
            { value: "goal", label: "Goal", color: "green" },
            { value: "filing", label: "Filing", color: "orange" },
            { value: "workflow", label: "Workflow", color: "purple" },
            { value: "document", label: "Document", color: "gray" },
            { value: "commitment", label: "Commitment", color: "yellow" },
            { value: "event", label: "Event", color: "red" },
            { value: "opportunity", label: "Opportunity", color: "teal" },
          ],
        },
      },
      {
        name: "goalId",
        label: "Goal",
        fieldType: FIELD_TYPES.RELATION,
        icon: "Target",
        isReadOnly: true,
        config: {
          targetObjectNamePlural: "goals",
          targetLabelFieldName: "title",
          kind: "many-to-one",
        },
      },
      {
        name: "meetingId",
        label: "Meeting",
        fieldType: FIELD_TYPES.RELATION,
        icon: "CalendarDays",
        isReadOnly: true,
        config: {
          targetObjectNamePlural: "meetings",
          targetLabelFieldName: "title",
          kind: "many-to-one",
        },
      },
      {
        name: "filingId",
        label: "Filing",
        fieldType: FIELD_TYPES.RELATION,
        icon: "FileText",
        isReadOnly: true,
        config: {
          targetObjectNamePlural: "filings",
          targetLabelFieldName: "kind",
          kind: "many-to-one",
        },
      },
      {
        name: "workflowId",
        label: "Workflow",
        fieldType: FIELD_TYPES.RELATION,
        icon: "Workflow",
        isReadOnly: true,
        config: {
          targetObjectNamePlural: "workflows",
          targetLabelFieldName: "name",
          kind: "many-to-one",
        },
      },
      {
        name: "documentId",
        label: "Document",
        fieldType: FIELD_TYPES.RELATION,
        icon: "File",
        isReadOnly: true,
        config: {
          targetObjectNamePlural: "documents",
          targetLabelFieldName: "title",
          kind: "many-to-one",
        },
      },
      {
        name: "commitmentId",
        label: "Commitment",
        fieldType: FIELD_TYPES.RELATION,
        icon: "Handshake",
        isReadOnly: true,
        config: {
          targetObjectNamePlural: "commitments",
          targetLabelFieldName: "title",
          kind: "many-to-one",
        },
      },
      { name: "eventId", label: "Event ID", fieldType: FIELD_TYPES.TEXT, icon: "Link", isReadOnly: true },
      { name: "description", label: "Description", fieldType: FIELD_TYPES.TEXT, icon: "AlignLeft", isReadOnly: true },
      { name: "tags", label: "Tags", fieldType: FIELD_TYPES.ARRAY, icon: "Tags", isReadOnly: true },
      { name: "completionNote", label: "Completion note", fieldType: FIELD_TYPES.TEXT, icon: "StickyNote", isReadOnly: true },
      {
        name: "completedByUserId",
        label: "Completed by",
        fieldType: FIELD_TYPES.RELATION,
        icon: "UserCheck",
        isReadOnly: true,
        config: {
          targetObjectNamePlural: "users",
          targetLabelFieldName: "displayName",
          kind: "many-to-one",
        },
      },
      { name: "completedAt", label: "Completed", fieldType: FIELD_TYPES.DATE_TIME, icon: "Check", isReadOnly: true },
      { name: "createdAtISO", label: "Created", fieldType: FIELD_TYPES.DATE_TIME, icon: "Clock", isReadOnly: true },
    ],
    defaultView: {
      name: "All tasks",
      type: "table",
      openRecordIn: "page",
      columns: [
        { fieldName: "title", size: 300 },
        { fieldName: "priority", size: 110 },
        { fieldName: "status", size: 130 },
        { fieldName: "assignee", size: 160 },
        { fieldName: "responsibleUserIds", size: 180 },
        { fieldName: "committeeId", size: 170 },
        { fieldName: "goalId", size: 190 },
        { fieldName: "dueDate", size: 130 },
      ],
    },
    extraViews: [
      {
        name: "Open work",
        filters: [{ fieldName: "status", operator: "in", value: ["Todo", "InProgress", "Blocked"] }],
      },
      {
        name: "Blocked",
        filters: [{ fieldName: "status", operator: "in", value: ["Blocked"] }],
      },
      {
        name: "Board",
        type: "kanban",
        kanbanFieldName: "status",
        openRecordIn: "page",
      },
    ],
  },
  ...DOMAIN_RECORD_TABLE_OBJECTS,
  ...BUSINESS_REGISTER_RECORD_TABLE_OBJECTS,
  ...BILL_RECORD_TABLE_OBJECTS,
  ...BOOKS_RECORD_TABLE_OBJECTS,
];
