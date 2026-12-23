import { expect, type Locator } from "@playwright/test";

/**
 * Waits until React has hydrated the element (it then carries its props under a `__reactProps$...` key).
 * A click on a server-rendered button before that does nothing, and Playwright does not retry it, so a
 * test that opens a dialog right after `page.goto` waits for this first (#583).
 */
export async function expectHydrated(locator: Locator) {
  await expect
    .poll(() => locator.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps$"))), {
      message: "the element has not been hydrated by React (no __reactProps$ key)",
    })
    .toBe(true);
}
