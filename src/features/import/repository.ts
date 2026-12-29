import { and, asc, count, eq, gt, inArray, min, sql } from "drizzle-orm";
import {
  branch,
  classEnrolment,
  classSession,
  holiday,
  room,
  schoolClass,
  waitingListEntry,
  teacher,
  teacherBranch,
  course,
  courseBranch,
  courseFee,
  enrolment,
  enrolmentPrice,
  guardian,
  importJob,
  importMapping,
  importRow,
  payment,
  receipt,
  student,
  studentGuardian,
  syllabus,
  syllabusLesson,
  tenant,
  type Tx,
} from "@/db";
import { getTenantSetting } from "@/lib/settings";
import { getStudentsOverdue } from "@/modules/records/overdue";
import { auditSyncedTasks, syncOverdueFollowUpsFor } from "@/modules/records/overdue-sync";
import { relinkSessions, taughtLessonIds } from "@/features/syllabus/service";
import { getTuitionStatus, importPayment, listEnrolmentPayments, undoImportedPayments } from "@/modules/records";
import { todayIn } from "@/lib/format/date";
import { markLeadEnrolled, undoLeadEnrolled } from "@/features/leads/service";
import type { AuditRequest } from "@/lib/audit";
import type { PermissionContext } from "@/lib/permissions/map";
import { createRoom } from "@/features/rooms/service";
import { createClass, lockTeacherAssignment, tenantTimeZone } from "@/features/classes/service";
import { toLocal, type Closure } from "@/features/classes/plan";
import { planClassSessions } from "@/features/classes/sessions";
import { addStudentsToClass, previewRosterClashes } from "@/features/classes/roster";
import { MAX_STUDENTS_PER_ADD } from "@/features/classes/roster-rules";
import { checkClashesMany } from "@/features/clashes/service";
import { MAX_PROPOSED_SESSIONS, type ClashDraft, type ClashReport, type ProposedSession } from "@/features/clashes/types";
import type { ClashOverrideReasonCode, OverrideReasonCode } from "@/lib/audit/actions";
import { getTenantSettings } from "@/lib/settings";
import { createTeacher } from "@/features/teachers/service";
import type { TeacherContactMatch, TeacherDirectoryEntry } from "./place-check";
import { findingFromReports, type ClassFinding } from "./class-clash";
import { type CustomFieldValue, type CustomFieldValues, type ImportKind, type LeadLostReason, type LeadStage, type LeavingReason, type PaymentMethod, type SyllabusImportMode } from "@/db/schema";
import { IMPORT_FILLABLE_FIELDS, type ImportFillableField } from "@/lib/audit/actions";
import type { CheckSummary, ClassPlan, EnrolmentStatusValue, ExistingMatch, Problem, RowAction, RowData, StudentStatusValue } from "./check";
import type { ActiveCourse, BranchStudent } from "./enrolment-check";
import type { PaymentEnrolment, RecordedPayment } from "./payment-check";
import { customKeyOf, customTarget, isCustomTarget, type ColumnMapping, type CustomTarget } from "./mapping";
import { customFieldsPatch, studentFormFields } from "@/features/student-fields/service";
import type { StudentFormField } from "@/features/student-fields/types";

// Persistence for import jobs and saved column mappings (tables import_job and
// import_mapping, schema v2 #25). The database repository is built per request from a
// transaction opened by withTenant(), so row-level security limits it to the caller's tenant,
// branches and role; the tenantId arguments are an extra filter. The memory repository backs
// unit tests only.

export type ImportJob = {
  id: string;
  tenantId: string;
  branchId: string;
  createdBy: string;
  /** What the job imports (#30): students with their parents, or enrolments of existing students. */
  kind: ImportKind;
  /** Syllabus imports (#91): the course whose syllabus the file holds (null for other kinds). */
  courseId: string | null;
  /** Syllabus imports: append to or replace the course's lessons; chosen before the commit. */
  syllabusMode: SyllabusImportMode | null;
  /** "mapping" until the check (#27) runs; later statuses come with the check and commit stories. */
  status: "mapping" | "validated" | "committed" | "undone" | "failed" | "cancelled";
  fileKey: string;
  fileName: string;
  headers: string[];
  totalRows: number;
  /** Mapping chosen for this job, once saved. */
  mapping: ColumnMapping | null;
  /** Counts of the last check (#27); after the commit (#28) also what it did. */
  summary: JobSummary | null;
  createdAt: Date;
};

/** What a commit did (#28), kept on the job with the check's counts. */
export type CommitCounts = {
  created: number;
  filled: number;
  skipped: number;
  familiesCreated: number;
  familiesReused: number;
  /** Enrolment imports (#30): enrolments created (also in `created`). */
  enrolmentsCreated?: number;
  /** Enrolment imports: students set to enrolled. */
  enrolledCount?: number;
  /** Enrolment imports (#271): leads moved to enrolled. */
  leadsEnrolled?: number;
  /** Enrolment imports: enrolments saved without an agreed price. */
  pricesUnknown?: number;
  /** Syllabus imports (#91): lessons created (also in `created`) and lessons replaced. */
  lessonsCreated?: number;
  lessonsRemoved?: number;
  syllabusMode?: SyllabusImportMode;
  /** Payment imports (#87): payments created (also in `created`). Counts only, never amounts. */
  paymentsCreated?: number;
  /** Teacher imports (#177): teacher profiles created (also in `created`) and existing teachers linked to the branch. */
  profilesCreated?: number;
  matchedCount?: number;
  /** Room imports (#177): rooms created (also in `created`). */
  roomsCreated?: number;
  /** Class imports (#177): classes created (also in `created`), lessons planned for them, and students placed. */
  classesCreated?: number;
  lessonsPlanned?: number;
  placedCount?: number;
};

/** A room to create from an import row (#177). */
export type NewImportedRoom = { rowNumber: number; name: string; capacity: number; equipmentNote: string | null };

/** A teacher to create from an import row (#177): home branch is the job's. */
export type NewImportedTeacher = {
  rowNumber: number;
  fullName: string;
  displayName: string | null;
  levels: string[];
  employmentType: "full_time" | "part_time" | null;
  phone: string | null;
  email: string | null;
};

/** What linking a row to an existing teacher did (app_import_link_teacher, 0175). */
export type TeacherLinkResult = { teacherId: string; branchAdded: boolean; loginBranchAdded: boolean; filled: ("phone" | "email")[] };

/** A payment to create from an import row (#87). */
export type NewImportedPayment = {
  rowNumber: number;
  enrolmentId: string;
  amountVnd: number;
  method: PaymentMethod;
  /** Start of the paid day in the tenant's time zone. */
  paidAt: Date;
  note: string | null;
  externalReceiptNumber: string | null;
};

/** What the payment check needs to know about the records now (#87). */
export type PaymentFacts = {
  enrolments: PaymentEnrolment[];
  payments: RecordedPayment[];
  /** Receipt numbers already used at the branch, lower case. */
  usedReceiptNumbers: Set<string>;
};

/** An enrolment to create from an import row (#30). */
export type NewImportedEnrolment = {
  rowNumber: number;
  studentId: string;
  courseId: string;
  startDate: string;
  endDate: string | null;
  sessionsPurchased: number | null;
  status: EnrolmentStatusValue;
};

/** A student's status before an enrolment import set it to enrolled (kept for undo, #31). */
/** The lead's stage before an enrolment import moved it to enrolled, and the history row of the move (#271). */
export type LeadUndoData = { eventId: string; fromStage: LeadStage; lostReason: LeadLostReason | null };
export type LeadEnrolledResult = { moved: false } | ({ moved: true } & LeadUndoData);
export type LeadRestoreResult = { restored: true; eventId: string } | { restored: false; reason: "not_found" | "moved" | "still_enrolled" };

export type PreviousStudentStatus = { status: StudentStatusValue; leavingReason: LeavingReason | null; leavingNote: string | null };

/** Why a record created or changed by a job blocks its undo (app_import_used_records, 0019). */
export const UNDO_BLOCK_REASONS = ["class", "attendance", "consent", "portal_account", "enrolment", "lead", "price_changed", "edited", "taught", "lesson_report", "payment", "voided", "renewal", "waiting_list", "other_branch", "booking", "availability", "pay", "leave", "schedule_changed", "absence", "student_added", "assessment", "next_level"] as const;
export type UndoBlockReason = (typeof UNDO_BLOCK_REASONS)[number];

/** A used record that blocks an undo (#31), with the student it belongs to when there is one. */
export type UsedRecord = {
  /** Syllabus imports (#91, 0025): the syllabus, a lesson, or the course that lost its syllabus. */
  recordKind: "student" | "guardian" | "enrolment" | "syllabus" | "syllabus_lesson" | "course" | "payment" | "teacher" | "room" | "class" | "class_enrolment" | "import_job";
  recordId: string;
  studentId: string | null;
  studentCode: string | null;
  studentFullName: string | null;
  /** Teacher, room and class records (#177): the name to show (the teacher's name, the room's name, the class's code). */
  recordName?: string | null;
  reason: UndoBlockReason;
};

/** An imported row as the undo needs it (import_row results). */
export type UndoRow = {
  rowNumber: number;
  studentId: string | null;
  guardianId: string | null;
  enrolmentId: string | null;
  /** Teacher and room imports (#177): the record the row created or linked. */
  teacherId?: string | null;
  roomId?: string | null;
  /** Class imports (#177): the class of the row and the roster place it created. */
  classId?: string | null;
  classEnrolmentId?: string | null;
  undoData: Record<string, unknown> | null;
};

/** A job in the import history (#31). */
export type ImportHistoryItem = {
  id: string;
  branchId: string;
  kind: ImportKind;
  fileName: string;
  status: ImportJob["status"];
  createdAt: Date;
  committedAt: Date | null;
  undoneAt: Date | null;
  committed: CommitCounts | null;
};

/** What an undo removed (#31), kept on the job's summary. */
export type UndoCounts = {
  recordsRemoved: number;
  familiesRemoved: number;
  enrolmentsRemoved: number;
  fieldsCleared: number;
  statusesRestored: number;
  rows: number;
  /** Enrolment imports (#271): leads moved back, and leads left as they were. */
  leadsRestored?: number;
  leadsKept?: number;
  /** Syllabus imports (#91). */
  lessonsRemoved?: number;
  lessonsRestored?: number;
  /** Syllabus imports: sessions not yet taught whose lesson changed. */
  upcomingUpdatedCount?: number;
  /** Payment imports (#87): payments the job wrote that were deleted. Count only. */
  paymentsRemoved?: number;
  /** Teacher and room imports (#177): records the job created that were deleted, and links taken back. */
  profilesRemoved?: number;
  matchesUndone?: number;
  roomsRemoved?: number;
  /** Class imports (#177): classes and roster places removed (the lessons that went with the classes are `lessonsRemoved`). */
  classesRemoved?: number;
  placesRemoved?: number;
};

export type JobSummary = CheckSummary & { committed?: CommitCounts; undone?: UndoCounts };

/** A student to create from an import row (#28). */
export type NewImportedStudent = {
  rowNumber: number;
  studentCode: string;
  fullName: string;
  status: StudentStatusValue;
  /** "other" for a student who left (no leaving reason column yet). */
  leavingReason: "other" | null;
  dateOfBirth: string | null;
  school: string | null;
  grade: string | null;
  level: string | null;
  learningGoal: string | null;
  phone: string | null;
  /** The center's own fields by key, checked at the commit against the fields in use (#172). */
  customFields?: Record<string, CustomFieldValue>;
};

export type FillValues = Partial<Record<ImportFillableField, string>>;

/** What a fill or an undo names: a student column, or `custom:<key>` for one of the center's own fields (#172). */
export type FilledField = ImportFillableField | CustomTarget;

/** One row's outcome, written to import_row after the commit (the undo trail, #31). */
export type RowOutcome = {
  rowNumber: number;
  status: "imported" | "skipped";
  studentId: string | null;
  guardianId: string | null;
  /** Enrolment imports: the enrolment created. */
  enrolmentId?: string | null;
  /** Syllabus imports (#91): the lesson created. */
  syllabusLessonId?: string | null;
  /** Teacher and room imports (#177): the record created. (A linked row is written by app_import_link_teacher.) */
  teacherId?: string | null;
  roomId?: string | null;
  /** Class imports (#177): the class of the row (created by the job or already there) and the roster place created. */
  classId?: string | null;
  classEnrolmentId?: string | null;
  undoData: Record<string, unknown> | null;
};

/** A course as a syllabus import needs it (#91). */
export type SyllabusCourse = {
  id: string;
  name: string;
  branchIds: string[];
  /** A class at a branch outside the caller's list (0024); only asked for branch managers. */
  classOutside: boolean;
};

/** A lesson to write from a syllabus import row, in lesson order. */
export type NewImportedLesson = {
  rowNumber: number;
  title: string;
  vocabulary: string | null;
  grammar: string | null;
  skills: string | null;
  materials: unknown[];
  plannedExercises: unknown[];
};

/** A committed row for the result screen. */
export type CommittedRow = {
  rowNumber: number;
  outcome: "created" | "filled" | "skipped";
  studentId: string | null;
  studentFullName: string | null;
  studentCode: string | null;
};

export type NewImportJob = Omit<ImportJob, "status" | "mapping" | "summary" | "syllabusMode" | "courseId"> & { courseId?: string | null };

export type SavedMapping = {
  tenantId: string;
  branchId: string;
  kind: ImportKind;
  headerSignature: string;
  headers: string[];
  mapping: ColumnMapping;
  updatedBy: string;
  updatedAt: Date;
};

/** One checked row as stored in import_row. */
export type StoredRow = {
  rowNumber: number;
  data: RowData;
  /** "valid" covers ready and warning rows; the problems tell them apart. */
  status: "valid" | "error";
  problems: Problem[];
  action: RowAction | null;
  /** Existing student a "fill" would update (a likely duplicate in the user's branches). */
  fillStudentId: string | null;
  /** Teacher files (#177): the teacher a "link" row names. */
  teacherId?: string | null;
  /** Staff's fixes in the check step (#177, classes). */
  corrections?: Record<string, unknown> | null;
};

/** A room of the job's branch as the class check needs it (#177). */
export type BranchRoom = { id: string; name: string; capacity: number };

/** A class of the job's branch, found by the code a class file names (#177). */
export type BranchClass = {
  id: string;
  code: string;
  courseId: string;
  status: string;
  startDate: string;
  maxStudents: number;
  roomCapacity: number | null;
  /** Students on its roster now, and students waiting for it. */
  studentIds: string[];
  waitingStudentIds: string[];
};

/** A class to create from a class file (#177), as the check planned it. */
export type NewImportedClass = {
  rowNumber: number;
  plan: ClassPlan;
  /** The first day planned for a class that already runs; null otherwise. */
  sessionsFrom: string | null;
  /** The reason for the file's teacher clashes, when this class has one. */
  clashReason: ClashOverrideReasonCode | null;
};

export type ImportedClass = { rowNumber: number; id: string; lessonsPlanned: number; firstDate: string | null };

/** Students to place in one class: all from one joined date, with the reasons the commit gave. */
export type ClassPlacement = {
  classId: string;
  joinedOn: string;
  enrolmentIds: string[];
  capacityReason: OverrideReasonCode | null;
  clashReason: ClashOverrideReasonCode | null;
};

/** What the clash check of a class file asks for. */
export type ClassClashQuery = {
  /** New classes with sessions, and their students (placed from the first session). */
  planned: { code: string; plan: ClassPlan; sessionsFrom: string | null; studentIds: string[] }[];
  /** Existing classes that get students from `joinedOn`. */
  existing: { code: string; classId: string; joinedOn: string; enrolmentIds: string[] }[];
};

export interface ImportRepository {
  createJob(job: NewImportJob): Promise<void>;
  getJob(tenantId: string, id: string): Promise<ImportJob | null>;
  /** Stores the mapping on the job; false when the job is not in the "mapping" or "validated" step. */
  setJobMapping(tenantId: string, id: string, mapping: ColumnMapping): Promise<boolean>;
  findMapping(tenantId: string, branchId: string, kind: ImportKind, headerSignature: string): Promise<SavedMapping | null>;
  saveMapping(mapping: SavedMapping): Promise<void>;

  // Check (#27)
  /** The tenant's time zone (for "today"). */
  tenantTimeZone(tenantId: string): Promise<string>;
  /** Existing students linked to guardians with these phones, any branch (at most 1000 phones). */
  matchStudents(phones: string[]): Promise<ExistingMatch[]>;
  /** Which of these student codes are used in the tenant (at most 1000 codes). */
  codesTaken(codes: string[]): Promise<string[]>;
  /** Replaces the job's rows with a new check result. */
  replaceRows(job: Pick<ImportJob, "id" | "tenantId" | "branchId">, rows: StoredRow[]): Promise<void>;
  listRows(tenantId: string, jobId: string, opts: { afterRow: number; limit: number; problemsOnly: boolean }): Promise<StoredRow[]>;
  getRow(tenantId: string, jobId: string, rowNumber: number): Promise<StoredRow | null>;
  setRowAction(tenantId: string, jobId: string, rowNumber: number, action: RowAction): Promise<void>;
  /** Marks the job checked with its summary; false when it is no longer in the mapping/check step. */
  setJobChecked(tenantId: string, jobId: string, summary: CheckSummary): Promise<boolean>;

  // Commit (#28): all in the request's one transaction, in this order.
  /** Locks the job for the commit (a second commit waits) and reads it again. */
  lockJob(tenantId: string, jobId: string): Promise<ImportJob | null>;
  /** Serialises import commits of one tenant (held until the transaction ends). */
  lockTenantImports(tenantId: string): Promise<void>;
  /** validated -> committed; the database stamps who and when. False when not validated. */
  setJobCommitted(tenantId: string, jobId: string): Promise<boolean>;
  /** Fresh student codes, unique in the tenant (at most 10,000). */
  nextStudentCodes(count: number): Promise<string[]>;
  /** Labelled with the job (0019), so undo removes exactly the guardians this import created. */
  insertGuardians(
    job: Pick<ImportJob, "id" | "tenantId">,
    guardians: { fullName: string; phone: string; email: string | null }[],
  ): Promise<{ id: string; phone: string }[]>;
  insertStudents(job: Pick<ImportJob, "id" | "tenantId" | "branchId">, students: NewImportedStudent[]): Promise<{ id: string; studentCode: string }[]>;
  linkGuardians(tenantId: string, links: { studentId: string; guardianId: string }[]): Promise<void>;
  /**
   * Fills the existing student's empty fields with these values (never overwrites). Returns the
   * fields filled, or null when the student is not visible to the caller. `customFields` (by key) fills the center's
   * own fields the student has no value for; they come back as `custom:<key>` (#172).
   */
  fillStudent(tenantId: string, studentId: string, values: FillValues, customFields?: Record<string, CustomFieldValue>): Promise<FilledField[] | null>;
  /** The center's own student fields in use (#172), read as the caller. */
  studentFormFields(): Promise<StudentFormField[]>;
  writeRowOutcomes(tenantId: string, jobId: string, outcomes: RowOutcome[]): Promise<void>;
  /** Stores the summary with the commit counts (the job stays committed). */
  setCommitSummary(tenantId: string, jobId: string, summary: JobSummary): Promise<void>;
  /** In its own transaction after a failed commit: validated -> failed. */
  setJobFailed(tenantId: string, jobId: string): Promise<void>;
  listCommittedRows(tenantId: string, jobId: string, opts: { afterRow: number; limit: number }): Promise<CommittedRow[]>;

  // Enrolment imports (#30), under the caller's row-level security.
  /** Students of the branch with one of these codes, or linked to a guardian with one of these phones. */
  branchStudents(tenantId: string, branchId: string, codes: string[], phones: string[]): Promise<BranchStudent[]>;
  /** The tenant's active courses, whether each is offered at the branch, and its fee there when readable. */
  activeCourses(tenantId: string, branchId: string): Promise<ActiveCourse[]>;
  /**
   * Overdue tuition (VND) of these students that blocks a new enrolment (#120): empty while
   * payments.overdue_blocks_enrolment is off. Students without overdue tuition are absent.
   */
  overdueBlocking(tenantId: string, studentIds: string[]): Promise<Map<string, number>>;
  /** Enrolments these students already have. */
  enrolmentsOf(tenantId: string, studentIds: string[]): Promise<{ studentId: string; courseId: string; startDate: string }[]>;
  insertEnrolments(job: Pick<ImportJob, "id" | "tenantId" | "branchId">, enrolments: NewImportedEnrolment[]): Promise<{ id: string }[]>;
  /** Revision 1 of each agreed price (only for rows with a price). */
  insertEnrolmentPrices(
    job: Pick<ImportJob, "tenantId" | "branchId">,
    prices: { enrolmentId: string; agreedPriceVnd: number; listPriceVnd: number | null }[],
    createdBy: string,
  ): Promise<void>;
  /**
   * Sets a student of the branch to enrolled, clearing the leaving reason. Returns the previous
   * status (unchanged when already enrolled), or null when the student is not visible.
   */
  enrolStudent(tenantId: string, studentId: string): Promise<PreviousStudentStatus | null>;
  /**
   * #271 (defaults row 147): moves the student's lead to enrolled like a manual enrolment (the
   * caller has locked the student). Not moved when there is no lead or it is already enrolled.
   */
  markLeadEnrolled(studentId: string, importJobId: string): Promise<LeadEnrolledResult>;
  /** #271: puts a lead the job moved back, unless it changed since (see undoLeadEnrolled). */
  undoLeadEnrolled(studentId: string, undo: LeadUndoData, importJobId: string): Promise<LeadRestoreResult>;

  // Undo (#31), all in the request's one transaction, in the order of undoImport().
  /** Recent committed and undone jobs the caller can see (row-level security: their branches); `kinds` narrows them. */
  listHistory(tenantId: string, opts: { limit: number; kinds?: readonly ImportKind[] }): Promise<ImportHistoryItem[]>;
  /** Records of the job that were used since the commit (locks them until the transaction ends). */
  usedRecords(tenantId: string, jobId: string): Promise<UsedRecord[]>;
  /** committed -> undone; false when not committed (or refused). */
  setJobUndone(tenantId: string, jobId: string): Promise<boolean>;
  undoRows(tenantId: string, jobId: string): Promise<UndoRow[]>;
  /** Each returns how many rows it removed or changed (row-level security skips refused rows). */
  deleteJobEnrolments(tenantId: string, jobId: string): Promise<number>;
  restoreStudentStatus(tenantId: string, studentId: string, previous: PreviousStudentStatus): Promise<boolean>;
  deleteJobStudents(tenantId: string, jobId: string): Promise<number>;
  /** Guardians the job created that no student links to any more. */
  deleteJobGuardians(tenantId: string, jobId: string): Promise<number>;
  clearStudentFields(tenantId: string, studentId: string, fields: FilledField[]): Promise<boolean>;
  markRowsUndone(tenantId: string, jobId: string): Promise<number>;
  setUndoSummary(tenantId: string, jobId: string, summary: JobSummary): Promise<void>;

  // Payment imports (#87, migration 0048), under the caller's row-level security.
  /** The tenant's payments.record_roles (the default list when the setting is absent). */
  paymentRecordRoles(tenantId: string): Promise<readonly string[]>;
  /**
   * Plain branch-scoped reads for the check (not app_import_match_students, which refuses the
   * accountant): these students' enrolments at the branch with agreed price and paid so far, their
   * payments not voided (days in `timeZone`), and which of these receipt numbers the branch already uses.
   */
  paymentFacts(
    tenantId: string,
    branchId: string,
    studentIds: string[],
    receiptNumbers: string[],
    timeZone: string,
  ): Promise<PaymentFacts>;
  /**
   * Writes the payments of a committed payments job (the job must be set committed first), in the
   * order given (the caller sorts by enrolment id, then row number), through app_import_payment().
   * The database also marks each row imported with its payment.
   */
  commitPayments(job: Pick<ImportJob, "id" | "tenantId">, payments: NewImportedPayment[]): Promise<{ rowNumber: number; paymentId: string }[]>;
  /** Deletes the payments of an undone payments job; returns how many (the caller compares). */
  deleteJobPayments(tenantId: string, jobId: string): Promise<number>;

  // Syllabus imports (#91, migration 0025). The database implementation only: the demo wizard
  // (memory repository) offers no syllabus kind.
  syllabusCourse(tenantId: string, courseId: string, opts: { classOutside: boolean }): Promise<SyllabusCourse | null>;
  /** The course's lessons now, and how many are linked to a taught session or a lesson report. */
  syllabusLessonCounts(tenantId: string, courseId: string): Promise<{ existing: number; taught: number }>;
  setSyllabusMode(tenantId: string, jobId: string, mode: SyllabusImportMode): Promise<boolean>;
  /**
   * Writes the lessons of a committed syllabus job (the job must be set committed first):
   * append after the last lesson, or replace every lesson (the removed ones go to the job's
   * undo data). Sessions not yet taught follow by number. Returns the created ids by row.
   */
  commitSyllabus(
    job: Pick<ImportJob, "id" | "tenantId" | "courseId">,
    mode: SyllabusImportMode,
    lessons: NewImportedLesson[],
  ): Promise<{ created: { rowNumber: number; id: string }[]; removed: number; relinked: number }>;
  /** Removes an undone syllabus job's lessons and restores the ones it replaced. */
  undoSyllabus(job: Pick<ImportJob, "id" | "tenantId" | "courseId">): Promise<{ removed: number; restored: number; relinked: number }>;

  // Teacher and room imports (#177, migration 0175), under the caller's row-level security.
  /** The branch's room names, lower case. */
  branchRoomNames(tenantId: string, branchId: string): Promise<string[]>;
  /** Teachers of the whole center that carry one of these phones or emails (at most 1000 each; app_import_match_teachers). */
  matchTeachers(branchId: string, phones: string[], emails: string[]): Promise<TeacherContactMatch[]>;
  /** Every teacher of the center with the names of their branches (staff read teacher and teacher_branch center-wide), and whether they teach at `branchId`. */
  teacherDirectory(tenantId: string, branchId: string): Promise<(TeacherDirectoryEntry & { atBranch: boolean })[]>;
  /** Stores what staff chose for a row: the action, the teacher it names (link rows) and corrections. */
  setRowChoice(tenantId: string, jobId: string, rowNumber: number, choice: { action: RowAction; teacherId: string | null; corrections?: Record<string, unknown> | null }): Promise<void>;
  /** Creates the rooms of a committed rooms job (the job must be set committed first), labelled with it; `ctx` for the room service's own checks and audit. */
  insertRooms(ctx: PermissionContext, job: Pick<ImportJob, "id" | "tenantId" | "branchId">, rooms: NewImportedRoom[]): Promise<{ id: string }[]>;
  /** Creates the teachers of a committed teachers job at the job's branch, with their contact, labelled with the job. */
  insertTeachers(ctx: PermissionContext, job: Pick<ImportJob, "id" | "tenantId" | "branchId">, teachers: NewImportedTeacher[]): Promise<{ id: string }[]>;
  /** Links a row staff set to "link" (app_import_link_teacher): adds the branch, fills empty contact fields, writes the row's result. */
  linkTeacher(jobId: string, rowNumber: number, contact: { phone: string | null; email: string | null }): Promise<TeacherLinkResult>;
  /** Undo of a teachers job, after it is set undone: takes back the links, then removes the created teachers. */
  undoTeachers(job: Pick<ImportJob, "id" | "tenantId">): Promise<{ matchesUndone: number; removed: number }>;
  /** Undo of a rooms job, after it is set undone: removes the created rooms; returns how many. */
  undoRooms(job: Pick<ImportJob, "id" | "tenantId">): Promise<number>;

  // Class imports (#177), under the caller's row-level security.
  /** Active rooms of the branch. */
  branchRooms(tenantId: string, branchId: string): Promise<BranchRoom[]>;
  /** Classes of the branch whose code is one of `codes` (case ignored); the roster is as of `today`. */
  branchClasses(tenantId: string, branchId: string, codes: string[], today: string): Promise<BranchClass[]>;
  /** Active enrolments at the branch of these students. */
  activeEnrolmentsOf(tenantId: string, branchId: string, studentIds: string[]): Promise<{ studentId: string; enrolmentId: string; courseId: string }[]>;
  /** Closed days of the center and of the branch. */
  branchClosures(tenantId: string, branchId: string): Promise<Closure[]>;
  /** The roles that may go on despite a teacher or student clash (`schedule.clash_override_roles`). */
  clashOverrideRoles(): Promise<readonly string[]>;
  /** The #100 clash checks for the classes of the file: sessions planned, teacher, room, student, closed day. Writes nothing. */
  classClashes(ctx: PermissionContext, job: Pick<ImportJob, "branchId">, query: ClassClashQuery): Promise<ClassFinding[]>;
  /** Creates the classes of a committed classes job, in order, with their patterns and sessions (createClass, labelled with the job). `ok: false`: one was refused (the check no longer holds). */
  insertClasses(ctx: PermissionContext, job: Pick<ImportJob, "id" | "tenantId" | "branchId">, classes: NewImportedClass[]): Promise<{ ok: true; classes: ImportedClass[] } | { ok: false }>;
  /** Places students in classes (the roster service, as the roster screen does); returns each place created. */
  placeStudents(ctx: PermissionContext, job: Pick<ImportJob, "id" | "tenantId" | "branchId">, groups: ClassPlacement[]): Promise<{ ok: true; places: { enrolmentId: string; classEnrolmentId: string }[] } | { ok: false }>;
  /** Undo of a classes job, after it is set undone: removes the places the rows made, then the classes the job created. */
  undoClasses(job: Pick<ImportJob, "id" | "tenantId">, placeIds: string[]): Promise<{ placesRemoved: number; classesRemoved: number; lessonsRemoved: number }>;
}

const EDITABLE: readonly ImportJob["status"][] = ["mapping", "validated"];

export class MemoryImportRepository implements ImportRepository {
  // Payment import test doubles: set by the test.
  recordRoles: readonly string[] = ["owner", "branch_manager", "accountant", "sales"];
  facts: PaymentFacts = { enrolments: [], payments: [], usedReceiptNumbers: new Set() };
  importedPayments: (NewImportedPayment & { paymentId: string; importJobId: string })[] = [];
  async paymentRecordRoles() {
    return this.recordRoles;
  }
  async paymentFacts(_t: string, _b: string, studentIds: string[]): Promise<PaymentFacts> {
    const enrolments = this.facts.enrolments.filter((e) => studentIds.includes(e.studentId));
    const ids = new Set(enrolments.map((e) => e.id));
    return { enrolments, payments: this.facts.payments.filter((p) => ids.has(p.enrolmentId)), usedReceiptNumbers: this.facts.usedReceiptNumbers };
  }
  async commitPayments(job: Pick<ImportJob, "id">, payments: NewImportedPayment[]) {
    if (this.failInsert) throw new Error("insert failed");
    return payments.map((p) => {
      const paymentId = crypto.randomUUID();
      this.importedPayments.push({ ...p, paymentId, importJobId: job.id });
      this.outcomes.set(job.id, [
        ...(this.outcomes.get(job.id) ?? []),
        { rowNumber: p.rowNumber, status: "imported", studentId: null, guardianId: null, enrolmentId: p.enrolmentId, undoData: null },
      ]);
      return { rowNumber: p.rowNumber, paymentId };
    });
  }
  async deleteJobPayments(_t: string, jobId: string) {
    const before = this.importedPayments.length;
    this.importedPayments = this.importedPayments.filter((p) => p.importJobId !== jobId);
    return before - this.importedPayments.length;
  }

  async syllabusCourse(): Promise<SyllabusCourse | null> {
    return null;
  }
  async syllabusLessonCounts(): Promise<{ existing: number; taught: number }> {
    throw new Error("syllabus imports need the database");
  }
  async setSyllabusMode(): Promise<boolean> {
    throw new Error("syllabus imports need the database");
  }
  async commitSyllabus(): Promise<{ created: { rowNumber: number; id: string }[]; removed: number; relinked: number }> {
    throw new Error("syllabus imports need the database");
  }
  async undoSyllabus(): Promise<{ removed: number; restored: number; relinked: number }> {
    throw new Error("syllabus imports need the database");
  }

  // Teacher and room import test doubles (#177): set by the test.
  roomNames: string[] = [];
  teacherMatches: TeacherContactMatch[] = [];
  directory: (TeacherDirectoryEntry & { atBranch?: boolean })[] = [];
  rooms: (NewImportedRoom & { id: string; importJobId: string })[] = [];
  teachers: (NewImportedTeacher & { id: string; importJobId: string })[] = [];
  linked: { jobId: string; rowNumber: number; teacherId: string }[] = [];
  async branchRoomNames() {
    return this.roomNames;
  }
  async matchTeachers(_b: string, phones: string[], emails: string[]) {
    if (phones.length > 1000 || emails.length > 1000) throw new Error("too many values");
    return this.teacherMatches.filter((m) => (m.matchedPhone && phones.includes(m.matchedPhone)) || (m.matchedEmail && emails.includes(m.matchedEmail)));
  }
  async teacherDirectory() {
    return this.directory.map((t) => ({ ...t, atBranch: t.atBranch ?? true }));
  }
  async setRowChoice(_t: string, jobId: string, rowNumber: number, choice: { action: RowAction; teacherId: string | null; corrections?: Record<string, unknown> | null }) {
    const r = this.rows.get(jobId)?.find((x) => x.rowNumber === rowNumber);
    if (!r) return;
    r.action = choice.action;
    r.teacherId = choice.teacherId;
    if (choice.corrections !== undefined) r.corrections = choice.corrections;
  }
  async insertRooms(_ctx: PermissionContext, job: Pick<ImportJob, "id">, rooms: NewImportedRoom[]) {
    if (this.failInsert) throw new Error("insert failed");
    return rooms.map((r) => {
      const id = crypto.randomUUID();
      this.rooms.push({ ...r, id, importJobId: job.id });
      return { id };
    });
  }
  async insertTeachers(_ctx: PermissionContext, job: Pick<ImportJob, "id">, teachers: NewImportedTeacher[]) {
    if (this.failInsert) throw new Error("insert failed");
    return teachers.map((t) => {
      const id = crypto.randomUUID();
      this.teachers.push({ ...t, id, importJobId: job.id });
      return { id };
    });
  }
  async linkTeacher(jobId: string, rowNumber: number, contact: { phone: string | null; email: string | null }): Promise<TeacherLinkResult> {
    const row = this.rows.get(jobId)?.find((x) => x.rowNumber === rowNumber);
    if (!row?.teacherId) throw new Error("not a link row");
    this.linked.push({ jobId, rowNumber, teacherId: row.teacherId });
    this.outcomes.set(jobId, [
      ...(this.outcomes.get(jobId) ?? []),
      { rowNumber, status: "imported", studentId: null, guardianId: null, teacherId: row.teacherId, undoData: { linked: true, branchAdded: true, loginBranchAdded: false, filled: [] } },
    ]);
    return { teacherId: row.teacherId, branchAdded: true, loginBranchAdded: false, filled: [contact.phone ? "phone" : null, contact.email ? "email" : null].filter((x): x is "phone" | "email" => x !== null) };
  }
  async undoTeachers(job: Pick<ImportJob, "id">) {
    const matchesUndone = this.linked.filter((l) => l.jobId === job.id).length;
    this.linked = this.linked.filter((l) => l.jobId !== job.id);
    const before = this.teachers.length;
    this.teachers = this.teachers.filter((t) => t.importJobId !== job.id);
    return { matchesUndone, removed: before - this.teachers.length };
  }
  async undoRooms(job: Pick<ImportJob, "id">) {
    const before = this.rooms.length;
    this.rooms = this.rooms.filter((r) => r.importJobId !== job.id);
    return before - this.rooms.length;
  }


  // Class import test doubles (#177): set by the test.
  roomList: BranchRoom[] = [];
  classList: BranchClass[] = [];
  activeEnrolmentList: { studentId: string; enrolmentId: string; courseId: string }[] = [];
  closures: Closure[] = [];
  overrideRoles: readonly string[] = ["owner", "branch_manager"];
  clashFindings: ClassFinding[] = [];
  lastClashQuery: ClassClashQuery | null = null;
  createdClasses: (NewImportedClass & { id: string; importJobId: string })[] = [];
  /** Lessons each created class gets, and the day of its first one. */
  lessonsPerClass = 10;
  firstLessonDate: string | null = null;
  places: { id: string; classId: string; enrolmentId: string; joinedOn: string; capacityReason: OverrideReasonCode | null; clashReason: ClashOverrideReasonCode | null; importJobId: string }[] = [];
  async branchRooms() {
    return this.roomList;
  }
  async branchClasses(_t: string, _b: string, codes: string[]) {
    const wanted = new Set(codes.map((c) => c.toLowerCase()));
    return this.classList.filter((c) => wanted.has(c.code.toLowerCase()));
  }
  async activeEnrolmentsOf(_t: string, _b: string, studentIds: string[]) {
    return this.activeEnrolmentList.filter((e) => studentIds.includes(e.studentId));
  }
  async branchClosures() {
    return this.closures;
  }
  async clashOverrideRoles() {
    return this.overrideRoles;
  }
  async classClashes(_ctx: PermissionContext, _job: unknown, query: ClassClashQuery) {
    this.lastClashQuery = query;
    // As the database does: findings only for the classes it is asked about.
    const asked = new Set([...query.planned, ...query.existing].map((c) => c.code.toLowerCase()));
    return this.clashFindings.filter((f) => asked.has(f.code));
  }
  async insertClasses(_ctx: PermissionContext, job: Pick<ImportJob, "id">, classes: NewImportedClass[]) {
    if (this.failInsert) throw new Error("insert failed");
    return {
      ok: true as const,
      classes: classes.map((c): ImportedClass => {
        const id = crypto.randomUUID();
        this.createdClasses.push({ ...c, id, importJobId: job.id });
        return { rowNumber: c.rowNumber, id, lessonsPlanned: c.plan.scheduleLater ? 0 : this.lessonsPerClass, firstDate: c.plan.scheduleLater ? null : this.firstLessonDate };
      }),
    };
  }
  async placeStudents(_ctx: PermissionContext, job: Pick<ImportJob, "id">, groups: ClassPlacement[]) {
    if (this.failInsert) throw new Error("insert failed");
    const places = groups.flatMap((g) =>
      g.enrolmentIds.map((enrolmentId) => {
        const id = crypto.randomUUID();
        this.places.push({ id, classId: g.classId, enrolmentId, joinedOn: g.joinedOn, capacityReason: g.capacityReason, clashReason: g.clashReason, importJobId: job.id });
        return { enrolmentId, classEnrolmentId: id };
      }),
    );
    return { ok: true as const, places };
  }
  async undoClasses(job: Pick<ImportJob, "id">, placeIds: string[]) {
    const placesBefore = this.places.length;
    this.places = this.places.filter((p) => !placeIds.includes(p.id));
    const mine = this.createdClasses.filter((c) => c.importJobId === job.id);
    this.createdClasses = this.createdClasses.filter((c) => c.importJobId !== job.id);
    return { placesRemoved: placesBefore - this.places.length, classesRemoved: mine.length, lessonsRemoved: mine.reduce((n, c) => n + (c.plan.scheduleLater ? 0 : this.lessonsPerClass), 0) };
  }

  private jobs = new Map<string, ImportJob>();
  private mappings = new Map<string, SavedMapping>();

  async createJob(job: NewImportJob) {
    this.jobs.set(job.id, { ...job, courseId: job.courseId ?? null, status: "mapping", mapping: null, summary: null, syllabusMode: null });
  }

  async getJob(tenantId: string, id: string) {
    const job = this.jobs.get(id);
    return job && job.tenantId === tenantId ? { ...job } : null;
  }

  async setJobMapping(tenantId: string, id: string, mapping: ColumnMapping) {
    const job = this.jobs.get(id);
    if (!job || job.tenantId !== tenantId || !EDITABLE.includes(job.status)) return false;
    // A new mapping invalidates an earlier check.
    this.jobs.set(id, { ...job, mapping: [...mapping], status: "mapping", summary: null });
    this.rows.delete(id);
    return true;
  }

  async findMapping(tenantId: string, branchId: string, kind: ImportKind, headerSignature: string) {
    return this.mappings.get(`${tenantId}\n${branchId}\n${kind}\n${headerSignature}`) ?? null;
  }

  async saveMapping(m: SavedMapping) {
    this.mappings.set(`${m.tenantId}\n${m.branchId}\n${m.kind}\n${m.headerSignature}`, m);
  }

  // Test double for the check: existing students and codes are set by the test.
  existing: ExistingMatch[] = [];
  taken = new Set<string>();
  private rows = new Map<string, StoredRow[]>();
  summaries = new Map<string, CheckSummary>();

  async tenantTimeZone() {
    return "Asia/Ho_Chi_Minh";
  }
  async matchStudents(phones: string[]) {
    if (phones.length > 1000) throw new Error("too many phones");
    return this.existing.filter((m) => phones.includes(m.guardianPhone));
  }
  async codesTaken(codes: string[]) {
    if (codes.length > 1000) throw new Error("too many codes");
    return codes.filter((c) => this.taken.has(c));
  }
  async replaceRows(job: Pick<ImportJob, "id">, rows: StoredRow[]) {
    this.rows.set(job.id, rows.map((r) => ({ ...r })));
  }
  async listRows(tenantId: string, jobId: string, opts: { afterRow: number; limit: number; problemsOnly: boolean }) {
    if (!(await this.getJob(tenantId, jobId))) return [];
    return (this.rows.get(jobId) ?? [])
      .filter((r) => r.rowNumber > opts.afterRow && (!opts.problemsOnly || r.problems.some((p) => p.level !== "info")))
      .slice(0, opts.limit);
  }
  async getRow(tenantId: string, jobId: string, rowNumber: number) {
    if (!(await this.getJob(tenantId, jobId))) return null;
    return this.rows.get(jobId)?.find((r) => r.rowNumber === rowNumber) ?? null;
  }
  async setRowAction(_t: string, jobId: string, rowNumber: number, action: RowAction) {
    const r = this.rows.get(jobId)?.find((x) => x.rowNumber === rowNumber);
    if (r) r.action = action;
  }
  async setJobChecked(tenantId: string, jobId: string, summary: CheckSummary) {
    const job = this.jobs.get(jobId);
    if (!job || job.tenantId !== tenantId || !EDITABLE.includes(job.status)) return false;
    this.jobs.set(jobId, { ...job, status: "validated", summary });
    this.summaries.set(jobId, summary);
    return true;
  }

  // Commit test double: created records are kept here for the test to read.
  students = new Map<string, NewImportedStudent & { id: string; branchId: string; importJobId: string | null }>();
  /** The center's own student fields in use (#172). */
  customFields: StudentFormField[] = [];
  async studentFormFields() {
    return this.customFields;
  }
  guardians = new Map<string, { id: string; fullName: string; phone: string; email: string | null; importJobId?: string }>();
  links: { studentId: string; guardianId: string }[] = [];
  outcomes = new Map<string, RowOutcome[]>();
  /** Students the caller may fill (stand-in for row-level security). */
  visibleStudents = new Set<string>();
  private codeCounter = 0;
  /** Makes the next insert fail, to test all-or-nothing handling. */
  failInsert = false;

  async lockJob(tenantId: string, jobId: string) {
    return this.getJob(tenantId, jobId);
  }
  async lockTenantImports() {}
  async setJobCommitted(tenantId: string, jobId: string) {
    const job = this.jobs.get(jobId);
    if (!job || job.tenantId !== tenantId || job.status !== "validated") return false;
    this.jobs.set(jobId, { ...job, status: "committed" });
    return true;
  }
  async nextStudentCodes(count: number) {
    const out: string[] = [];
    while (out.length < count) {
      const code = `HV${String(++this.codeCounter).padStart(6, "0")}`;
      if (!this.taken.has(code)) out.push(code);
    }
    return out;
  }
  async insertGuardians(job: Pick<ImportJob, "id">, gs: { fullName: string; phone: string; email: string | null }[]) {
    return gs.map((g) => {
      const id = crypto.randomUUID();
      this.guardians.set(id, { id, ...g, importJobId: job.id });
      return { id, phone: g.phone };
    });
  }
  async insertStudents(job: Pick<ImportJob, "id" | "tenantId" | "branchId">, ss: NewImportedStudent[]) {
    if (this.failInsert) throw new Error("insert failed");
    return ss.map((st) => {
      const id = crypto.randomUUID();
      this.students.set(id, { ...st, id, branchId: job.branchId, importJobId: job.id });
      this.taken.add(st.studentCode);
      return { id, studentCode: st.studentCode };
    });
  }
  async linkGuardians(_t: string, links: { studentId: string; guardianId: string }[]) {
    this.links.push(...links);
  }
  async fillStudent(_t: string, studentId: string, values: FillValues, customFields: Record<string, CustomFieldValue> = {}) {
    const st = this.students.get(studentId);
    if (!st || !this.visibleStudents.has(studentId)) return null;
    const filled: FilledField[] = (Object.keys(values) as ImportFillableField[]).filter((f) => st[f] == null && values[f]);
    for (const f of filled as ImportFillableField[]) st[f] = values[f]!;
    const have = st.customFields ?? {};
    const keys = Object.keys(customFields).filter((k) => !(k in have));
    if (keys.length > 0) st.customFields = { ...have, ...Object.fromEntries(keys.map((k) => [k, customFields[k]])) };
    return [...filled, ...keys.map((k) => customTarget(k))];
  }
  async writeRowOutcomes(_t: string, jobId: string, outcomes: RowOutcome[]) {
    this.outcomes.set(jobId, [...(this.outcomes.get(jobId) ?? []), ...outcomes]);
  }
  async setCommitSummary(_t: string, jobId: string, summary: JobSummary) {
    const job = this.jobs.get(jobId);
    if (job) this.jobs.set(jobId, { ...job, summary });
  }
  async setJobFailed(_t: string, jobId: string) {
    const job = this.jobs.get(jobId);
    if (job && job.status === "validated") this.jobs.set(jobId, { ...job, status: "failed" });
  }
  async listCommittedRows(_t: string, jobId: string, opts: { afterRow: number; limit: number }) {
    return (this.outcomes.get(jobId) ?? [])
      .filter((o) => o.rowNumber > opts.afterRow)
      .sort((a, b) => a.rowNumber - b.rowNumber)
      .slice(0, opts.limit)
      .map((o): CommittedRow => {
        const st = o.studentId ? this.students.get(o.studentId) : undefined;
        return {
          rowNumber: o.rowNumber,
          outcome: o.status === "skipped" ? "skipped" : o.undoData && "filled" in o.undoData ? "filled" : "created",
          studentId: o.studentId,
          studentFullName: st?.fullName ?? null,
          studentCode: st?.studentCode ?? null,
        };
      });
  }

  // Enrolment import test doubles: set by the test.
  branchStudentList: (BranchStudent & { branchId: string })[] = [];
  courses: ActiveCourse[] = [];
  enrolments = new Map<string, NewImportedEnrolment & { id: string; importJobId: string }>();
  prices: { enrolmentId: string; agreedPriceVnd: number; listPriceVnd: number | null }[] = [];

  async branchStudents(_t: string, branchId: string, codes: string[], phones: string[]) {
    return this.branchStudentList
      .filter((s) => s.branchId === branchId && (codes.includes(s.studentCode) || s.guardianPhones.some((p) => phones.includes(p))))
      .map((s) => ({
        id: s.id,
        studentCode: s.studentCode,
        fullName: s.fullName,
        status: s.status,
        guardianPhones: s.guardianPhones.filter((p) => phones.includes(p)),
      }));
  }
  async activeCourses() {
    return this.courses;
  }
  /** Overdue tuition by student id for the in-memory double (tests set it). */
  overdueByStudent = new Map<string, number>();
  async overdueBlocking(_t: string, studentIds: string[]) {
    return new Map([...this.overdueByStudent].filter(([id]) => studentIds.includes(id)));
  }
  async enrolmentsOf(_t: string, studentIds: string[]) {
    return [...this.enrolments.values()].filter((e) => studentIds.includes(e.studentId)).map(({ studentId, courseId, startDate }) => ({ studentId, courseId, startDate }));
  }
  async insertEnrolments(job: Pick<ImportJob, "id">, es: NewImportedEnrolment[]) {
    if (this.failInsert) throw new Error("insert failed");
    return es.map((e) => {
      const id = crypto.randomUUID();
      this.enrolments.set(id, { ...e, id, importJobId: job.id });
      return { id };
    });
  }
  async insertEnrolmentPrices(_j: unknown, prices: { enrolmentId: string; agreedPriceVnd: number; listPriceVnd: number | null }[]) {
    this.prices.push(...prices);
  }
  // Undo test doubles (the database rules are tested in tests/db/import-undo*.test.ts).
  used: UsedRecord[] = [];
  async listHistory(tenantId: string, opts?: { kinds?: readonly ImportKind[] }) {
    return [...this.jobs.values()]
      .filter((j) => j.tenantId === tenantId && (j.status === "committed" || j.status === "undone") && (!opts?.kinds || opts.kinds.includes(j.kind)))
      .map((j): ImportHistoryItem => ({
        id: j.id,
        branchId: j.branchId,
        kind: j.kind,
        fileName: j.fileName,
        status: j.status,
        createdAt: j.createdAt,
        committedAt: null,
        undoneAt: null,
        committed: j.summary?.committed ?? null,
      }));
  }
  async usedRecords() {
    return this.used;
  }
  async setJobUndone(tenantId: string, jobId: string) {
    const job = this.jobs.get(jobId);
    if (!job || job.tenantId !== tenantId || job.status !== "committed") return false;
    this.jobs.set(jobId, { ...job, status: "undone" });
    return true;
  }
  async undoRows(_t: string, jobId: string): Promise<UndoRow[]> {
    return (this.outcomes.get(jobId) ?? [])
      .filter((o) => o.status === "imported")
      .map((o) => ({ rowNumber: o.rowNumber, studentId: o.studentId, guardianId: o.guardianId, enrolmentId: o.enrolmentId ?? null, teacherId: o.teacherId ?? null, roomId: o.roomId ?? null, classId: o.classId ?? null, classEnrolmentId: o.classEnrolmentId ?? null, undoData: o.undoData }));
  }
  async deleteJobEnrolments(_t: string, jobId: string) {
    const ids = [...this.enrolments.values()].filter((e) => e.importJobId === jobId).map((e) => e.id);
    for (const id of ids) this.enrolments.delete(id);
    return ids.length;
  }
  async restoreStudentStatus(_t: string, studentId: string, previous: PreviousStudentStatus) {
    const st = this.branchStudentList.find((s) => s.id === studentId);
    if (!st || st.status !== "enrolled") return false;
    st.status = previous.status;
    return true;
  }
  async deleteJobStudents(_t: string, jobId: string) {
    const ids = [...this.students.values()].filter((st) => st.importJobId === jobId).map((st) => st.id);
    for (const id of ids) this.students.delete(id);
    this.links = this.links.filter((l) => !ids.includes(l.studentId));
    return ids.length;
  }
  async deleteJobGuardians(_t: string, jobId: string) {
    const ids = [...this.guardians.values()]
      .filter((g) => g.importJobId === jobId && !this.links.some((l) => l.guardianId === g.id))
      .map((g) => g.id);
    for (const id of ids) this.guardians.delete(id);
    return ids.length;
  }
  async clearStudentFields(_t: string, studentId: string, fields: FilledField[]) {
    const st = this.students.get(studentId);
    if (!st) return false;
    for (const f of fields) {
      if (isCustomTarget(f)) {
        const rest = { ...(st.customFields ?? {}) };
        delete rest[customKeyOf(f)];
        st.customFields = rest;
      } else st[f] = null;
    }
    return true;
  }
  async markRowsUndone(_t: string, jobId: string) {
    return (this.outcomes.get(jobId) ?? []).filter((o) => o.status === "imported").length;
  }
  async setUndoSummary(_t: string, jobId: string, summary: JobSummary) {
    const job = this.jobs.get(jobId);
    if (job) this.jobs.set(jobId, { ...job, summary });
  }

  async enrolStudent(_t: string, studentId: string): Promise<PreviousStudentStatus | null> {
    const st = this.branchStudentList.find((s) => s.id === studentId);
    if (!st) return null;
    const previous: PreviousStudentStatus = { status: st.status, leavingReason: st.status === "left" ? "other" : null, leavingNote: null };
    st.status = "enrolled";
    return previous;
  }

  /** Leads by student id and the latest stage-change event id (tests set them; a person's move sets a new event). */
  leads = new Map<string, { stage: LeadStage; lostReason: LeadLostReason | null; lastEventId: string | null }>();
  /** Calls made, in order, to check the student id ordering. */
  leadCalls: string[] = [];
  async markLeadEnrolled(studentId: string): Promise<LeadEnrolledResult> {
    this.leadCalls.push(studentId);
    const l = this.leads.get(studentId);
    if (!l || l.stage === "enrolled") return { moved: false };
    const eventId = crypto.randomUUID();
    const moved: LeadEnrolledResult = { moved: true, eventId, fromStage: l.stage, lostReason: l.lostReason };
    this.leads.set(studentId, { stage: "enrolled", lostReason: null, lastEventId: eventId });
    return moved;
  }
  async undoLeadEnrolled(studentId: string, undo: LeadUndoData): Promise<LeadRestoreResult> {
    const l = this.leads.get(studentId);
    if (!l) return { restored: false, reason: "not_found" };
    if (l.stage !== "enrolled" || l.lastEventId !== undo.eventId) return { restored: false, reason: "moved" };
    if ([...this.enrolments.values()].some((e) => e.studentId === studentId && e.status === "active")) return { restored: false, reason: "still_enrolled" };
    const eventId = crypto.randomUUID();
    this.leads.set(studentId, { stage: undo.fromStage, lostReason: undo.lostReason, lastEventId: eventId });
    return { restored: true, eventId };
  }
}

export class DbImportRepository implements ImportRepository {
  constructor(
    private readonly tx: Tx,
    /** For the audit entries the leads service writes (#271). */
    private readonly request?: AuditRequest,
  ) {}

  async createJob(job: NewImportJob) {
    await this.tx.insert(importJob).values({
      id: job.id,
      tenantId: job.tenantId,
      branchId: job.branchId,
      createdBy: job.createdBy,
      kind: job.kind,
      courseId: job.courseId ?? null,
      status: "mapping",
      fileKey: job.fileKey,
      fileName: job.fileName,
      headers: job.headers,
      totalRows: job.totalRows,
      createdAt: job.createdAt,
    });
  }

  async getJob(tenantId: string, id: string): Promise<ImportJob | null> {
    const [row] = await this.tx
      .select()
      .from(importJob)
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, id)));
    if (!row) return null;
    return {
      id: row.id,
      tenantId: row.tenantId,
      branchId: row.branchId,
      createdBy: row.createdBy,
      kind: row.kind,
      courseId: row.courseId,
      syllabusMode: row.syllabusMode,
      status: row.status,
      fileKey: row.fileKey,
      fileName: row.fileName,
      headers: row.headers,
      totalRows: row.totalRows,
      mapping: (row.mapping as ColumnMapping | null) ?? null,
      summary: (row.summary as JobSummary | null) ?? null,
      createdAt: row.createdAt,
    };
  }

  async setJobMapping(tenantId: string, id: string, mapping: ColumnMapping) {
    // Row-level security and the status guard decide; only jobs still being prepared change.
    const updated = await this.tx
      .update(importJob)
      .set({ mapping, status: "mapping", summary: null })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, id), inEditable()))
      .returning({ id: importJob.id });
    if (updated.length !== 1) return false;
    // An earlier check's rows no longer apply.
    await this.tx.delete(importRow).where(and(eq(importRow.tenantId, tenantId), eq(importRow.importJobId, id)));
    return true;
  }

  async findMapping(tenantId: string, branchId: string, kind: ImportKind, headerSignature: string): Promise<SavedMapping | null> {
    const [row] = await this.tx
      .select()
      .from(importMapping)
      .where(
        and(
          eq(importMapping.tenantId, tenantId),
          eq(importMapping.branchId, branchId),
          eq(importMapping.kind, kind),
          eq(importMapping.headerSignature, headerSignature),
        ),
      );
    if (!row) return null;
    return {
      tenantId: row.tenantId,
      branchId: row.branchId,
      kind: row.kind,
      headerSignature: row.headerSignature,
      headers: row.headers,
      mapping: row.mapping as ColumnMapping,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
    };
  }

  async saveMapping(m: SavedMapping) {
    await this.tx
      .insert(importMapping)
      .values({
        tenantId: m.tenantId,
        branchId: m.branchId,
        kind: m.kind,
        headerSignature: m.headerSignature,
        headers: m.headers,
        mapping: m.mapping,
        updatedBy: m.updatedBy,
      })
      .onConflictDoUpdate({
        target: [importMapping.tenantId, importMapping.branchId, importMapping.kind, importMapping.headerSignature],
        set: { headers: m.headers, mapping: m.mapping, updatedBy: m.updatedBy },
      });
  }

  async tenantTimeZone(tenantId: string) {
    const [row] = await this.tx.select({ tz: tenant.timeZone }).from(tenant).where(eq(tenant.id, tenantId));
    return row?.tz ?? "Asia/Ho_Chi_Minh";
  }

  async matchStudents(phones: string[]): Promise<ExistingMatch[]> {
    if (phones.length === 0) return [];
    // Its own statement: the function widens the branch list for its one query (0007 migration).
    const rows = (await this.tx.execute(
      sql`select * from app_import_match_students(${textArray(phones)})`,
    )) as unknown as {
      guardian_id: string;
      guardian_phone: string;
      student_id: string | null;
      student_branch_id: string | null;
      student_full_name: string | null;
      student_code: string | null;
    }[];
    return rows.map((r) => ({
      guardianId: r.guardian_id,
      guardianPhone: r.guardian_phone,
      studentId: r.student_id,
      studentBranchId: r.student_branch_id,
      studentFullName: r.student_full_name,
      studentCode: r.student_code,
    }));
  }

  async codesTaken(codes: string[]): Promise<string[]> {
    if (codes.length === 0) return [];
    const rows = (await this.tx.execute(
      sql`select t as code from app_student_codes_taken(${textArray(codes)}) t`,
    )) as unknown as { code: string }[];
    return rows.map((r) => r.code);
  }

  async replaceRows(job: Pick<ImportJob, "id" | "tenantId" | "branchId">, rows: StoredRow[]) {
    // Two checks of one job at once would clash on the row key: the second waits here.
    await this.tx.execute(sql`select 1 from import_job where tenant_id = ${job.tenantId} and id = ${job.id} for update`);
    await this.tx.delete(importRow).where(and(eq(importRow.tenantId, job.tenantId), eq(importRow.importJobId, job.id)));
    for (let i = 0; i < rows.length; i += 500) {
      await this.tx.insert(importRow).values(
        rows.slice(i, i + 500).map((r) => ({
          tenantId: job.tenantId,
          branchId: job.branchId,
          importJobId: job.id,
          rowNumber: r.rowNumber,
          data: r.data,
          status: r.status,
          action: r.action,
          errors: r.problems,
          studentId: r.fillStudentId,
          teacherId: r.teacherId ?? null,
          corrections: r.corrections ?? null,
        })),
      );
    }
  }

  async listRows(tenantId: string, jobId: string, opts: { afterRow: number; limit: number; problemsOnly: boolean }) {
    const rows = await this.tx
      .select()
      .from(importRow)
      .where(
        and(
          eq(importRow.tenantId, tenantId),
          eq(importRow.importJobId, jobId),
          gt(importRow.rowNumber, opts.afterRow),
          opts.problemsOnly
            ? sql`exists (select 1 from jsonb_array_elements(${importRow.errors}) p where p->>'level' <> 'info')`
            : undefined,
        ),
      )
      .orderBy(asc(importRow.rowNumber))
      .limit(opts.limit);
    return rows.map(toStored);
  }

  async getRow(tenantId: string, jobId: string, rowNumber: number) {
    const [row] = await this.tx
      .select()
      .from(importRow)
      .where(and(eq(importRow.tenantId, tenantId), eq(importRow.importJobId, jobId), eq(importRow.rowNumber, rowNumber)));
    return row ? toStored(row) : null;
  }

  async setRowAction(tenantId: string, jobId: string, rowNumber: number, action: RowAction) {
    await this.tx
      .update(importRow)
      .set({ action })
      .where(and(eq(importRow.tenantId, tenantId), eq(importRow.importJobId, jobId), eq(importRow.rowNumber, rowNumber)));
  }

  async setJobChecked(tenantId: string, jobId: string, summary: CheckSummary) {
    const updated = await this.tx
      .update(importJob)
      .set({ status: "validated", summary })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, jobId), inEditable()))
      .returning({ id: importJob.id });
    return updated.length === 1;
  }
  async lockJob(tenantId: string, jobId: string) {
    await this.tx.execute(sql`select 1 from import_job where tenant_id = ${tenantId} and id = ${jobId} for update`);
    return this.getJob(tenantId, jobId);
  }

  async lockTenantImports(tenantId: string) {
    // Transaction-scoped advisory lock, keyed by tenant (no rows of other tenants involved).
    await this.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`import_commit:${tenantId}`}, 0))`);
  }

  async setJobCommitted(tenantId: string, jobId: string) {
    // The status guard stamps committed_at / committed_by and freezes the job afterwards.
    const updated = await this.tx
      .update(importJob)
      .set({ status: "committed" })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, jobId), eq(importJob.status, "validated")))
      .returning({ id: importJob.id });
    return updated.length === 1;
  }

  async nextStudentCodes(count: number) {
    if (count === 0) return [];
    const [row] = (await this.tx.execute(sql`select app_next_student_codes(${count}::int) as codes`)) as unknown as {
      codes: string[];
    }[];
    return row?.codes ?? [];
  }

  async insertGuardians(job: Pick<ImportJob, "id" | "tenantId">, gs: { fullName: string; phone: string; email: string | null }[]) {
    const out: { id: string; phone: string }[] = [];
    for (let i = 0; i < gs.length; i += 500) {
      out.push(
        ...(await this.tx
          .insert(guardian)
          .values(
            gs.slice(i, i + 500).map((g) => ({ tenantId: job.tenantId, fullName: g.fullName, phone: g.phone, email: g.email, importJobId: job.id })),
          )
          // A new parent always has a phone (NULL only on a merged parent, guardian_merged_check, #171).
          .returning({ id: guardian.id, phone: sql<string>`${guardian.phone}` })),
      );
    }
    return out;
  }

  async insertStudents(job: Pick<ImportJob, "id" | "tenantId" | "branchId">, ss: NewImportedStudent[]) {
    const out: { id: string; studentCode: string }[] = [];
    for (let i = 0; i < ss.length; i += 500) {
      out.push(
        ...(await this.tx
          .insert(student)
          .values(
            ss.slice(i, i + 500).map((st) => ({
              tenantId: job.tenantId,
              branchId: job.branchId,
              studentCode: st.studentCode,
              status: st.status,
              leavingReason: st.leavingReason,
              fullName: st.fullName,
              dateOfBirth: st.dateOfBirth,
              school: st.school,
              grade: st.grade,
              level: st.level,
              learningGoal: st.learningGoal,
              phone: st.phone,
              ...(st.customFields && Object.keys(st.customFields).length > 0 ? { customFields: st.customFields as CustomFieldValues } : {}),
              importJobId: job.id,
            })),
          )
          .returning({ id: student.id, studentCode: student.studentCode })),
      );
    }
    return out;
  }

  async linkGuardians(tenantId: string, links: { studentId: string; guardianId: string }[]) {
    for (let i = 0; i < links.length; i += 500) {
      // The file does not say who the parent is: "other", the student's only (primary) contact.
      await this.tx.insert(studentGuardian).values(
        links.slice(i, i + 500).map((l) => ({ tenantId, studentId: l.studentId, guardianId: l.guardianId, relationship: "other" as const, isPrimary: true })),
      );
    }
  }

  async studentFormFields() {
    return studentFormFields(this.tx);
  }

  async fillStudent(tenantId: string, studentId: string, values: FillValues, customFields: Record<string, CustomFieldValue> = {}) {
    const [current] = await this.tx
      .select({
        dateOfBirth: student.dateOfBirth,
        school: student.school,
        grade: student.grade,
        level: student.level,
        learningGoal: student.learningGoal,
        phone: student.phone,
        customFields: student.customFields,
      })
      .from(student)
      .where(and(eq(student.tenantId, tenantId), eq(student.id, studentId)))
      .for("update");
    if (!current) return null;
    const filled = (Object.keys(values) as ImportFillableField[]).filter((f) => current[f] === null && values[f]);
    // Only the keys the student has no value for (a removed field's value counts: it is kept, not replaced).
    const have = current.customFields ?? {};
    const keys = Object.keys(customFields).filter((k) => !(k in have));
    if (filled.length === 0 && keys.length === 0) return [];
    await this.tx
      .update(student)
      .set({
        ...Object.fromEntries(filled.map((f) => [f, values[f]])),
        ...(keys.length > 0 ? { customFields: customFieldsPatch({ set: Object.fromEntries(keys.map((k) => [k, customFields[k]])), remove: [] }) } : {}),
        version: sql`${student.version} + 1`,
      })
      .where(and(eq(student.tenantId, tenantId), eq(student.id, studentId)));
    const out: FilledField[] = [...filled, ...keys.map((k) => customTarget(k))];
    return out;
  }

  async writeRowOutcomes(tenantId: string, jobId: string, outcomes: RowOutcome[]) {
    for (let i = 0; i < outcomes.length; i += 1000) {
      const batch = outcomes.slice(i, i + 1000).map((o) => ({
        row_number: o.rowNumber,
        status: o.status,
        student_id: o.studentId,
        guardian_id: o.guardianId,
        enrolment_id: o.enrolmentId ?? null,
        syllabus_lesson_id: o.syllabusLessonId ?? null,
        teacher_id: o.teacherId ?? null,
        room_id: o.roomId ?? null,
        class_id: o.classId ?? null,
        class_enrolment_id: o.classEnrolmentId ?? null,
        undo_data: o.undoData,
      }));
      await this.tx.execute(sql`
        update import_row r
           set status = x.status, student_id = x.student_id, guardian_id = x.guardian_id,
               enrolment_id = x.enrolment_id, syllabus_lesson_id = x.syllabus_lesson_id,
               teacher_id = x.teacher_id, room_id = x.room_id, class_id = x.class_id, class_enrolment_id = x.class_enrolment_id,
               undo_data = x.undo_data
          from jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
               as x(row_number int, status text, student_id uuid, guardian_id uuid, enrolment_id uuid, syllabus_lesson_id uuid,
                    teacher_id uuid, room_id uuid, class_id uuid, class_enrolment_id uuid, undo_data jsonb)
         where r.tenant_id = ${tenantId} and r.import_job_id = ${jobId} and r.row_number = x.row_number`);
    }
  }

  async setCommitSummary(tenantId: string, jobId: string, summary: JobSummary) {
    await this.tx
      .update(importJob)
      .set({ summary })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, jobId), eq(importJob.status, "committed")));
  }

  async setJobFailed(tenantId: string, jobId: string) {
    await this.tx
      .update(importJob)
      .set({ status: "failed" })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, jobId), eq(importJob.status, "validated")));
  }

  async listCommittedRows(tenantId: string, jobId: string, opts: { afterRow: number; limit: number }) {
    const rows = await this.tx
      .select({
        rowNumber: importRow.rowNumber,
        status: importRow.status,
        undoData: importRow.undoData,
        studentId: importRow.studentId,
        studentFullName: student.fullName,
        studentCode: student.studentCode,
      })
      .from(importRow)
      .leftJoin(student, and(eq(student.tenantId, importRow.tenantId), eq(student.id, importRow.studentId)))
      .where(and(eq(importRow.tenantId, tenantId), eq(importRow.importJobId, jobId), gt(importRow.rowNumber, opts.afterRow)))
      .orderBy(asc(importRow.rowNumber))
      .limit(opts.limit);
    return rows.map((r): CommittedRow => {
      const skipped = r.status !== "imported";
      const filled = !skipped && typeof r.undoData === "object" && r.undoData !== null && "filled" in r.undoData;
      return {
        rowNumber: r.rowNumber,
        outcome: skipped ? "skipped" : filled ? "filled" : "created",
        // A skipped row may still hold its check's "fill" target: not a result.
        studentId: skipped ? null : r.studentId,
        studentFullName: skipped ? null : r.studentFullName,
        studentCode: skipped ? null : r.studentCode,
      };
    });
  }

  async branchStudents(tenantId: string, branchId: string, codes: string[], phones: string[]): Promise<BranchStudent[]> {
    if (codes.length === 0 && phones.length === 0) return [];
    // Row-level security limits this to the caller's branches; the job's branch is one of them.
    const rows = (await this.tx.execute(sql`
      select s.id, s.student_code, s.full_name, s.status,
             coalesce(array_agg(distinct g.phone) filter (where g.phone = any(${textArray(phones)}::text[])), '{}') as phones
        from student s
        left join student_guardian sg on sg.tenant_id = s.tenant_id and sg.student_id = s.id
        left join guardian g on g.tenant_id = sg.tenant_id and g.id = sg.guardian_id
       where s.tenant_id = ${tenantId} and s.branch_id = ${branchId}
         and (s.student_code = any(${textArray(codes)}::text[]) or g.phone = any(${textArray(phones)}::text[]))
       group by s.id, s.student_code, s.full_name, s.status`)) as unknown as {
      id: string;
      student_code: string;
      full_name: string;
      status: StudentStatusValue;
      phones: string[];
    }[];
    return rows.map((r) => ({ id: r.id, studentCode: r.student_code, fullName: r.full_name, status: r.status, guardianPhones: r.phones }));
  }

  async activeCourses(tenantId: string, branchId: string): Promise<ActiveCourse[]> {
    const rows = await this.tx
      .select({
        id: course.id,
        name: course.name,
        billingUnit: course.billingUnit,
        sessionCount: course.sessionCount,
        monthCount: course.monthCount,
        offeredHere: sql<boolean>`${courseBranch.courseId} is not null`,
        // course_fee rows are hidden from roles that may not read tuition: null then.
        feeVnd: courseFee.feeVnd,
      })
      .from(course)
      .leftJoin(
        courseBranch,
        and(eq(courseBranch.tenantId, course.tenantId), eq(courseBranch.courseId, course.id), eq(courseBranch.branchId, branchId)),
      )
      .leftJoin(courseFee, and(eq(courseFee.tenantId, course.tenantId), eq(courseFee.courseId, course.id), eq(courseFee.branchId, branchId)))
      .where(and(eq(course.tenantId, tenantId), eq(course.status, "active")));
    return rows.map((r) => ({ ...r, feeVnd: r.feeVnd ?? null }));
  }

  async overdueBlocking(_tenantId: string, studentIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (studentIds.length === 0 || !(await getTenantSetting(this.tx, "payments.overdue_blocks_enrolment"))) return out;
    // One query per 1000 students (the reader's limit), not one per student.
    for (let i = 0; i < studentIds.length; i += 1000) {
      for (const [id, o] of await getStudentsOverdue(this.tx, studentIds.slice(i, i + 1000))) out.set(id, o.overdueVnd);
    }
    return out;
  }

  async enrolmentsOf(tenantId: string, studentIds: string[]) {
    if (studentIds.length === 0) return [];
    return this.tx
      .select({ studentId: enrolment.studentId, courseId: enrolment.courseId, startDate: enrolment.startDate })
      .from(enrolment)
      .where(and(eq(enrolment.tenantId, tenantId), inArray(enrolment.studentId, studentIds)));
  }

  async insertEnrolments(job: Pick<ImportJob, "id" | "tenantId" | "branchId">, es: NewImportedEnrolment[]) {
    const out: { id: string }[] = [];
    for (let i = 0; i < es.length; i += 500) {
      out.push(
        ...(await this.tx
          .insert(enrolment)
          .values(
            es.slice(i, i + 500).map((e) => ({
              tenantId: job.tenantId,
              branchId: job.branchId,
              studentId: e.studentId,
              courseId: e.courseId,
              startDate: e.startDate,
              endDate: e.endDate,
              sessionsPurchased: e.sessionsPurchased,
              status: e.status,
              source: "import",
              importJobId: job.id,
            })),
          )
          .returning({ id: enrolment.id })),
      );
    }
    return out;
  }

  async insertEnrolmentPrices(
    job: Pick<ImportJob, "tenantId" | "branchId">,
    prices: { enrolmentId: string; agreedPriceVnd: number; listPriceVnd: number | null }[],
    createdBy: string,
  ) {
    for (let i = 0; i < prices.length; i += 500) {
      await this.tx.insert(enrolmentPrice).values(
        prices.slice(i, i + 500).map((p) => ({
          tenantId: job.tenantId,
          branchId: job.branchId,
          enrolmentId: p.enrolmentId,
          revision: 1,
          agreedPriceVnd: p.agreedPriceVnd,
          listPriceVnd: p.listPriceVnd,
          createdBy,
        })),
      );
    }
  }

  async listHistory(tenantId: string, opts: { limit: number; kinds?: readonly ImportKind[] }): Promise<ImportHistoryItem[]> {
    const rows = await this.tx
      .select({
        id: importJob.id,
        branchId: importJob.branchId,
        kind: importJob.kind,
        fileName: importJob.fileName,
        status: importJob.status,
        createdAt: importJob.createdAt,
        committedAt: importJob.committedAt,
        undoneAt: importJob.undoneAt,
        summary: importJob.summary,
      })
      .from(importJob)
      .where(
        and(
          eq(importJob.tenantId, tenantId),
          inArray(importJob.status, ["committed", "undone"]),
          opts.kinds ? inArray(importJob.kind, [...opts.kinds]) : undefined,
        ),
      )
      .orderBy(sql`${importJob.committedAt} desc nulls last`, asc(importJob.id))
      .limit(opts.limit);
    return rows.map(({ summary, ...r }) => ({ ...r, committed: (summary as JobSummary | null)?.committed ?? null }));
  }

  async usedRecords(tenantId: string, jobId: string): Promise<UsedRecord[]> {
    // Its own statement: the function widens the branch list for its one query (0019).
    const rows = (await this.tx.execute(sql`select * from app_import_used_records(${jobId}::uuid)`)) as unknown as {
      record_kind: UsedRecord["recordKind"];
      record_id: string;
      student_id: string | null;
      reason: UndoBlockReason;
    }[];
    const ids = [...new Set(rows.flatMap((r) => (r.student_id ? [r.student_id] : [])))];
    const names = ids.length
      ? await this.tx
          .select({ id: student.id, code: student.studentCode, fullName: student.fullName })
          .from(student)
          .where(and(eq(student.tenantId, tenantId), inArray(student.id, ids)))
      : [];
    const byId = new Map(names.map((n) => [n.id, n]));
    // Teachers, rooms and classes (#177) are named so staff can find them; row-level security shows only what the caller may read.
    const of = (kind: UsedRecord["recordKind"]) => [...new Set(rows.filter((r) => r.record_kind === kind).map((r) => r.record_id))];
    const teacherIds = of("teacher");
    const roomIds = of("room");
    const classIds = of("class");
    const recordNames = new Map<string, string>();
    if (teacherIds.length) for (const t of await this.tx.select({ id: teacher.id, name: teacher.fullName }).from(teacher).where(and(eq(teacher.tenantId, tenantId), inArray(teacher.id, teacherIds)))) recordNames.set(t.id, t.name);
    if (roomIds.length) for (const t of await this.tx.select({ id: room.id, name: room.name }).from(room).where(and(eq(room.tenantId, tenantId), inArray(room.id, roomIds)))) recordNames.set(t.id, t.name);
    if (classIds.length) for (const t of await this.tx.select({ id: schoolClass.id, name: schoolClass.code }).from(schoolClass).where(and(eq(schoolClass.tenantId, tenantId), inArray(schoolClass.id, classIds)))) recordNames.set(t.id, t.name);
    return rows.map((r) => ({
      recordKind: r.record_kind,
      recordId: r.record_id,
      studentId: r.student_id,
      studentCode: r.student_id ? (byId.get(r.student_id)?.code ?? null) : null,
      studentFullName: r.student_id ? (byId.get(r.student_id)?.fullName ?? null) : null,
      ...(r.record_kind === "teacher" || r.record_kind === "room" || r.record_kind === "class" ? { recordName: recordNames.get(r.record_id) ?? null } : {}),
      reason: r.reason,
    }));
  }

  async setJobUndone(tenantId: string, jobId: string) {
    // The status guard stamps undone_at / undone_by; the undo exceptions need this transaction's write.
    const updated = await this.tx
      .update(importJob)
      .set({ status: "undone" })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, jobId), eq(importJob.status, "committed")))
      .returning({ id: importJob.id });
    return updated.length === 1;
  }

  async undoRows(tenantId: string, jobId: string): Promise<UndoRow[]> {
    const rows = await this.tx
      .select({
        rowNumber: importRow.rowNumber,
        studentId: importRow.studentId,
        guardianId: importRow.guardianId,
        enrolmentId: importRow.enrolmentId,
        teacherId: importRow.teacherId,
        roomId: importRow.roomId,
        classId: importRow.classId,
        classEnrolmentId: importRow.classEnrolmentId,
        undoData: importRow.undoData,
      })
      .from(importRow)
      .where(and(eq(importRow.tenantId, tenantId), eq(importRow.importJobId, jobId), eq(importRow.status, "imported")))
      .orderBy(asc(importRow.rowNumber));
    return rows.map((r) => ({ ...r, undoData: (r.undoData as Record<string, unknown> | null) ?? null }));
  }

  async deleteJobEnrolments(tenantId: string, jobId: string) {
    // Price rows go with them (cascade).
    const deleted = await this.tx
      .delete(enrolment)
      .where(and(eq(enrolment.tenantId, tenantId), eq(enrolment.importJobId, jobId), eq(enrolment.source, "import")))
      .returning({ id: enrolment.id });
    return deleted.length;
  }

  async restoreStudentStatus(tenantId: string, studentId: string, previous: PreviousStudentStatus) {
    const updated = await this.tx
      .update(student)
      .set({
        status: previous.status,
        leavingReason: previous.leavingReason,
        leavingNote: previous.leavingNote,
        version: sql`${student.version} + 1`,
      })
      .where(and(eq(student.tenantId, tenantId), eq(student.id, studentId), eq(student.status, "enrolled")))
      .returning({ id: student.id });
    return updated.length === 1;
  }

  async deleteJobStudents(tenantId: string, jobId: string) {
    // Links to guardians go with them (cascade); import_row keeps its history (student_id set to null).
    const deleted = await this.tx
      .delete(student)
      .where(and(eq(student.tenantId, tenantId), eq(student.importJobId, jobId)))
      .returning({ id: student.id });
    return deleted.length;
  }

  async deleteJobGuardians(tenantId: string, jobId: string) {
    // A guardian the job created that another student (e.g. a sibling from a later import) still
    // links to is kept: it is that family's contact now.
    const deleted = await this.tx
      .delete(guardian)
      .where(
        and(
          eq(guardian.tenantId, tenantId),
          eq(guardian.importJobId, jobId),
          sql`not exists (select 1 from ${studentGuardian} sg where sg.tenant_id = ${guardian.tenantId} and sg.guardian_id = ${guardian.id})`,
        ),
      )
      .returning({ id: guardian.id });
    return deleted.length;
  }

  async clearStudentFields(tenantId: string, studentId: string, fields: FilledField[]) {
    const known = fields.filter((f): f is ImportFillableField => !isCustomTarget(f) && (IMPORT_FILLABLE_FIELDS as readonly string[]).includes(f));
    const keys = fields.filter(isCustomTarget).map(customKeyOf);
    if (known.length === 0 && keys.length === 0) return true;
    const updated = await this.tx
      .update(student)
      .set({
        ...Object.fromEntries(known.map((f) => [f, null])),
        // The database lets the undo of a student import empty these, even if the field is required or removed since.
        ...(keys.length > 0 ? { customFields: customFieldsPatch({ set: {}, remove: keys }) } : {}),
        version: sql`${student.version} + 1`,
      })
      .where(and(eq(student.tenantId, tenantId), eq(student.id, studentId)))
      .returning({ id: student.id });
    return updated.length === 1;
  }

  async markRowsUndone(tenantId: string, jobId: string) {
    const updated = await this.tx
      .update(importRow)
      .set({ status: "undone" })
      .where(and(eq(importRow.tenantId, tenantId), eq(importRow.importJobId, jobId), eq(importRow.status, "imported")))
      .returning({ rowNumber: importRow.rowNumber });
    return updated.length;
  }

  async setUndoSummary(tenantId: string, jobId: string, summary: JobSummary) {
    await this.tx
      .update(importJob)
      .set({ summary })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, jobId), eq(importJob.status, "undone")));
  }

  async enrolStudent(tenantId: string, studentId: string): Promise<PreviousStudentStatus | null> {
    const [current] = await this.tx
      .select({ status: student.status, leavingReason: student.leavingReason, leavingNote: student.leavingNote })
      .from(student)
      .where(and(eq(student.tenantId, tenantId), eq(student.id, studentId)))
      .for("update");
    // A merged student (#171) is not enrolled by an import: treated as not visible.
    if (!current || current.status === "merged") return null;
    if (current.status !== "enrolled") {
      const updated = await this.tx
        .update(student)
        .set({ status: "enrolled", leavingReason: null, leavingNote: null, version: sql`${student.version} + 1` })
        .where(and(eq(student.tenantId, tenantId), eq(student.id, studentId)))
        .returning({ id: student.id });
      // Refused by row-level security (0 rows): treat as not visible.
      if (updated.length !== 1) return null;
    }
    return { ...current, status: current.status };
  }

  async markLeadEnrolled(studentId: string, importJobId: string): Promise<LeadEnrolledResult> {
    const r = await markLeadEnrolled({ tx: this.tx, request: this.request }, studentId, { importJobId });
    return r.moved ? { moved: true, eventId: r.eventId, fromStage: r.fromStage, lostReason: r.lostReason } : { moved: false };
  }

  async undoLeadEnrolled(studentId: string, undo: LeadUndoData, importJobId: string): Promise<LeadRestoreResult> {
    return undoLeadEnrolled({ tx: this.tx, request: this.request }, studentId, undo, importJobId);
  }

  // ----- Payment imports (#87, migration 0048) --------------------------------------------------

  // Through the settings read path (ADR 0013): the transaction's own center, which is the
  // caller's tenant (the request context sets both); the default list when the setting is
  // absent or not a valid role list (the SQL reader raises 22023 on the latter).
  async paymentRecordRoles(): Promise<readonly string[]> {
    return getTenantSetting(this.tx, "payments.record_roles");
  }

  async paymentFacts(tenantId: string, branchId: string, studentIds: string[], receiptNumbers: string[], timeZone: string): Promise<PaymentFacts> {
    const rows =
      studentIds.length === 0
        ? []
        : await this.tx
            .select({
              id: enrolment.id,
              studentId: enrolment.studentId,
              courseName: course.name,
              startDate: enrolment.startDate,
              status: enrolment.status,
            })
            .from(enrolment)
            .innerJoin(course, and(eq(course.tenantId, enrolment.tenantId), eq(course.id, enrolment.courseId)))
            .where(and(eq(enrolment.tenantId, tenantId), eq(enrolment.branchId, branchId), inArray(enrolment.studentId, studentIds)));
    const ids = rows.map((r) => r.id);
    const status = new Map<string, { agreed: number | null; paid: number }>();
    const payments: RecordedPayment[] = [];
    for (let i = 0; i < ids.length; i += 1000) {
      const batch = ids.slice(i, i + 1000);
      for (const t of await getTuitionStatus(this.tx, batch)) status.set(t.enrolmentId, { agreed: t.agreedPriceVnd, paid: t.paidVnd });
      for (const lines of (await listEnrolmentPayments(this.tx, batch)).values()) {
        for (const l of lines) {
          if (l.voidedAt === null) payments.push({ enrolmentId: l.enrolmentId, paidOn: todayIn(timeZone, l.paidAt), amountVnd: l.amountVnd });
        }
      }
    }
    // Receipt numbers the branch already uses: the file numbers of earlier imports and our own receipts.
    const used = new Set<string>();
    if (receiptNumbers.length > 0) {
      const wanted = sql.join(receiptNumbers.map((n) => sql`${n.toLowerCase()}`), sql`, `);
      const external = await this.tx
        .select({ n: payment.externalReceiptNumber })
        .from(payment)
        .where(and(eq(payment.tenantId, tenantId), eq(payment.branchId, branchId), sql`lower(${payment.externalReceiptNumber}) in (${wanted})`));
      const ours = await this.tx
        .select({ n: receipt.receiptNumber })
        .from(receipt)
        .where(and(eq(receipt.tenantId, tenantId), eq(receipt.branchId, branchId), sql`lower(${receipt.receiptNumber}) in (${wanted})`));
      for (const r of [...external, ...ours]) if (r.n) used.add(r.n.toLowerCase());
    }
    return {
      enrolments: rows.map((r) => ({
        id: r.id,
        studentId: r.studentId,
        courseName: r.courseName,
        startDate: r.startDate,
        status: r.status,
        agreedPriceVnd: status.get(r.id)?.agreed ?? null,
        paidVnd: status.get(r.id)?.paid ?? 0,
      })),
      payments,
      usedReceiptNumbers: used,
    };
  }

  async commitPayments(job: Pick<ImportJob, "id" | "tenantId">, payments: NewImportedPayment[]) {
    const rowIds = new Map(
      (
        await this.tx
          .select({ id: importRow.id, rowNumber: importRow.rowNumber })
          .from(importRow)
          .where(and(eq(importRow.tenantId, job.tenantId), eq(importRow.importJobId, job.id)))
      ).map((r) => [r.rowNumber, r.id]),
    );
    const out: { rowNumber: number; paymentId: string }[] = [];
    for (const p of payments) {
      const importRowId = rowIds.get(p.rowNumber);
      if (!importRowId) throw new Error("import row missing");
      const { paymentId } = await importPayment(this.tx, {
        importRowId,
        enrolmentId: p.enrolmentId,
        amountVnd: p.amountVnd,
        method: p.method,
        paidAt: p.paidAt,
        note: p.note,
        externalReceiptNumber: p.externalReceiptNumber,
      });
      out.push({ rowNumber: p.rowNumber, paymentId });
    }
    await this.syncOverdue([...new Set(payments.map((p) => p.enrolmentId))]);
    return out;
  }

  async deleteJobPayments(tenantId: string, jobId: string) {
    const enrolmentIds = (
      await this.tx
        .selectDistinct({ id: payment.enrolmentId })
        .from(payment)
        .where(and(eq(payment.tenantId, tenantId), eq(payment.importJobId, jobId)))
    ).map((r) => r.id);
    const n = await undoImportedPayments(this.tx, jobId);
    await this.syncOverdue(enrolmentIds);
    return n;
  }

  /**
   * #257 AC1: the overdue tasks of the enrolments whose payments were imported or undone close at
   * once (or open again), audited, for those enrolments only. In a savepoint: a failure leaves it to
   * the daily job and never undoes the import (the database already holds each enrolment's money
   * lock).
   */
  private async syncOverdue(enrolmentIds: readonly string[]) {
    if (enrolmentIds.length === 0) return;
    try {
      await this.tx.transaction(async (sp) => {
        await auditSyncedTasks(sp, await syncOverdueFollowUpsFor(sp, enrolmentIds));
      });
    } catch (e) {
      console.error(`import: overdue sync after payments failed (${e instanceof Error ? e.constructor.name : typeof e}), the daily job will do it`);
    }
  }

  // ----- Syllabus imports (#91, migration 0025) -----------------------------------------------

  async syllabusCourse(tenantId: string, courseId: string, opts: { classOutside: boolean }): Promise<SyllabusCourse | null> {
    const [c] = await this.tx
      .select({ id: course.id, name: course.name })
      .from(course)
      .where(and(eq(course.tenantId, tenantId), eq(course.id, courseId)));
    if (!c) return null;
    const branchIds = (
      await this.tx
        .select({ branchId: courseBranch.branchId })
        .from(courseBranch)
        .where(and(eq(courseBranch.tenantId, tenantId), eq(courseBranch.courseId, c.id)))
    ).map((r) => r.branchId);
    let classOutside = false;
    if (opts.classOutside) {
      const [o] = (await this.tx.execute(sql`select app_course_has_class_outside(${c.id}::uuid) as outside`)) as unknown as { outside: boolean }[];
      classOutside = o.outside;
    }
    return { ...c, branchIds, classOutside };
  }

  async syllabusLessonCounts(tenantId: string, courseId: string) {
    const [n] = (await this.tx.execute(
      sql`select count(*)::int as n from syllabus_lesson where tenant_id = ${tenantId} and course_id = ${courseId}`,
    )) as unknown as { n: number }[];
    return { existing: n.n, taught: (await taughtLessonIds(this.tx, courseId)).size };
  }

  async setSyllabusMode(tenantId: string, jobId: string, mode: SyllabusImportMode) {
    const updated = await this.tx
      .update(importJob)
      .set({ syllabusMode: mode })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, jobId), eq(importJob.kind, "syllabus"), inArray(importJob.status, ["validated"])))
      .returning({ id: importJob.id });
    return updated.length === 1;
  }

  /** The course's syllabus row, locked; created when missing, else its version bumped (0025: always written). */
  private async lockSyllabus(tenantId: string, courseId: string): Promise<string> {
    const [s] = await this.tx
      .select({ id: syllabus.id })
      .from(syllabus)
      .where(and(eq(syllabus.tenantId, tenantId), eq(syllabus.courseId, courseId)))
      .for("update");
    if (!s) {
      const [created] = await this.tx.insert(syllabus).values({ tenantId, courseId }).returning({ id: syllabus.id });
      return created.id;
    }
    await this.tx
      .update(syllabus)
      .set({ version: sql`${syllabus.version} + 1` })
      .where(eq(syllabus.id, s.id));
    return s.id;
  }

  async commitSyllabus(job: Pick<ImportJob, "id" | "tenantId" | "courseId">, mode: SyllabusImportMode, lessons: NewImportedLesson[]) {
    const courseId = job.courseId!;
    const syllabusId = await this.lockSyllabus(job.tenantId, courseId);
    const existing = await this.tx
      .select({ id: syllabusLesson.id, sequenceNo: syllabusLesson.sequenceNo })
      .from(syllabusLesson)
      .where(eq(syllabusLesson.syllabusId, syllabusId))
      .orderBy(asc(syllabusLesson.sequenceNo));
    let first = 1;
    if (mode === "replace" && existing.length) {
      // The replaced lessons, as stored, for the undo (0025: written while committed by this transaction).
      await this.tx.execute(sql`
        update import_job set undo_data = jsonb_build_object('removedLessons', (
          select jsonb_agg(jsonb_build_object(
                   'id', l.id, 'sequence_no', l.sequence_no, 'title', l.title, 'vocabulary', l.vocabulary,
                   'grammar', l.grammar, 'skills', l.skills, 'materials', l.materials,
                   'planned_exercises', l.planned_exercises, 'extra_content', l.extra_content,
                   'version', l.version, 'created_at', l.created_at) order by l.sequence_no)
            from syllabus_lesson l where l.syllabus_id = ${syllabusId}))
         where tenant_id = ${job.tenantId} and id = ${job.id}`);
      await this.tx.execute(sql`update syllabus_lesson set sequence_no = sequence_no + 10000 where syllabus_id = ${syllabusId}`);
    } else if (existing.length) {
      first = existing[existing.length - 1].sequenceNo + 1;
    }
    const created = lessons.length
      ? await this.tx
          .insert(syllabusLesson)
          .values(
            lessons.map((l, i) => ({
              tenantId: job.tenantId,
              syllabusId,
              courseId,
              sequenceNo: first + i,
              title: l.title,
              vocabulary: l.vocabulary,
              grammar: l.grammar,
              skills: l.skills,
              materials: l.materials,
              plannedExercises: l.plannedExercises,
            })),
          )
          .returning({ id: syllabusLesson.id, sequenceNo: syllabusLesson.sequenceNo })
      : [];
    const bySequence = new Map(created.map((c) => [c.sequenceNo, c.id]));
    const relinked = await relinkSessions(this.tx, syllabusId, courseId);
    let removed = 0;
    if (mode === "replace" && existing.length) {
      const gone = await this.tx
        .delete(syllabusLesson)
        .where(inArray(syllabusLesson.id, existing.map((l) => l.id)))
        .returning({ id: syllabusLesson.id });
      removed = gone.length;
    }
    return { created: lessons.map((l, i) => ({ rowNumber: l.rowNumber, id: bySequence.get(first + i)! })), removed, relinked };
  }

  async undoSyllabus(job: Pick<ImportJob, "id" | "tenantId" | "courseId">) {
    const courseId = job.courseId!;
    const syllabusId = await this.lockSyllabus(job.tenantId, courseId);
    const createdIds = (
      await this.tx
        .select({ id: importRow.syllabusLessonId })
        .from(importRow)
        .where(and(eq(importRow.tenantId, job.tenantId), eq(importRow.importJobId, job.id)))
    ).flatMap((r) => (r.id ? [r.id] : []));
    if (createdIds.length) {
      await this.tx.execute(sql`update syllabus_lesson set sequence_no = sequence_no + 10000
                                 where syllabus_id = ${syllabusId} and id in (select jsonb_array_elements_text(${JSON.stringify(createdIds)}::jsonb)::uuid)`);
    }
    const [j] = await this.tx
      .select({ undoData: importJob.undoData })
      .from(importJob)
      .where(and(eq(importJob.tenantId, job.tenantId), eq(importJob.id, job.id)));
    const removed = ((j?.undoData as { removedLessons?: unknown[] } | null)?.removedLessons ?? []) as Record<string, unknown>[];
    if (removed.length) {
      await this.tx.execute(sql`
        insert into syllabus_lesson (id, tenant_id, syllabus_id, course_id, sequence_no, title, vocabulary, grammar, skills,
                                     materials, planned_exercises, extra_content, version, created_at)
        select x.id, ${job.tenantId}, ${syllabusId}, ${courseId}, x.sequence_no, x.title, x.vocabulary, x.grammar, x.skills,
               x.materials, x.planned_exercises, x.extra_content, x.version, x.created_at
          from jsonb_to_recordset(${JSON.stringify(removed)}::jsonb)
               as x(id uuid, sequence_no smallint, title text, vocabulary text, grammar text, skills text, materials jsonb,
                    planned_exercises jsonb, extra_content jsonb, version int, created_at timestamptz)`);
    }
    const relinked = await relinkSessions(this.tx, syllabusId, courseId);
    const gone = createdIds.length
      ? await this.tx.delete(syllabusLesson).where(inArray(syllabusLesson.id, createdIds)).returning({ id: syllabusLesson.id })
      : [];
    return { removed: gone.length, restored: removed.length, relinked };
  }

  // Teacher and room imports (#177)
  async branchRoomNames(tenantId: string, branchId: string) {
    const rows = await this.tx.select({ name: room.name }).from(room).where(and(eq(room.tenantId, tenantId), eq(room.branchId, branchId)));
    return rows.map((r) => r.name.toLowerCase());
  }

  async matchTeachers(branchId: string, phones: string[], emails: string[]): Promise<TeacherContactMatch[]> {
    if (phones.length === 0 && emails.length === 0) return [];
    // Its own statement: the function widens the branch list for its one query (0175).
    const rows = (await this.tx.execute(
      sql`select * from app_import_match_teachers(${branchId}::uuid, ${textArray(phones)}, ${textArray(emails)})`,
    )) as unknown as { teacher_id: string; matched_phone: string | null; matched_email: string | null }[];
    return rows.map((r) => ({ teacherId: r.teacher_id, matchedPhone: r.matched_phone, matchedEmail: r.matched_email }));
  }

  async teacherDirectory(tenantId: string, branchId: string): Promise<(TeacherDirectoryEntry & { atBranch: boolean })[]> {
    const [teachers, links, branches] = await Promise.all([
      this.tx.select({ id: teacher.id, fullName: teacher.fullName, isActive: teacher.isActive }).from(teacher).where(eq(teacher.tenantId, tenantId)),
      this.tx.select({ teacherId: teacherBranch.teacherId, branchId: teacherBranch.branchId }).from(teacherBranch).where(eq(teacherBranch.tenantId, tenantId)),
      this.tx.select({ id: branch.id, name: branch.name }).from(branch).where(eq(branch.tenantId, tenantId)),
    ]);
    const names = new Map(branches.map((b) => [b.id, b.name]));
    const byTeacher = new Map<string, string[]>();
    const here = new Set<string>();
    for (const l of links) {
      byTeacher.set(l.teacherId, [...(byTeacher.get(l.teacherId) ?? []), names.get(l.branchId) ?? ""]);
      if (l.branchId === branchId) here.add(l.teacherId);
    }
    return teachers.map((t) => ({
      teacherId: t.id,
      fullName: t.fullName,
      isActive: t.isActive,
      branchNames: (byTeacher.get(t.id) ?? []).filter((n) => n !== "").sort(),
      atBranch: here.has(t.id),
    }));
  }

  async setRowChoice(tenantId: string, jobId: string, rowNumber: number, choice: { action: RowAction; teacherId: string | null; corrections?: Record<string, unknown> | null }) {
    await this.tx
      .update(importRow)
      .set({ action: choice.action, teacherId: choice.teacherId, ...(choice.corrections !== undefined ? { corrections: choice.corrections } : {}) })
      .where(and(eq(importRow.tenantId, tenantId), eq(importRow.importJobId, jobId), eq(importRow.rowNumber, rowNumber)));
  }

  async insertRooms(ctx: PermissionContext, job: Pick<ImportJob, "id" | "tenantId" | "branchId">, rooms: NewImportedRoom[]) {
    const out: { id: string }[] = [];
    for (const r of rooms) {
      const res = await createRoom(
        { tx: this.tx, request: this.request },
        ctx,
        { branchId: job.branchId, name: r.name, capacity: r.capacity, equipmentNote: r.equipmentNote },
        { importJobId: job.id },
      );
      // A name taken since the check, or anything else the room screen would refuse: the whole commit rolls back.
      if (!res.ok) throw new Error(`import: room row ${r.rowNumber} was refused (${res.error})`);
      out.push({ id: res.data.id });
    }
    return out;
  }

  async insertTeachers(ctx: PermissionContext, job: Pick<ImportJob, "id" | "tenantId" | "branchId">, teachers: NewImportedTeacher[]) {
    const out: { id: string }[] = [];
    for (const t of teachers) {
      const res = await createTeacher(
        { tx: this.tx, request: this.request },
        ctx,
        {
          fullName: t.fullName,
          displayName: t.displayName,
          homeBranchId: job.branchId,
          branchIds: [job.branchId],
          levels: t.levels,
          employmentType: t.employmentType,
          appUserId: null,
        },
        { importJobId: job.id, contact: { phone: t.phone, email: t.email } },
      );
      if (!res.ok) throw new Error(`import: teacher row ${t.rowNumber} was refused (${res.error})`);
      out.push({ id: res.data.id });
    }
    return out;
  }

  async linkTeacher(jobId: string, rowNumber: number, contact: { phone: string | null; email: string | null }): Promise<TeacherLinkResult> {
    const [r] = (await this.tx.execute(
      sql`select * from app_import_link_teacher(${jobId}::uuid, ${rowNumber}, ${contact.phone}, ${contact.email})`,
    )) as unknown as { teacher_id: string; branch_added: boolean; login_branch_added: boolean; filled: ("phone" | "email")[] }[];
    return { teacherId: r.teacher_id, branchAdded: r.branch_added, loginBranchAdded: r.login_branch_added, filled: r.filled ?? [] };
  }

  async undoTeachers(job: Pick<ImportJob, "id" | "tenantId">) {
    const [m] = (await this.tx.execute(sql`select app_import_undo_teacher_links(${job.id}::uuid) as n`)) as unknown as { n: number }[];
    // Created teachers: their branch links first (no cascade from teacher), then the profile (contact goes with it).
    await this.tx.execute(sql`delete from teacher_branch where tenant_id = ${job.tenantId} and teacher_id in (select id from teacher where tenant_id = ${job.tenantId} and import_job_id = ${job.id})`);
    const gone = await this.tx
      .delete(teacher)
      .where(and(eq(teacher.tenantId, job.tenantId), eq(teacher.importJobId, job.id)))
      .returning({ id: teacher.id });
    return { matchesUndone: m?.n ?? 0, removed: gone.length };
  }

  async undoRooms(job: Pick<ImportJob, "id" | "tenantId">) {
    const gone = await this.tx
      .delete(room)
      .where(and(eq(room.tenantId, job.tenantId), eq(room.importJobId, job.id)))
      .returning({ id: room.id });
    return gone.length;
  }

  // Class imports (#177)
  async branchRooms(tenantId: string, branchId: string): Promise<BranchRoom[]> {
    return this.tx
      .select({ id: room.id, name: room.name, capacity: room.capacity })
      .from(room)
      .where(and(eq(room.tenantId, tenantId), eq(room.branchId, branchId), eq(room.isActive, true)));
  }

  async branchClasses(tenantId: string, branchId: string, codes: string[], today: string): Promise<BranchClass[]> {
    if (codes.length === 0) return [];
    const lower = [...new Set(codes.map((c) => c.toLowerCase()))];
    const classes = await this.tx
      .select({
        id: schoolClass.id,
        code: schoolClass.code,
        courseId: schoolClass.courseId,
        status: schoolClass.status,
        startDate: schoolClass.startDate,
        maxStudents: schoolClass.maxStudents,
        roomId: schoolClass.roomId,
      })
      .from(schoolClass)
      .where(and(eq(schoolClass.tenantId, tenantId), eq(schoolClass.branchId, branchId), sql`lower(${schoolClass.code}) = any(${textArray(lower)}::text[])`));
    if (classes.length === 0) return [];
    const ids = classes.map((c) => c.id);
    const roomIds = [...new Set(classes.flatMap((c) => (c.roomId ? [c.roomId] : [])))];
    const [rooms, roster, waiting] = await Promise.all([
      roomIds.length ? this.tx.select({ id: room.id, capacity: room.capacity }).from(room).where(and(eq(room.tenantId, tenantId), inArray(room.id, roomIds))) : [],
      this.tx
        .select({ classId: classEnrolment.classId, studentId: classEnrolment.studentId })
        .from(classEnrolment)
        .where(and(eq(classEnrolment.tenantId, tenantId), inArray(classEnrolment.classId, ids), sql`(${classEnrolment.leftOn} is null or ${classEnrolment.leftOn} >= ${today}::date)`)),
      this.tx
        .select({ classId: waitingListEntry.classId, studentId: waitingListEntry.studentId })
        .from(waitingListEntry)
        .where(and(eq(waitingListEntry.tenantId, tenantId), inArray(waitingListEntry.classId, ids), eq(waitingListEntry.status, "waiting"))),
    ]);
    const capacity = new Map(rooms.map((r) => [r.id, r.capacity]));
    const group = (rows: { classId: string; studentId: string }[], id: string) => rows.filter((r) => r.classId === id).map((r) => r.studentId);
    return classes.map((c) => ({
      id: c.id,
      code: c.code,
      courseId: c.courseId,
      status: c.status,
      startDate: c.startDate,
      maxStudents: c.maxStudents,
      roomCapacity: c.roomId ? (capacity.get(c.roomId) ?? null) : null,
      studentIds: group(roster, c.id),
      waitingStudentIds: group(waiting, c.id),
    }));
  }

  async activeEnrolmentsOf(tenantId: string, branchId: string, studentIds: string[]) {
    const out: { studentId: string; enrolmentId: string; courseId: string }[] = [];
    for (let i = 0; i < studentIds.length; i += 1000) {
      out.push(
        ...(await this.tx
          .select({ studentId: enrolment.studentId, enrolmentId: enrolment.id, courseId: enrolment.courseId })
          .from(enrolment)
          .where(and(eq(enrolment.tenantId, tenantId), eq(enrolment.branchId, branchId), eq(enrolment.status, "active"), inArray(enrolment.studentId, studentIds.slice(i, i + 1000))))),
      );
    }
    return out;
  }

  async branchClosures(tenantId: string, branchId: string): Promise<Closure[]> {
    return this.tx
      .select({ branchId: holiday.branchId, startDate: holiday.startDate, endDate: holiday.endDate })
      .from(holiday)
      .where(and(eq(holiday.tenantId, tenantId), sql`(${holiday.branchId} is null or ${holiday.branchId} = ${branchId})`));
  }

  async clashOverrideRoles() {
    const s = await getTenantSettings(this.tx, ["schedule.clash_override_roles"]);
    return s["schedule.clash_override_roles"] as readonly string[];
  }

  async classClashes(ctx: PermissionContext, job: Pick<ImportJob, "branchId">, query: ClassClashQuery): Promise<ClassFinding[]> {
    const drafts: ClashDraft[] = [];
    const findings: ClassFinding[] = [];
    const draftsOf = new Map<string, number[]>();
    const tooMany = new Set<string>();
    const empty = new Set<string>();
    const sessionsOf = new Map<string, { startsAt: Date; endsAt: Date }[]>();
    for (const p of query.planned) {
      const code = p.code.toLowerCase();
      const planned = await planClassSessions(this.tx, ctx, {
        branchId: job.branchId,
        courseId: p.plan.courseId,
        startDate: p.plan.startDate,
        slots: p.plan.slots,
        teacherId: p.plan.teacherId,
        roomId: p.plan.roomId,
        priorSessionCount: p.plan.priorSessionCount,
        sessionsFrom: p.sessionsFrom,
      });
      const sessions: ProposedSession[] = planned.sessions;
      sessionsOf.set(code, sessions.map((x) => ({ startsAt: x.startsAt, endsAt: x.endsAt })));
      if (sessions.length === 0) {
        empty.add(code);
        continue;
      }
      if (sessions.length > MAX_PROPOSED_SESSIONS) {
        tooMany.add(code);
        continue;
      }
      // At most 50 students go into one draft; the others are checked for their own clashes only.
      const chunks: string[][] = [];
      for (let i = 0; i < p.studentIds.length; i += 50) chunks.push(p.studentIds.slice(i, i + 50));
      if (chunks.length === 0) chunks.push([]);
      chunks.forEach((ids, i) => {
        draftsOf.set(code, [...(draftsOf.get(code) ?? []), drafts.length]);
        drafts.push({
          branchId: job.branchId,
          sessions,
          maxStudents: p.plan.maxStudents,
          ...(ids.length > 0 ? { studentIds: ids } : {}),
          // Capacity is counted by the check itself (the room's and the class's limits, row by row).
          kinds: i === 0 ? ["teacher", "teacher_unavailable", "room", "student", "closed_day"] : ["student"],
        });
      });
    }
    const reports: ClashReport[] = await checkClashesMany(this.tx, ctx, drafts);
    for (const p of query.planned) {
      const code = p.code.toLowerCase();
      const f = findingFromReports(code, sessionsOf.get(code) ?? [], (draftsOf.get(code) ?? []).map((i) => reports[i]));
      findings.push({ ...f, tooMany: tooMany.has(code), empty: empty.has(code) });
    }
    // Existing classes: the roster service's own preview (their sessions, the students' other classes).
    for (const e of query.existing) {
      const merged: ClashReport[] = [];
      for (let i = 0; i < e.enrolmentIds.length; i += MAX_STUDENTS_PER_ADD) {
        const r = await previewRosterClashes(this.tx, ctx, { classId: e.classId, enrolmentIds: e.enrolmentIds.slice(i, i + MAX_STUDENTS_PER_ADD), joinedOn: e.joinedOn });
        if (r.ok) merged.push(r.data);
      }
      findings.push(findingFromReports(e.code.toLowerCase(), [], merged));
    }
    return findings;
  }

  async insertClasses(ctx: PermissionContext, job: Pick<ImportJob, "id" | "tenantId" | "branchId">, classes: NewImportedClass[]) {
    const timeZone = await tenantTimeZone(this.tx, job.tenantId);
    // One teacher's assignments are serialised; the locks are taken in teacher id order (ADR 0022 section 8).
    const teachers = [...new Set(classes.flatMap((c) => (c.plan.teacherId && !c.plan.scheduleLater ? [c.plan.teacherId] : [])))].sort();
    for (const t of teachers) await lockTeacherAssignment(this.tx, job.tenantId, t);
    const out: ImportedClass[] = [];
    for (const c of classes) {
      const p = c.plan;
      const res = await createClass(
        { tx: this.tx, request: this.request },
        ctx,
        {
          branchId: job.branchId,
          courseId: p.courseId,
          code: p.code,
          name: p.name,
          startDate: p.startDate,
          slots: p.slots,
          teacherId: p.teacherId,
          roomId: p.roomId,
          maxStudents: p.maxStudents,
          minStudents: p.minStudents,
          scheduleLater: p.scheduleLater,
          clashOverride: c.clashReason ? { reasonCode: c.clashReason } : null,
        },
        { importJobId: job.id, ...(c.sessionsFrom ? { sessionsFrom: c.sessionsFrom } : {}), priorSessionCount: p.priorSessionCount },
      );
      if (!res.ok) return { ok: false as const };
      const [n] = await this.tx
        .select({ n: count(), first: min(classSession.startsAt) })
        .from(classSession)
        .where(and(eq(classSession.tenantId, job.tenantId), eq(classSession.classId, res.data.id)));
      out.push({ rowNumber: c.rowNumber, id: res.data.id, lessonsPlanned: n.n, firstDate: n.first ? toLocal(new Date(n.first), timeZone).date : null });
    }
    return { ok: true as const, classes: out };
  }

  async placeStudents(ctx: PermissionContext, job: Pick<ImportJob, "id" | "tenantId" | "branchId">, groups: ClassPlacement[]) {
    const places: { enrolmentId: string; classEnrolmentId: string }[] = [];
    for (const g of groups) {
      for (let i = 0; i < g.enrolmentIds.length; i += MAX_STUDENTS_PER_ADD) {
        const res = await addStudentsToClass({ tx: this.tx, request: this.request }, ctx, {
          classId: g.classId,
          enrolmentIds: g.enrolmentIds.slice(i, i + MAX_STUDENTS_PER_ADD),
          joinedOn: g.joinedOn,
          reasonCode: g.capacityReason,
          clashOverride: g.clashReason ? { reasonCode: g.clashReason } : null,
        });
        if (!res.ok) return { ok: false as const };
      }
      const rows = await this.tx
        .select({ id: classEnrolment.id, enrolmentId: classEnrolment.enrolmentId })
        .from(classEnrolment)
        .where(and(eq(classEnrolment.tenantId, job.tenantId), eq(classEnrolment.classId, g.classId), inArray(classEnrolment.enrolmentId, g.enrolmentIds)));
      for (const r of rows) if (r.enrolmentId) places.push({ enrolmentId: r.enrolmentId, classEnrolmentId: r.id });
    }
    return { ok: true as const, places };
  }

  async undoClasses(job: Pick<ImportJob, "id" | "tenantId">, placeIds: string[]) {
    let placesRemoved = 0;
    for (let i = 0; i < placeIds.length; i += 1000) {
      const gone = await this.tx
        .delete(classEnrolment)
        .where(and(eq(classEnrolment.tenantId, job.tenantId), inArray(classEnrolment.id, placeIds.slice(i, i + 1000))))
        .returning({ id: classEnrolment.id });
      placesRemoved += gone.length;
    }
    const [lessons] = await this.tx
      .select({ n: count() })
      .from(classSession)
      .where(and(eq(classSession.tenantId, job.tenantId), sql`${classSession.classId} in (select id from class where tenant_id = ${job.tenantId} and import_job_id = ${job.id})`));
    // Patterns and sessions go with the class.
    const gone = await this.tx
      .delete(schoolClass)
      .where(and(eq(schoolClass.tenantId, job.tenantId), eq(schoolClass.importJobId, job.id)))
      .returning({ id: schoolClass.id });
    return { placesRemoved, classesRemoved: gone.length, lessonsRemoved: lessons.n };
  }
}

/** text[] as one bound value (drizzle expands a JS array into a parameter list). */
const textArray = (xs: string[]) =>
  sql`(select coalesce(array_agg(v), '{}'::text[]) from jsonb_array_elements_text(${JSON.stringify(xs)}::jsonb) v)`;

const toStored = (r: typeof importRow.$inferSelect): StoredRow => ({
  rowNumber: r.rowNumber,
  data: r.data as RowData,
  status: r.status === "error" ? "error" : "valid",
  problems: r.errors as Problem[],
  action: (r.action as RowAction | null) ?? null,
  fillStudentId: r.studentId,
  teacherId: r.teacherId,
  corrections: (r.corrections as Record<string, unknown> | null) ?? null,
});

function inEditable() {
  return inArray(importJob.status, [...EDITABLE]);
}
