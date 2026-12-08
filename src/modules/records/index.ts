// Slice A (records & money) public functions. Other slices import from "@/modules/records" only.
export { canSeeTuition, TUITION_ROLES } from "./tuition";
export {
  contextCanSeeTuition,
  listCourses,
  listStudentEnrolments,
  type CourseListItem,
  type StudentEnrolment,
} from "./read";
export {
  getInstalmentAllocation,
  getPaymentSchedule,
  getPaymentSchedules,
  getPaymentScheduleStatus,
  correctPayment,
  getTuitionStatus,
  listEnrolmentPayments,
  MAX_PAYMENT_VND,
  PAYMENT_DB_ERRORS,
  PAYMENT_SCHEDULE_DB_ERRORS,
  PAYMENT_SCHEDULE_MATCHES,
  paymentErrorFigures,
  PAYMENT_IMPORT_DB_ERRORS,
  importPayment,
  undoImportedPayments,
  type ImportPaymentInput,
  paymentScheduleErrorFigures,
  recordPayment,
  replacePaymentSchedule,
  voidPayment,
  type CorrectedPayment,
  type CorrectPaymentInput,
  type EnrolmentTuitionStatus,
  type InstalmentPaid,
  type PaymentLine,
  type PaymentSchedule,
  type PaymentScheduleMatch,
  type PaymentScheduleState,
  type ReplacedPaymentSchedule,
  type ReplacePaymentScheduleInput,
  type ScheduledInstalment,
  type RecordedPayment,
  type RecordPaymentInput,
  type VoidedPayment,
} from "./payments";
export {
  getReceipt,
  recordReceiptDownload,
  type ReceiptView,
} from "./receipts";
export {
  exportTuitionLedger,
  listTuitionLedger,
  recordLedgerExport,
  TUITION_LEDGER_DB_ERRORS,
  tuitionLedgerTotals,
  type TuitionLedgerExport,
  type TuitionLedgerPage,
  type TuitionLedgerRow,
  type TuitionLedgerTotals,
} from "./ledger";
export {
  decodeTuitionLedgerCursor,
  encodeTuitionLedgerCursor,
  TUITION_LEDGER_EXPORT_MAX,
  TUITION_LEDGER_MAX_PAGE,
  TUITION_LEDGER_PAGE_SIZE,
  tuitionLedgerFilterSchema,
  type TuitionLedgerCursor,
  type TuitionLedgerFilter,
} from "./ledger-params";
export {
  getRegistrationForm,
  recordRegistrationFormPrint,
  type RegistrationForm,
} from "./registration-form";
export { policyBlocks, type PolicyBlock } from "./registration-form-policy";
export {
  EARNED_TUITION_DB_ERRORS,
  earnedTuitionQuerySchema,
  getEarnedTuition,
  type EarnedTuitionQuery,
  type EarnedTuitionReport,
} from "./earned-tuition";
export {
  computeEarnedTuitionLine,
  earnedToDate,
  sumEarnedTuition,
  type EarnedTuitionAsOf,
  type EarnedTuitionEndReason,
  type EarnedTuitionInput,
  type EarnedTuitionLine,
  type EarnedTuitionTotals,
} from "./earned-tuition-model";
