"use client";
import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

/** Jumlah laporan AI baru untuk badge sidebar (realtime). */
export function useAiReportsCount(): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    const load = async () => {
      const { count: n } = await supabase
        .from("ai_unanswered_reports")
        .select("id", { count: "exact", head: true })
        .eq("status", "baru");
      if (!cancelled) setCount(n ?? 0);
    };
    load();
    const channel = supabase
      .channel("laporan-ai-count")
      .on("postgres_changes", { event: "*", schema: "public", table: "ai_unanswered_reports" }, load)
      .subscribe();
    return () => { cancelled = true; supabase.removeChannel(channel); };
  }, []);
  return count;
}
