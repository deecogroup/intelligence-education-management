# 0012 – Server-side PDF generation (receipts first)

**Status:** Accepted by the architect on 2026-12-08, under the owner's delegation of technical
decisions (issue #85). The receipt's content and wording stay an owner question (`defaults.md`
row 47); this record only decides how PDFs are made.

## Context

Issue #85 AC3: staff download a receipt as a PDF generated on the server, with Vietnamese
diacritics rendered correctly, and an A5 print page in the browser. More documents will follow
(registration form #88, statements, the owner's reports), so the choice is for the app, not one
screen.

Constraints: portability (`0001`, `0002`): Docker images on `node:22-alpine`, `output:
"standalone"`, no provider service; a small image and a fast cold start; Vietnamese needs a font
that has the precomposed Vietnamese letters (ă â đ ê ô ơ ư with five tone marks, e.g. "ỷ", "ậ",
"ưở"); the repository is public, so a font must be redistributable; the PDF is a money record
(tuition, restricted), so it is never cached by a CDN or rendered by a third party.

## Options

1. **Headless Chromium** (Playwright or Puppeteer printing the receipt page). Pixel-identical
   to the print page and reuses the React layout. But it adds Chromium and its libraries to the
   runtime image (several hundred MB on Alpine, which needs the distribution's `chromium`
   package rather than the bundled build), a browser process per request or a pool, memory per
   render, sandbox flags in containers, and a separate security surface (the page must be
   rendered with the user's session or a signed internal URL). Rejected for the runtime image.
2. **An external rendering service** (Gotenberg container or a SaaS API). Gotenberg is portable
   but is one more service to run, monitor and secure; a SaaS sends tuition data and minors'
   names to a third party. Rejected.
3. **pdf-lib + @pdf-lib/fontkit** (pure JS). Small and dependency-light, but drawing only: no
   line wrapping or text layout, and the package has had no release since 2021 (`1.17.1`).
   Rejected in favour of 4.
4. **PDFKit** (pure JS, MIT, maintained; `0.21.0` on npm). Text layout with wrapping and
   alignment, PNG/JPEG images, embeds TrueType/OpenType fonts through fontkit with subsetting
   and OpenType shaping, and writes a ToUnicode map (the text stays selectable and searchable).
   About 12 MB in `node_modules` with its dependencies, nothing native. **Chosen**, with an
   embedded OFL font.

Spike (2026-12-08, outside the repository): PDFKit 0.21.0 with Be Vietnam Pro Regular and
SemiBold, A5, rendered "PHIẾU THU – Đã hủy", "Một triệu năm trăm nghìn đồng", "Nguyễn Thị Ánh
Mẫu" and "ưởỡựậẫẻỷ" correctly (checked by rasterising and by `pdftotext`); the file was 14 KB
with both fonts subset.

## Decision

- **Library:** `pdfkit` `0.21.0` (exact version in `package.json`, runtime dependency) and
  `@types/pdfkit` `0.17.7` (dev; PDFKit 0.21 ships no types: if the types lag behind an API in
  use, write a narrow local declaration instead of `any`). Install with `pnpm add
  pdfkit@0.21.0` and `pnpm add -D @types/pdfkit@0.17.7` (the npm registry is reachable from
  the agents' environment). Add `"pdfkit"` to `serverExternalPackages` in `next.config.ts`
  (next to `pg-boss`), so Next.js does not bundle it.
- **Font:** Be Vietnam Pro (SIL Open Font License 1.1; designed for Vietnamese), static TTFs
  `BeVietnamPro-Regular.ttf` and `BeVietnamPro-SemiBold.ttf` from the Google Fonts repository
  (`https://raw.githubusercontent.com/google/fonts/main/ofl/bevietnampro/<file>`), checked in
  under `assets/fonts/be-vietnam-pro/` with `OFL.txt` from the same folder and a short
  `README.md` naming the source URL and the files' SHA-256 (fetched 2026-12-08: Regular
  `cd1ef6e9d7db28ad5cdb88a65ccbe693870e60d340b791f349d248342b4fe4c3`, SemiBold
  `bd8e27eb02720b9d91e59e4f10a90878643219f25ce6a8d9a4f06a8a88d3bb71`). Not under `public/`: the
  PDF code reads the files from disk, the browser never needs them. Include them in the
  standalone output with `outputFileTracingIncludes: { "/**": ["./assets/fonts/**"] }` (or the
  route's path) in `next.config.ts`, and resolve them from `process.cwd()`; the Docker image
  needs no other change. The web screens keep the system font stack.
- **Where the code lives:** a small renderer per document in its slice, here
  `src/features/receipts/pdf.ts` exporting `renderReceiptPdf(view: ReceiptView, labels:
  ReceiptLabels): Promise<Uint8Array>`, pure (no database, no `next/*`), so it is unit-tested by
  rendering and checking the text with a PDF text extractor or by asserting on the document
  calls. Labels come from the i18n files (all user-facing text), passed in. Shared bits (font
  registration, A5 page setup, money and date formatting) go to `src/lib/pdf/` when the second
  document arrives, not before.
- **Document rules:**
  - Create the document with `new PDFDocument({ size: "A5", margin: <pt>, font: <Regular TTF
    path>, info: { Title: <receipt number> } })`: passing `font` avoids loading the standard
    Helvetica metrics. Register SemiBold for headings. No standard PDF fonts anywhere: they have
    no Vietnamese letters.
  - Normalise every string to NFC before drawing (`glossary.md`: NFC everywhere); data is
    stored NFC, but labels and names from imports may not be.
  - Amounts: `formatVnd()` (`src/lib/format/money.ts`) in figures and `vndInWords()` (below) in
    words. Dates: `formatDateTime(value, timeZone)` and `formatDate` (`src/lib/format/date.ts`) in the tenant's time zone (`ReceiptView.center.timeZone`).
  - Logo: embedded only when `safeLogoUrl()` returns a same-origin path (a file under `public/`,
    read from disk) and it is PNG or JPEG. A remote `https:` logo is **not** fetched by the
    server in this issue (fetching tenant-supplied URLs from the server is an SSRF risk); the
    PDF then shows the center's name only. Logo upload through the storage adapter will give
    the PDF a safe source later.
  - A voided payment (AC4): a visible "Đã hủy" mark (glossary spelling) near the number, plus
    the void date and reason.
- **Response:** a route handler under the staff area, `GET` returning `application/pdf` with
  `Content-Disposition: attachment; filename="<receipt number>.pdf"` (ASCII number only),
  `Cache-Control: private, no-store`. In one `withTenant` transaction: `can("tuition", "read")`
  (403), `getReceipt()` (null = 404), `recordReceiptDownload()` (AC6), then render. If rendering
  fails after the audit insert, the transaction rolls back with it.
- **Print (AC3):** the browser prints the receipt page with an A5 `@page` stylesheet; no server
  work and no audit entry.

## Consequences

- No browser in the runtime image; the image grows by about 12 MB of JavaScript and 270 KB of
  fonts. Rendering is in-process and fast (milliseconds for one page).
- The PDF layout is written twice (React for the screen and print page, PDFKit for the PDF).
  Accepted: receipts are simple and their content is one `ReceiptView`; a visual change is made
  in both places (the architect review checks both).
- Complex scripts beyond Vietnamese are not a concern for this product.
- If a later document needs rich HTML (long reports with tables), revisit with a Chromium
  worker image separate from the web image; this record does not block that.

## Vietnamese amount in words (contract for builders)

`src/lib/format/words.ts`, pure TypeScript, unit-tested in `src/lib/format/words.test.ts`:

```ts
/**
 * An amount of VND in Vietnamese words, lowercase, ending in "đồng":
 * 1_500_000 -> "một triệu năm trăm nghìn đồng". Throws RangeError for a negative, fractional or
 * unsafe number, or above 999_999_999_999 (MAX_PAYMENT_VND).
 */
export function vndInWords(amount: number): string;
```

Rules (the common accounting style):

- Digits: không, một, hai, ba, bốn, năm, sáu, bảy, tám, chín. Scales: nghìn, triệu, tỷ.
- Each group of three digits is read as "<x> trăm <y> mươi <z>", then its scale; groups that
  are entirely zero are skipped (1_000_500 -> "một triệu năm trăm đồng").
- In every group but the first, a hundreds digit of zero is read "không trăm"
  (1_005_000 -> "một triệu không trăm linh năm nghìn đồng"; 2_050 -> "hai nghìn không trăm năm
  mươi đồng").
- Tens of zero with a units digit: "linh" (105 -> "một trăm linh năm").
- 10-19: "mười", then the unit; 15 -> "mười lăm".
- 20 and above: "<x> mươi"; units 1 -> "mốt" (21 "hai mươi mốt"), 5 -> "lăm" (25 "hai mươi
  lăm"), 4 -> "bốn" (not "tư": neutral across regions; ux-content may decide otherwise in the
  glossary).
- 0 -> "không đồng". The caller capitalises the first letter where a sentence starts ("Bằng
  chữ: Một triệu …"); keep that in the i18n string, not in the helper.

Test cases at least: 0, 5, 10, 15, 21, 24, 25, 101, 105, 110, 115, 1_000, 1_005_000, 2_050,
1_000_500, 1_500_000, 10_000_000, 1_000_000_000, 999_999_999_999, and the refusals.
