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
  getTuitionStatus,
  PAYMENT_DB_ERRORS,
  recordPayment,
  voidPayment,
  type EnrolmentTuitionStatus,
  type RecordedPayment,
  type RecordPaymentInput,
  type VoidedPayment,
} from "./payments";
