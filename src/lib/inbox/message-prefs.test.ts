import { describe, expect, it } from "vitest";
import type { Message } from "@/types";
import {
  EMPTY_PREFS,
  downloadFilename,
  forwardPayload,
  hideMessage,
  parseMessagePrefs,
  togglePinned,
  toggleStarred,
  unhideMessage,
} from "./message-prefs";

const msg = (patch: Partial<Message>): Message => ({
  id: "12345678-aaaa",
  conversation_id: "c1",
  sender_type: "customer",
  content_type: "text",
  content_text: "halo",
  status: "read",
  created_at: "2026-12-26T00:00:00Z",
  ...patch,
});

describe("message prefs", () => {
  it("parses garbage as empty", () => {
    expect(parseMessagePrefs(null)).toEqual(EMPTY_PREFS);
    expect(parseMessagePrefs("{nope")).toEqual(EMPTY_PREFS);
    expect(parseMessagePrefs('{"starred":[1,"a"],"pinned":{"c":2}}')).toEqual({
      starred: ["a"],
      hidden: [],
      pinned: {},
    });
  });

  it("toggles star, hide/unhide, and one pin per conversation", () => {
    let p = toggleStarred(EMPTY_PREFS, "m1");
    expect(p.starred).toEqual(["m1"]);
    p = toggleStarred(p, "m1");
    expect(p.starred).toEqual([]);

    p = hideMessage(p, "m2");
    p = hideMessage(p, "m2");
    expect(p.hidden).toEqual(["m2"]);
    expect(unhideMessage(p, "m2").hidden).toEqual([]);

    p = togglePinned(p, "c1", "m1");
    p = togglePinned(p, "c1", "m3");
    expect(p.pinned).toEqual({ c1: "m3" });
    p = togglePinned(p, "c1", "m3");
    expect(p.pinned).toEqual({});
  });
});

describe("forwardPayload", () => {
  it("forwards text as text", () => {
    expect(forwardPayload(msg({}))).toEqual({
      message_type: "text",
      content_text: "halo",
    });
  });

  it("forwards media with caption, audio without", () => {
    expect(
      forwardPayload(
        msg({ content_type: "image", media_url: "/api/whatsapp/media/9", content_text: "flyer" }),
      ),
    ).toEqual({
      message_type: "image",
      media_url: "/api/whatsapp/media/9",
      content_text: "flyer",
      filename: undefined,
    });
    expect(
      forwardPayload(msg({ content_type: "audio", media_url: "https://x/a.ogg" }))
        ?.content_text,
    ).toBeUndefined();
  });

  it("falls back to rendered text for template/interactive, null when empty", () => {
    expect(
      forwardPayload(msg({ content_type: "template", content_text: "promo" })),
    ).toEqual({ message_type: "text", content_text: "promo" });
    expect(forwardPayload(msg({ content_text: "  " }))).toBeNull();
    expect(
      forwardPayload(msg({ content_type: "image", media_url: undefined, content_text: "" })),
    ).toBeNull();
  });
});

describe("downloadFilename", () => {
  it("keeps document names, synthesises others", () => {
    expect(
      downloadFilename(msg({ content_type: "document", content_text: "Itinerary.pdf" })),
    ).toBe("Itinerary.pdf");
    expect(downloadFilename(msg({ content_type: "image" }))).toBe(
      "labbaikwa-12345678.jpg",
    );
  });
});
