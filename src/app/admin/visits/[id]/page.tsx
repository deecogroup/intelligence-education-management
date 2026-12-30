import { Suspense } from "react";
import { requireAdmin } from "@/lib/auth/admin/require";
import { OverviewView } from "../../_components/overview-view";
import { VisitScreen } from "../../_components/visit-screen";

export default function OverviewPage({ params }: PageProps<"/admin/visits/[id]">) {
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
    <VisitScreen session={session} id={id} view="overview">
      {(data) => <OverviewView data={data} />}
    </VisitScreen>
  );
}
