// Preview builds of the design demo (issue #392): a manual run of the workflow on a branch other than
// main publishes that branch, with a strip on every page so it is not mistaken for main.

/** Branch name safe to print in HTML and to pass through the leak scan: letters, digits and . _ / - only. */
export function previewLabel(ref: string | undefined): string | null {
  const name = (ref ?? "").trim().replace(/^refs\/(heads|tags)\//, "");
  if (!name || name === "main") return null;
  const safe = name.replace(/[^A-Za-z0-9._/-]/g, "-").slice(0, 80);
  return safe || null;
}

/** The strip added to every page of a preview build ("" for main). Wording: docs/content/glossary.md. */
export function previewBanner(template: string, ref: string | undefined): string {
  const label = previewLabel(ref);
  return label ? template.replaceAll("{{BRANCH}}", label) : "";
}
