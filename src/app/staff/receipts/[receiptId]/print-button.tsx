"use client";

import { PrinterIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Opens the browser's print dialog; the page's A5 print stylesheet does the layout (issue #85 AC3). */
export function PrintButton({ label }: { label: string }) {
  return (
    <Button type="button" variant="outline" className="h-touch md:h-10" onClick={() => window.print()} data-testid="receipt-print">
      <PrinterIcon aria-hidden className="size-4" />
      {label}
    </Button>
  );
}
