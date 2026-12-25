"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import type { Message } from "@/types";
import { forwardPayload } from "@/lib/inbox/message-prefs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface Target {
  key: string;
  name: string;
  phone: string;
  conversationId?: string;
  contactId: string;
}

interface ForwardDialogProps {
  /** Messages to forward; empty/null keeps the dialog closed. */
  messages: Message[] | null;
  currentConversationId: string;
  onClose: () => void;
}

/**
 * WhatsApp-style forward picker: search existing chats and contacts,
 * pick one or more targets, send each message through the normal
 * /api/whatsapp/send path (so transport, 24h-window rules, and
 * persistence behave exactly like a manual send). Contacts without a
 * conversation yet are targeted by contact_id, which find-or-creates
 * the thread server-side.
 */
export function ForwardDialog({
  messages,
  currentConversationId,
  onClose,
}: ForwardDialogProps) {
  const t = useTranslations("Inbox.actions");
  const [targets, setTargets] = useState<Target[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);

  const open = !!messages && messages.length > 0;

  // Reset the picker each time it opens (render-time adjustment, not an
  // effect — react-hooks/set-state-in-effect).
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery("");
      setPicked(new Set());
      setLoading(true);
    }
  }

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const supabase = createClient();
    (async () => {
      const [convs, contacts] = await Promise.all([
        supabase
          .from("conversations")
          .select("id, contact:contacts(id, name, phone)")
          .order("last_message_at", { ascending: false })
          .limit(200),
        supabase
          .from("contacts")
          .select("id, name, phone")
          .order("name")
          .limit(200),
      ]);
      if (cancelled) return;
      const byContact = new Map<string, Target>();
      type ConvRow = {
        id: string;
        contact: { id: string; name?: string; phone: string } | null;
      };
      for (const row of (convs.data ?? []) as unknown as ConvRow[]) {
        if (!row.contact || row.id === currentConversationId) continue;
        byContact.set(row.contact.id, {
          key: row.contact.id,
          name: row.contact.name || row.contact.phone,
          phone: row.contact.phone,
          conversationId: row.id,
          contactId: row.contact.id,
        });
      }
      for (const c of contacts.data ?? []) {
        if (byContact.has(c.id)) continue;
        byContact.set(c.id, {
          key: c.id,
          name: c.name || c.phone,
          phone: c.phone,
          contactId: c.id,
        });
      }
      setTargets([...byContact.values()]);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, currentConversationId]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return targets;
    return targets.filter(
      (x) =>
        x.name.toLowerCase().includes(q) ||
        x.phone.replace(/\D/g, "").includes(q.replace(/\D/g, "") || q),
    );
  }, [targets, query]);

  const toggle = (key: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const handleSend = async () => {
    if (!messages || picked.size === 0 || sending) return;
    const payloads = messages
      .map(forwardPayload)
      .filter((p): p is NonNullable<typeof p> => p !== null);
    if (payloads.length === 0) {
      toast.error(t("forwardNone"));
      return;
    }
    setSending(true);
    let failures = 0;
    let lastReason = "";
    for (const target of targets.filter((x) => picked.has(x.key))) {
      for (const payload of payloads) {
        try {
          const res = await fetch("/api/whatsapp/send", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...(target.conversationId
                ? { conversation_id: target.conversationId }
                : { contact_id: target.contactId }),
              ...payload,
            }),
          });
          if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            failures += 1;
            lastReason = data?.error || `HTTP ${res.status}`;
          }
        } catch (err) {
          failures += 1;
          lastReason = err instanceof Error ? err.message : "network";
        }
      }
    }
    setSending(false);
    if (failures === 0) {
      toast.success(t("forwardSent"));
      onClose();
    } else {
      toast.error(t("forwardFailed", { reason: lastReason }));
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85dvh] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("forwardTitle")}</DialogTitle>
        </DialogHeader>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("forwardSearch")}
            className="pl-9"
            autoFocus
          />
        </div>
        <div className="-mx-1 max-h-[45dvh] overflow-y-auto px-1">
          {loading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : visible.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t("forwardEmpty")}
            </p>
          ) : (
            visible.map((target) => {
              const selected = picked.has(target.key);
              return (
                <button
                  key={target.key}
                  type="button"
                  onClick={() => toggle(target.key)}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-muted",
                    selected && "bg-muted",
                  )}
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--wa-avatar)] font-medium text-[var(--wa-muted)]">
                    {target.name.charAt(0).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {target.name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {target.phone}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border",
                      selected
                        ? "border-transparent bg-[var(--wa-green,#25d366)] text-white"
                        : "border-border",
                    )}
                  >
                    {selected && <Check className="h-3.5 w-3.5" />}
                  </span>
                </button>
              );
            })
          )}
        </div>
        <p className="text-xs text-muted-foreground">{t("forwardHint")}</p>
        <Button
          onClick={() => void handleSend()}
          disabled={picked.size === 0 || sending}
          className="w-full"
        >
          {sending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {t("forwardSend", { count: picked.size })}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
