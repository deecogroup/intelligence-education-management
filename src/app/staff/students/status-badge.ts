import type { StudentStatus } from "@/db/schema";

/** Badge variant for a student status (by meaning: studying, not yet, left). */
export const STATUS_BADGE: Record<StudentStatus, "success" | "secondary" | "outline"> = {
  enrolled: "success",
  lead: "secondary",
  left: "outline",
};
