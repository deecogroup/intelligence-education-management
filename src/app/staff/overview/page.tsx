import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { OVERVIEW_SECTIONS } from "./overview-tabs";

// Owner > Business performance (issue #156): the hub. Each section is its own page with its own permission
// (money and students and growth now; teaching and costs later); the hub sends the user to the first one they may read.
// Someone who may read none goes to the money page too, which shows the refusal and audits it (once: this page
// writes nothing itself).
const SECTIONS = OVERVIEW_SECTIONS;

export default async function OverviewHubPage() {
  const session = await requireStaff();
  const first = SECTIONS.find((s) => can(session, s.action, s.resource)) ?? SECTIONS[0];
  redirect(first.path);
}
