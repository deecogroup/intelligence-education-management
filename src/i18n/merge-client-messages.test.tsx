import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider, useTranslations } from "next-intl";
import { describe, expect, it } from "vitest";
import { MergeClientMessages } from "./merge-client-messages";

function Probe() {
  const a = useTranslations("outer");
  const b = useTranslations("inner");
  return <p>{`${a("x")}/${b("y")}`}</p>;
}

describe("MergeClientMessages", () => {
  it("keeps the messages of the provider above and adds its own", () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="vi" timeZone="Asia/Ho_Chi_Minh" messages={{ outer: { x: "một" } }}>
        <MergeClientMessages messages={{ inner: { y: "hai" } }}>
          <Probe />
        </MergeClientMessages>
      </NextIntlClientProvider>,
    );
    expect(html).toContain("một/hai");
  });
});
