import { expect, type Page } from "@playwright/test";

/**
 * Waits until the page's content has streamed in: `main` has text and no skeleton is marked busy
 * (a page without `main`, such as the sign-in page or a plain error page, needs text in `body`).
 * Pages stream their content behind Suspense, so right after `page.goto` `main` is empty or a one-line
 * skeleton, and an "absent" check (`toHaveCount(0)`, `not.toContain...`) passes without checking anything.
 * Call this before the first such check on a freshly loaded page (#584); it is no substitute for waiting
 * for the specific element when the test needs it.
 */
export async function contentLoaded(page: Page) {
  await expect
    .poll(
      () =>
        page
          .evaluate(() => {
            const root = document.querySelector("main") ?? document.body;
            return root.innerText.trim().length > 0 && document.querySelector('[aria-busy="true"]') === null;
          })
          // A redirect or a client navigation destroys the page being read: look again on the new one.
          .catch(() => false),
      { message: "the page content has not loaded (main is empty or still a skeleton)" },
    )
    .toBe(true);
}
