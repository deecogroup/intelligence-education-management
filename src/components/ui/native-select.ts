// Shared class for native <select> elements (filters, dialogs, forms). Same height rules as Input
// and SelectTrigger: 44 px (h-touch) on touch screens at any width, 40 px with a mouse from md up.
// 16 px text on phones stops iOS from zooming into the field.
export const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive md:h-10 md:text-sm pointer-coarse:h-touch";
