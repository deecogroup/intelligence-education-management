import { and, asc, eq, inArray } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { branch, withTenant } from "@/db";
import { listRooms } from "@/features/rooms/service";
import { requireStaff } from "@/lib/auth";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope } from "@/lib/permissions";
import { ImportLinkButton } from "../students/import/import-link-button";
import { RoomsView } from "./rooms-view";

// Rooms (issue #35). Office staff screen, desktop-first, usable at 375 px. Every staff role
// sees the rooms of the branches in the switcher's scope; the owner and branch managers of the
// branch add, edit, deactivate and delete them.
export default function RoomsPage() {
  return (
    <Suspense>
      <RoomsPageContent />
    </Suspense>
  );
}

async function RoomsPageContent() {
  const session = await requireStaff();
  const t = await getTranslations("rooms");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "rooms"))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const { rooms, branches } = await withTenant(session.ctx, async (tx) => ({
    rooms: await listRooms(tx, session, scope.branchIds),
    // Names of the user's own branches only (owners: all).
    branches: session.branchIds.length
      ? await tx
          .select({ id: branch.id, name: branch.name, status: branch.status })
          .from(branch)
          .where(and(eq(branch.tenantId, session.ctx.tenantId), inArray(branch.id, [...session.branchIds])))
          .orderBy(asc(branch.code))
      : [],
  }));
  const writable = new Set(allowedBranchIdsFor(session, "write", "rooms"));
  // A new room goes to a branch in the current scope where the user manages rooms.
  const addTo = branches.filter((b) => scope.branchIds.includes(b.id) && writable.has(b.id) && b.status === "active");
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        <ImportLinkButton session={session} kind="rooms" />
      </div>
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <RoomsView
        rooms={rooms}
        branches={branches.map((b) => ({ id: b.id, name: b.name }))}
        addBranches={addTo.map((b) => ({ id: b.id, name: b.name }))}
        showBranch={scope.branchIds.length > 1}
      />
    </div>
  );
}
