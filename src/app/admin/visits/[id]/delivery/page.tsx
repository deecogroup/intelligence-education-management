import { Suspense } from "react";
import { requireAdmin } from "@/lib/auth/admin/require";
import { DeliveryView } from "../../../_components/delivery-view";
import { VisitScreen } from "../../../_components/visit-screen";

export default function DeliveryPage({ params }: PageProps<"/admin/visits/[id]/delivery">) {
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
    <VisitScreen session={session} id={id} view="delivery">
      {(data) => <DeliveryView rows={data} now={new Date()} />}
    </VisitScreen>
  );
}
