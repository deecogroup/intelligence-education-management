"use client";

import { PrinterIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Opens the browser's print dialog; the page's A4 print stylesheet does the layout (issue #88). */
export function PrintButton({ label }: { label: string }) {
  return (
    <Button type="button" className="h-touch md:h-10" onClick={() => window.print()} data-testid="registration-form-print">
      <PrinterIcon aria-hidden className="size-4" />
      {label}
    </Button>
  );
}
