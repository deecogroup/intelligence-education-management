import { SectionPlaceholder } from "@/components/shells/section-placeholder";

// Placeholder: shows no family data, so the layout's requirePortal() is its guard. A page that
// loads data calls requirePortal() itself first (0007), once the portal context exists.
export default function PortalHomePage() {
  return <SectionPlaceholder shell="portal" segment="" />;
}
