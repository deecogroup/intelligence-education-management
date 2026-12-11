import type { ReactNode } from "react";
import { ClientMessages } from "@/i18n/client-messages";

// Sends the browser only the message namespaces this area's client components use (src/i18n/client-namespaces.ts).
export default function Layout({ children }: { children: ReactNode }) {
  return <ClientMessages area="staff/notifications">{children}</ClientMessages>;
}
