import { test as base, expect } from "@playwright/test";

/**
 * `test` that fails when the browser logs a next-intl `MISSING_MESSAGE` error (issue #431): a
 * client component used a namespace its area does not send (src/i18n/client-namespaces.ts), so
 * the page shows a raw key. Import `{ expect, test }` from here instead of "@playwright/test".
 * The check runs after the test body, so the failure names every missing key the page logged.
 */
export const test = base.extend<{ missingMessages: string[] }>({
  missingMessages: [
    async ({ page }, use) => {
      const found: string[] = [];
      const note = (text: string) => {
        if (text.includes("MISSING_MESSAGE")) found.push(text.split("\n")[0].slice(0, 300));
      };
      page.on("console", (msg) => {
        if (msg.type() === "error") note(msg.text());
      });
      page.on("pageerror", (err) => note(err.message));
      await use(found);
      expect(found, "the browser logged MISSING_MESSAGE: add the namespace to CLIENT_NAMESPACES").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
