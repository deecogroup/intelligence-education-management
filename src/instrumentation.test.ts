import { afterEach, describe, expect, it, vi } from "vitest";

const envMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/env", () => ({ env: envMock }));

import { register } from "./instrumentation";

describe("register() startup check (ADR 0009 §2)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    envMock.mockReset();
  });

  it("stops the server when the configuration is invalid", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    envMock.mockImplementation(() => {
      throw new Error("OTP_CHANNEL=fake is not allowed when DEPLOY_ENV=production");
    });
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await register();
    expect(exit).toHaveBeenCalledWith(1);
    expect(log.mock.calls[0][0]).toContain("OTP_CHANNEL=fake");
  });

  it("starts normally with a valid configuration", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await register();
    expect(envMock).toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });

  it("does nothing in the edge runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await register();
    expect(envMock).not.toHaveBeenCalled();
  });
});
