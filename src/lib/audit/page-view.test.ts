import { beforeEach, describe, expect, it, vi } from "vitest";

const connection = vi.fn();
let incoming = new Headers();
vi.mock("next/server", () => ({ connection: () => connection() }));
vi.mock("next/headers", () => ({ headers: async () => incoming }));

import { beginPageView } from "./page-view";

describe("beginPageView (issue #314)", () => {
  beforeEach(() => {
    connection.mockReset();
    connection.mockResolvedValue(undefined);
    incoming = new Headers({ "user-agent": "test-agent", "x-request-id": "req-1" });
  });

  it("waits for connection() before returning, so a prefetch render never reaches the audit write", async () => {
    let release!: () => void;
    connection.mockReturnValue(new Promise<void>((r) => (release = r)));
    let done = false;
    const pending = beginPageView().then((v) => {
      done = true;
      return v;
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(done).toBe(false); // a render that never gets a connection never resolves
    release();
    expect((await pending).serverAction).toBe(false);
  });

  it("records a normal page render and carries the user agent", async () => {
    const view = await beginPageView();
    expect(view.serverAction).toBe(false);
    expect(view.userAgent).toBe("test-agent");
  });

  it("flags a render that carries a next-action header (a hint only; auditPageView decides)", async () => {
    incoming.set("next-action", "abc123");
    expect((await beginPageView()).serverAction).toBe(true);
  });
});
