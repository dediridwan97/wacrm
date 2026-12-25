"use client";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

/** Jumlah antrean Butuh CS untuk badge sidebar (realtime). */
export function useHandoffQueueCount(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    const load = async () => {
      const { count: n } = await supabase
        .from("conversations")
        .select("id", { count: "exact", head: true })
        .eq("ai_autoreply_disabled", true)
        .not("ai_handoff_summary", "is", null)
        .is("ai_handoff_taken_at", null)
        .neq("status", "closed");
      if (!cancelled) setCount(n ?? 0);
    };
    load();
    const channel = supabase
      .channel("butuh-cs-count")
      .on("postgres_changes", { event: "*", schema: "public", table: "conversations" }, load)
      .subscribe();
    return () => { cancelled = true; supabase.removeChannel(channel); };
  }, []);
  return count;
}
