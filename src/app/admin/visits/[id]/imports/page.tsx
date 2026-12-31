import { Suspense } from "react";
import { requireAdmin } from "@/lib/auth/admin/require";
import { ImportsView } from "../../../_components/imports-view";
import { VisitScreen } from "../../../_components/visit-screen";

export default function ImportsPage({ params }: PageProps<"/admin/visits/[id]/imports">) {
  return (
    <Suspense>
      <Screen params={params} />
    </Suspense>
  );
}

async function Screen({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireAdmin();
  const { id } = await params;
  return (
    <VisitScreen session={session} id={id} view="imports">
      {(data) => <ImportsView rows={data} />}
    </VisitScreen>
  );
}
