import { describe, expect, it } from "vitest";
import { bannerFor } from "../app/src/pushtext";

describe("Today's notification banner", () => {
  it("stays out of the way when notifications work", () => {
    expect(bannerFor({ kind: "on" }, null)).toBeNull();
    expect(bannerFor({ kind: "unsupported" }, null)).toBeNull();
  });
  it("offers a one-tap fix only where a tap can fix it", () => {
    expect(bannerFor({ kind: "off" }, null)?.action).toBeTruthy();
    expect(bannerFor({ kind: "lost" }, null)?.action).toBeTruthy();
    expect(bannerFor({ kind: "failing", error: "The push key changed." }, null)).toMatchObject({ text: expect.stringContaining("push key changed"), action: expect.any(String) });
    expect(bannerFor({ kind: "blocked" }, null)?.action).toBeNull();
    expect(bannerFor({ kind: "needs-install" }, null)?.text).toMatch(/Add to Home Screen/);
  });
  it("puts a server problem first, whatever the device says", () => {
    expect(bannerFor({ kind: "on" }, "no-private-key")?.text).toMatch(/VAPID_PRIVATE_KEY secret is missing/);
    expect(bannerFor({ kind: "off" }, "keys-mismatch")?.action).toBeNull();
  });
});

describe("switched off on purpose", () => {
  it("is not reported as a problem", () => {
    expect(bannerFor({ kind: "off" }, null, true)).toBeNull();
    expect(bannerFor({ kind: "lost" }, null, true)).toBeNull();
    expect(bannerFor({ kind: "needs-install" }, null, true)).not.toBeNull();
    expect(bannerFor({ kind: "on" }, "no-private-key", true)).not.toBeNull();
  });
});
