import { describe, expect, it } from "vitest";
import {
  ALL_DEVICES,
  deviceForConversation,
  matchesDevice,
  mergeInboxDevices,
} from "./device-filter";

const devices = mergeInboxDevices(
  [
    { id: "sess-a", name: "Dedi", phone: "6281", status: "ready", active: true },
    { id: "sess-b", name: "labbaikwa", phone: "6282", status: "ready" },
  ],
  [
    { id: "dev-a", session_id: "sess-a", name: null, phone: null, active: true },
    { id: "dev-c", session_id: "sess-c", name: "Cadangan", phone: "6283", active: false },
  ],
);

describe("mergeInboxDevices", () => {
  it("menggabungkan gateway + DB dan mempertahankan yang hanya di satu sisi", () => {
    expect(devices.map((d) => d.sessionId)).toEqual(["sess-a", "sess-c", "sess-b"]);
    expect(devices[0]).toMatchObject({ deviceId: "dev-a", name: "Dedi", active: true });
    expect(devices.find((d) => d.sessionId === "sess-b")?.deviceId).toBeNull();
  });
});

describe("matchesDevice", () => {
  it("all cocok untuk semua, termasuk percakapan lama tanpa session", () => {
    expect(matchesDevice({}, ALL_DEVICES, devices)).toBe(true);
  });
  it("cocok lewat openwa_session_id", () => {
    expect(matchesDevice({ openwa_session_id: "sess-a" }, "sess-a", devices)).toBe(true);
    expect(matchesDevice({ openwa_session_id: "sess-b" }, "sess-a", devices)).toBe(false);
  });
  it("cocok lewat whatsapp_device_id bila session kosong", () => {
    expect(matchesDevice({ whatsapp_device_id: "dev-a" }, "sess-a", devices)).toBe(true);
  });
  it("percakapan tanpa perangkat tidak masuk filter perangkat", () => {
    expect(matchesDevice({}, "sess-a", devices)).toBe(false);
  });
});

describe("deviceForConversation", () => {
  it("menemukan perangkat untuk badge", () => {
    expect(deviceForConversation({ openwa_session_id: "sess-b" }, devices)?.name).toBe("labbaikwa");
    expect(deviceForConversation({}, devices)).toBeNull();
  });
});
