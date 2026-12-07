import { getTranslations } from "next-intl/server";
import type { StaffSession } from "@/lib/auth";
import { UserMenu } from "./user-menu";

/** The user menu for a signed-in staff member: name and Vietnamese role label. */
export async function SignedInUserMenu({ session }: { session: StaffSession }) {
  const t = await getTranslations("shell.roles");
  return <UserMenu userName={session.fullName} roleLabel={t(session.role)} />;
}
