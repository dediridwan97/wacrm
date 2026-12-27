import { describe, expect, it } from "vitest";
import { catalogFlyerFallbackUrl } from "./catalog-media-fallback";

describe("catalogFlyerFallbackUrl", () => {
  it("recovers the 14 Mar flyer preview from its caption", () => {
    expect(
      catalogFlyerFallbackUrl(
        "image",
        "Flyer paket 14 Maret 2027 Liburan Syawal ya kak.",
      ),
    ).toBe("/paket/mar14.jpg");
  });

  it("distinguishes 28 Feb Light from Super Hemat", () => {
    expect(
      catalogFlyerFallbackUrl("image", "Flyer paket 28 Februari 2027 Light Itikaf ya kak."),
    ).toBe("/paket/feb28light.jpg");
    expect(
      catalogFlyerFallbackUrl(
        "image",
        "Flyer paket 28 Februari 2027 Super Hemat Itikaf ya kak.",
      ),
    ).toBe("/paket/feb28sh.jpg");
  });

  it("does not guess for non-flyer or non-image messages", () => {
    expect(catalogFlyerFallbackUrl("image", "foto hotel 14 Maret")).toBeNull();
    expect(
      catalogFlyerFallbackUrl("document", "Flyer paket 14 Maret 2027 ya kak."),
    ).toBeNull();
    expect(catalogFlyerFallbackUrl("image", null)).toBeNull();
  });
});
