// Slice A (records & money) public functions. Other slices import from "@/modules/records" only.
export { canSeeTuition, TUITION_ROLES } from "./tuition";
export {
  contextCanSeeTuition,
  listCourses,
  listStudentEnrolments,
  type CourseListItem,
  type StudentEnrolment,
} from "./read";
