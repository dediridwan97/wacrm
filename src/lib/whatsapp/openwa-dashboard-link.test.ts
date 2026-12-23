import { describe, expect, it } from "vitest";
import { openWaDashboardUrl } from "./openwa-dashboard-link";

describe("openWaDashboardUrl", () => {
  it("returns the stored base url as the dashboard address", () => {
    expect(openWaDashboardUrl("http://localhost:2785")).toBe(
      "http://localhost:2785",
    );
    expect(
      openWaDashboardUrl("https://abc.trycloudflare.com/"),
    ).toBe("https://abc.trycloudflare.com");
  });

  it("strips a stored /api suffix", () => {
    expect(openWaDashboardUrl("https://openwa.example.com/api")).toBe(
      "https://openwa.example.com",
    );
    expect(openWaDashboardUrl("https://openwa.example.com/api/")).toBe(
      "https://openwa.example.com",
    );
  });

  it("never carries credentials, query, or fragment into the menu link", () => {
    expect(
      openWaDashboardUrl("https://user:pass@openwa.example.com/?k=v#x"),
    ).toBe("https://openwa.example.com");
  });

  it("returns null when the base url is empty or invalid", () => {
    expect(openWaDashboardUrl(null)).toBeNull();
    expect(openWaDashboardUrl(undefined)).toBeNull();
    expect(openWaDashboardUrl("")).toBeNull();
    expect(openWaDashboardUrl("   ")).toBeNull();
    expect(openWaDashboardUrl("bukan-url")).toBeNull();
    expect(openWaDashboardUrl("javascript:alert(1)")).toBeNull();
  });
});
