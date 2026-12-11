import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { can } from "@/lib/permissions";

// Owner > Business performance (issue #156): the hub. Each section is its own page with its own permission
// (money now; students, teaching and costs later); the hub sends the user to the first one they may read.
// Someone who may read none goes to the money page too, which shows the refusal and audits it (once: this page
// writes nothing itself).
const SECTIONS = [{ path: "/staff/overview/money", action: "read", resource: "finance_reports" }] as const;

export default async function OverviewHubPage() {
  const session = await requireStaff();
  const first = SECTIONS.find((s) => can(session, s.action, s.resource)) ?? SECTIONS[0];
  redirect(first.path);
}
