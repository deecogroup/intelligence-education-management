// Vietnamese first. English may be added later; see CLAUDE.md.
export const locales = ["vi"] as const;
export type Locale = (typeof locales)[number];
export const defaultLocale: Locale = "vi";

// Default display time zone for tenants. Times are stored in UTC.
export const defaultTimeZone = "Asia/Ho_Chi_Minh";
