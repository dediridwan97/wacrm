'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  CheckCircle2, HandHelping, Loader2, MessageSquare, RefreshCw, Save,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
} from '@/components/ui/card';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';

interface QueueItem {
  id: string;
  last_message_text: string | null;
  last_message_at: string | null;
  unread_count: number;
  ai_handoff_summary: string | null;
  ai_handoff_at: string | null;
  ai_paused_until: string | null;
  assigned_agent_id: string | null;
  contact: { name: string | null; phone: string } | null;
}

interface Settings {
  keywords: string;
  answer_first: boolean;
  message: string;
  pause_mode: string;
  notify_enabled: boolean;
  notify_number: string;
  dashboard_url: string;
}

const EMPTY: Settings = {
  keywords: '', answer_first: false, message: '', pause_mode: 'manual',
  notify_enabled: false, notify_number: '', dashboard_url: '',
};

function when(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('id-ID', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
}

export default function ButuhCsPage() {
  const router = useRouter();
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [settings, setSettings] = useState<Settings>(EMPTY);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    const supabase = createClient();
    const [{ data }, res] = await Promise.all([
      supabase
        .from('conversations')
        .select(
          'id, last_message_text, last_message_at, unread_count, ai_handoff_summary, ai_handoff_at, ai_paused_until, assigned_agent_id, contact:contacts(name, phone)',
        )
        .eq('ai_autoreply_disabled', true)
        .not('ai_handoff_summary', 'is', null)
        .is('ai_handoff_taken_at', null)
        .neq('status', 'closed')
        .order('ai_handoff_at', { ascending: true, nullsFirst: false }),
      fetch('/api/ai/handoff-settings'),
    ]);
    setQueue((data ?? []) as unknown as QueueItem[]);
    if (res.ok) {
      const d = await res.json();
      setSettings({
        keywords: d.keywords ?? '', answer_first: !!d.answer_first,
        message: d.message ?? '', pause_mode: d.pause_mode ?? 'manual',
        notify_enabled: !!d.notify_enabled, notify_number: d.notify_number ?? '',
        dashboard_url: d.dashboard_url ?? '',
      });
    }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const takeOver = async (item: QueueItem) => {
    setBusy(item.id);
    try {
      const r = await fetch(`/api/ai/autoreply/${item.id}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused: true, assign_to_me: true }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Gagal mengambil alih');
      toast.success('Percakapan diambil alih, AI tetap diam');
      router.push(`/inbox?c=${item.id}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal');
      setBusy('');
    }
  };

  const save = async () => {
    setBusy('save');
    try {
      const r = await fetch('/api/ai/handoff-settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Gagal menyimpan');
      toast.success('Pengaturan pengalihan tersimpan');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal');
    } finally { setBusy(''); }
  };

  const set = (patch: Partial<Settings>) => setSettings((s) => ({ ...s, ...patch }));

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <HandHelping className="h-6 w-6" /> Butuh CS ({queue.length})
          </h1>
          <p className="text-sm text-muted-foreground">
            Percakapan yang menunggu bantuan manusia. Pelanggan sudah diberi tahu
            bahwa chatnya diteruskan, dan AI berhenti membalas di percakapan itu.
          </p>
        </div>
        <Button variant="outline" onClick={load}><RefreshCw className="h-4 w-4" /></Button>
      </div>

      {loading ? (
        <Loader2 className="h-6 w-6 animate-spin" />
      ) : queue.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-12 text-center">
            <CheckCircle2 className="h-10 w-10 text-emerald-500" />
            <p className="font-medium">Semua percakapan sudah ditangani</p>
            <p className="text-sm text-muted-foreground">
              Percakapan yang membutuhkan bantuan CS akan muncul di sini.
            </p>
            <Button className="mt-2" onClick={() => router.push('/inbox')}>Buka Kotak Masuk</Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {queue.map((item) => (
            <Card key={item.id}>
              <CardContent className="flex flex-wrap items-center gap-3 py-4">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 font-medium">
                    {item.contact?.name || item.contact?.phone || 'Tanpa nama'}
                    {item.unread_count > 0 && <Badge>{item.unread_count} belum dibaca</Badge>}
                  </p>
                  <p className="truncate text-sm text-muted-foreground">
                    {item.last_message_text || item.ai_handoff_summary || ''}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Dialihkan {when(item.ai_handoff_at)}
                    {item.ai_paused_until
                      ? ` · AI jalan lagi ${when(item.ai_paused_until)} bila belum diambil`
                      : ' · AI diam sampai dikembalikan manual'}
                  </p>
                </div>
                <Button variant="outline" onClick={() => router.push(`/inbox?c=${item.id}`)}>
                  <MessageSquare className="h-4 w-4" /> Buka chat
                </Button>
                <Button onClick={() => takeOver(item)} disabled={busy === item.id}>
                  {busy === item.id
                    ? <Loader2 className="h-4 w-4 animate-spin" />
                    : <HandHelping className="h-4 w-4" />}
                  Ambil alih
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Pengalihan ke CS</CardTitle>
          <CardDescription>
            Atur kapan percakapan dialihkan, pesan yang diterima pelanggan, dan
            berapa lama AI berhenti. Kosongkan untuk memakai bawaan.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Textarea
              placeholder="Kata atau topik tambahan yang langsung dialihkan, satu per baris. Mis: minta refund"
              value={settings.keywords}
              onChange={(e) => set({ keywords: e.target.value })}
              rows={3}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Tulis frasa yang cukup khusus. Frasa terlalu umum seperti &quot;harga&quot;
              akan mengalihkan terlalu banyak percakapan.
            </p>
          </div>
          <label className="flex items-center gap-3 text-sm">
            <Switch
              checked={settings.answer_first}
              onCheckedChange={(v) => set({ answer_first: v })}
            />
            AI jawab dulu fakta yang bisa dipastikan, baru dialihkan
          </label>
          <div>
            <Textarea
              placeholder="Pesan ke pelanggan saat dialihkan"
              value={settings.message}
              onChange={(e) => set({ message: e.target.value })}
              rows={2}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Boleh pakai {'{nama}'} untuk nama pelanggan, {'{cs}'} untuk nama CS
              tujuan, dan {'{nomor}'} untuk nomor pelanggan. Kosongkan untuk pesan bawaan.
            </p>
          </div>
          <div>
            <p className="mb-1 text-sm font-medium">AI berhenti setelah dialihkan selama</p>
            <Select value={settings.pause_mode} onValueChange={(v) => v && set({ pause_mode: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="manual">Sampai CS mengembalikan manual</SelectItem>
                <SelectItem value="1h">1 jam</SelectItem>
                <SelectItem value="6h">6 jam</SelectItem>
                <SelectItem value="24h">24 jam</SelectItem>
              </SelectContent>
            </Select>
            <p className="mt-1 text-xs text-muted-foreground">
              Jeda berdurasi hanya berlaku untuk antrean yang belum diambil CS.
              Kalau CS sudah mengambil percakapan, AI tetap diam sampai CS
              mengembalikan kendali dari Kotak Masuk.
            </p>
          </div>
          <Button onClick={save} disabled={busy === 'save'}>
            {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Simpan pengaturan
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Notifikasi WhatsApp CS
            <Badge variant={settings.notify_enabled ? 'default' : 'secondary'}>
              {settings.notify_enabled ? 'Aktif' : 'Belum aktif'}
            </Badge>
          </CardTitle>
          <CardDescription>
            Beri tahu CS lewat WhatsApp meski dashboard sedang ditutup, dikirim
            dari nomor layanan yang aktif.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <label className="flex items-center gap-3 text-sm">
            <Switch
              checked={settings.notify_enabled}
              onCheckedChange={(v) => set({ notify_enabled: v })}
            />
            Kirim WhatsApp saat ada pengalihan baru ke CS
          </label>
          <div>
            <Input
              placeholder="Nomor WhatsApp khusus CS, mis. 6281234567890"
              value={settings.notify_number}
              onChange={(e) => set({ notify_number: e.target.value })}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Sertakan kode negara. Gunakan nomor pribadi tim CS, berbeda dari
              nomor layanan, agar AI tidak membalas otomatis ke nomor penerima.
            </p>
          </div>
          <div>
            <Input
              placeholder="Alamat dashboard untuk tautan percakapan (opsional)"
              value={settings.dashboard_url}
              onChange={(e) => set({ dashboard_url: e.target.value })}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Pakai alamat yang bisa dibuka dari HP CS. Kosongkan bila belum tersedia.
            </p>
          </div>
          <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">
            Yang diterima CS: nama dan nomor pelanggan, pesan terakhir, dan
            tautan percakapan. Satu notifikasi untuk setiap pengalihan baru.
          </p>
          <Button onClick={save} disabled={busy === 'save'}>
            {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Simpan notifikasi
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
