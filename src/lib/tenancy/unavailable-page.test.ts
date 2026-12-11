import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
import { escapeHtml, renderUnavailablePage } from "./unavailable-page";

const base = { name: "Trung tâm Mẫu B", logoUrl: null, primaryColor: "#047857" };

describe("renderUnavailablePage", () => {
  it("shows the center's name and the Vietnamese message", () => {
    const html = renderUnavailablePage(base);
    expect(html).toContain('<html lang="vi">');
    expect(html).toContain("<h1>Trung tâm Mẫu B</h1>");
    expect(html).toContain(vi.unavailable.title);
    expect(html).toContain(vi.unavailable.description);
    expect(html).toContain("color:#047857");
  });

  it("has no form, script or link to sign in", () => {
    const html = renderUnavailablePage(base);
    expect(html).not.toMatch(/<form|<script|<a\s/i);
  });

  it("escapes the center's name", () => {
    const html = renderUnavailablePage({ ...base, name: '<script>alert("x")</script>' });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  });

  it("ignores a primary color that is not a hex color", () => {
    const html = renderUnavailablePage({ ...base, primaryColor: "red}body{display:none" });
    expect(html).not.toContain("display:none");
  });

  it("renders only http(s) logos", () => {
    expect(renderUnavailablePage({ ...base, logoUrl: "https://cdn.example/logo.png" })).toContain(
      '<img src="https://cdn.example/logo.png" alt="Logo Trung tâm Mẫu B">',
    );
    expect(renderUnavailablePage({ ...base, logoUrl: "javascript:alert(1)" })).not.toContain("<img");
  });
});

describe("escapeHtml", () => {
  it("escapes the five HTML special characters", () => {
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });
});
