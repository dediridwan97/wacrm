import type { Conversation } from "@/types";

/** Satu perangkat WA yang bisa dipilih di switcher Kotak Masuk. */
export interface InboxDevice {
  /** OpenWA session id — kunci pilihan & pencocokan percakapan. */
  sessionId: string;
  /** whatsapp_devices.id bila session sudah terdaftar di DB. */
  deviceId: string | null;
  name: string;
  phone: string | null;
  active: boolean;
  /** Status gateway (ready/connected/…) bila diketahui. */
  status: string | null;
}

export const ALL_DEVICES = "all";
export const DEVICE_STORAGE_KEY = "labbaikwa-inbox-device";

interface DbDeviceRow {
  id?: string | null;
  session_id?: string | null;
  name?: string | null;
  phone?: string | null;
  active?: boolean | null;
}

interface GatewayDevice {
  id?: string | null;
  deviceId?: string | null;
  name?: string | null;
  phone?: string | null;
  active?: boolean | null;
  status?: string | null;
}

/**
 * Gabungkan session gateway dengan baris whatsapp_devices: gateway
 * memberi nama/status/phone live, DB memberi deviceId + flag active.
 * Session yang hanya ada di salah satu sisi tetap ditampilkan.
 */
export function mergeInboxDevices(
  gateway: GatewayDevice[],
  dbRows: DbDeviceRow[],
): InboxDevice[] {
  const bySession = new Map<string, InboxDevice>();
  for (const row of dbRows) {
    if (!row.session_id) continue;
    bySession.set(row.session_id, {
      sessionId: row.session_id,
      deviceId: row.id ?? null,
      name: row.name?.trim() || row.phone || "Perangkat WA",
      phone: row.phone ?? null,
      active: row.active ?? false,
      status: null,
    });
  }
  for (const d of gateway) {
    if (!d.id) continue;
    const prev = bySession.get(d.id);
    bySession.set(d.id, {
      sessionId: d.id,
      deviceId: d.deviceId ?? prev?.deviceId ?? null,
      name: d.name?.trim() || prev?.name || d.phone || "Perangkat WA",
      phone: d.phone ?? prev?.phone ?? null,
      active: d.active ?? prev?.active ?? false,
      status: d.status ?? prev?.status ?? null,
    });
  }
  return [...bySession.values()].sort(
    (a, b) =>
      Number(b.active) - Number(a.active) || a.name.localeCompare(b.name),
  );
}

/** Percakapan milik perangkat terpilih? "all" selalu cocok. */
export function matchesDevice(
  conversation: Pick<Conversation, "openwa_session_id" | "whatsapp_device_id">,
  selected: string,
  devices: InboxDevice[],
): boolean {
  if (selected === ALL_DEVICES) return true;
  if (conversation.openwa_session_id === selected) return true;
  const device = devices.find((d) => d.sessionId === selected);
  return Boolean(
    device?.deviceId && conversation.whatsapp_device_id === device.deviceId,
  );
}

/** Perangkat pemilik percakapan, untuk badge. Null bila tak dikenal. */
export function deviceForConversation(
  conversation: Pick<Conversation, "openwa_session_id" | "whatsapp_device_id">,
  devices: InboxDevice[],
): InboxDevice | null {
  return (
    devices.find(
      (d) =>
        (conversation.openwa_session_id &&
          d.sessionId === conversation.openwa_session_id) ||
        (conversation.whatsapp_device_id &&
          d.deviceId === conversation.whatsapp_device_id),
    ) ?? null
  );
}
