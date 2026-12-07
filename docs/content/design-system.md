# Design system

Living reference: open `/design-system` in the running app. Owned by `ux-content`.

## Building screens

- Use the components in `src/components/ui/` (shadcn/ui on Radix and Tailwind). Add new shadcn components in the same style; do not add a second component library.
- Use theme colors only: `bg-primary`, `text-primary-foreground`, `text-primary-text` (primary as text on white), `bg-muted`, `text-muted-foreground`, `bg-destructive`, `bg-success`, `bg-warning`, `border`, `ring`. Never hard-code hex colors in screens; tenant branding would not apply.
- Status badges: `<Badge variant="success | warning | destructive | secondary | outline">`. Pick by meaning (paid, overdue, present, excused, absent, pending), not by color.
- Every list has an `EmptyState`; every load or save failure has an `ErrorState` or a `toast.error`. Pass translated text; no strings outside `messages/vi.json`.
- Touch targets on phone screens are at least 44 px: use `h-touch`, `size-touch`, `min-h-touch` or `<Button size="lg">`. Inputs are 44 px tall with 16 px text on phones (no iOS zoom), 40 px on desktop.

## Shells

| Shell | Route | Layout |
|---|---|---|
| Sign-in | `/login` | `AuthShell`: branded header, centered card |
| Staff | `/staff/*` | `StaffShell`: header, sidebar with branch switcher and user menu from 1024 px; menu sheet below |
| Teacher | `/teacher/*` | `MobileShell shell="teacher"`: header, one column, bottom navigation (4 items) |
| Portal | `/portal/*` | `MobileShell shell="portal"`: as teacher, plus child switcher when a parent has 2+ children |

Navigation items are in `src/components/shells/nav-config.ts`. A section without a feature yet shows a "coming soon" placeholder. Replace it by adding a real `page.tsx` under the section's folder.

## Tenant theming

- `resolveTheme(branding)` in `src/lib/theme/tenant-theme.ts` turns a tenant's logo, name, primary and secondary colors into theme tokens. Invalid colors fall back to the neutral default; logo URLs must be `https:` or same-origin paths.
- Foreground colors are computed so every text/background pair meets WCAG AA (4.5:1). A unit test checks this for the default theme and a spread of tenant colors.
- `getTenantTheme()` is the single place that reads branding for a request. It returns the default until the tenant is resolved from the subdomain (#4) and settings are read from `tenant_setting` (#3).
- Shells apply the theme to the whole page with `TenantThemeStyle`, so dialogs and menus (portals) are themed too. `globals.css` holds the same default values; a unit test keeps them in sync.

Out of scope for now: dark mode, per-tenant fonts.
