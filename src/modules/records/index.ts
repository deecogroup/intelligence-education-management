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
  getTuitionStatus,
  MAX_PAYMENT_VND,
  PAYMENT_DB_ERRORS,
  PAYMENT_SCHEDULE_DB_ERRORS,
  PAYMENT_SCHEDULE_MATCHES,
  paymentErrorFigures,
  paymentScheduleErrorFigures,
  recordPayment,
  replacePaymentSchedule,
  voidPayment,
  type EnrolmentTuitionStatus,
  type InstalmentPaid,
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
export { getReceipt, recordReceiptDownload, type ReceiptView } from "./receipts";
