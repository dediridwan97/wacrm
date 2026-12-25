'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Plus, QrCode, RefreshCw, Smartphone, Trash2, LogOut, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface Device { id: string; name: string; status: string; phone: string | null; active?: boolean }
const connected = (s: string) => ['ready','connected','authenticated','open'].includes(s);
const label = (s: string) => connected(s) ? 'Terhubung' : s === 'qr_ready' ? 'Menunggu scan QR' : s === 'initializing' || s === 'created' ? 'Menyiapkan…' : s === 'disconnected' ? 'Terputus' : s;

export default function DevicesPage() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState('');
  const [qrFor, setQrFor] = useState<Device | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/whatsapp/devices'); const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Gagal memuat perangkat');
      setDevices(d.devices); setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Gagal memuat perangkat'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const stopPoll = () => { if (poll.current) clearInterval(poll.current); poll.current = null; };
  const openQr = (dev: Device) => {
    setQrFor(dev); setQr(null); stopPoll();
    const tick = async () => {
      const r = await fetch(`/api/whatsapp/devices/${dev.id}`); const d = await r.json().catch(() => ({}));
      if (!r.ok) return;
      setQr(d.qr); setQrFor(d.device);
      if (connected(d.device.status)) { stopPoll(); toast.success('Perangkat terhubung'); load(); }
    };
    tick(); poll.current = setInterval(tick, 3000);
  };
  useEffect(() => stopPoll, []);

  const add = async () => {
    setBusy('add');
    try {
      const r = await fetch('/api/whatsapp/devices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Gagal membuat perangkat');
      setName(''); await load(); openQr(d.device);
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Gagal'); } finally { setBusy(''); }
  };
  const act = async (dev: Device, action: string) => {
    if (action === 'logout' && !confirm(`Logout perangkat "${dev.name}"? Nomor harus scan QR lagi untuk terhubung.`)) return;
    setBusy(dev.id + action);
    try {
      const r = await fetch(`/api/whatsapp/devices/${dev.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Gagal');
      toast.success(action === 'activate' ? 'Perangkat aktif, webhook terdaftar' : action === 'deactivate' ? 'Perangkat dimatikan' : 'Berhasil'); await load();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Gagal'); } finally { setBusy(''); }
  };
  const remove = async (dev: Device) => {
    if (!confirm(`Hapus perangkat "${dev.name}" dari gateway? Sesi WhatsApp-nya akan dihapus.`)) return;
    setBusy(dev.id + 'del');
    try {
      const r = await fetch(`/api/whatsapp/devices/${dev.id}`, { method: 'DELETE' });
      const d = await r.json(); if (!r.ok) throw new Error(d.error || 'Gagal menghapus');
      toast.success('Perangkat dihapus'); await load();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Gagal'); } finally { setBusy(''); }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-semibold"><Smartphone className="h-6 w-6" /> Perangkat WA</h1>
        <p className="text-sm text-muted-foreground">Tambah nomor WhatsApp lewat gateway OpenWA dan scan QR langsung di sini. Semua perangkat yang aktif menerima dan membalas bersamaan; balasan keluar dari nomor yang dihubungi jamaah. Gunakan nomor khusus yang siap hilang, bukan nomor CS utama.</p>
      </div>
      <Card>
        <CardHeader><CardTitle>Tambah perangkat</CardTitle><CardDescription>Beri nama, lalu scan QR dengan WhatsApp di HP (Perangkat tertaut &gt; Tautkan perangkat).</CardDescription></CardHeader>
        <CardContent className="flex gap-2">
          <Input placeholder="Nama perangkat, mis. CS Almaz 2" value={name} onChange={(e) => setName(e.target.value)} />
          <Button onClick={add} disabled={busy === 'add'}>{busy === 'add' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Tambah Perangkat</Button>
          <Button variant="outline" onClick={load}><RefreshCw className="h-4 w-4" /></Button>
        </CardContent>
      </Card>
      {error && <p className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      {loading ? <Loader2 className="h-6 w-6 animate-spin" /> : devices.length === 0 && !error ? (
        <p className="text-sm text-muted-foreground">Belum ada perangkat di gateway.</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {devices.map((dev) => (
            <Card key={dev.id}>
              <CardHeader>
                <CardTitle className="flex items-center justify-between text-base">{dev.name}
                  {dev.active && <Badge>Aktif</Badge>}</CardTitle>
                <CardDescription>{dev.phone ? `+${dev.phone}` : 'Nomor belum terhubung'} · {label(dev.status)}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                {!connected(dev.status) && <Button size="sm" onClick={() => openQr(dev)}><QrCode className="h-4 w-4" /> Scan QR</Button>}
                {connected(dev.status) && (
                  <label className="flex items-center gap-2 text-sm">
                    <Switch checked={!!dev.active} disabled={busy.startsWith(dev.id)}
                      onCheckedChange={(on) => act(dev, on ? 'activate' : 'deactivate')} />
                    {dev.active ? 'Aktif menerima & membalas' : 'Nonaktif'}
                  </label>)}
                {connected(dev.status) && <Button size="sm" variant="outline" onClick={() => act(dev, 'logout')}><LogOut className="h-4 w-4" /> Logout</Button>}
                <Button size="sm" variant="destructive" onClick={() => remove(dev)} disabled={!!dev.active}><Trash2 className="h-4 w-4" /> Hapus</Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      <Dialog open={!!qrFor} onOpenChange={(o) => { if (!o) { stopPoll(); setQrFor(null); load(); } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Scan QR — {qrFor?.name}</DialogTitle>
            <DialogDescription>Buka WhatsApp di HP &gt; Perangkat tertaut &gt; Tautkan perangkat, lalu arahkan kamera ke QR ini. Status: {qrFor ? label(qrFor.status) : ''}</DialogDescription></DialogHeader>
          <div className="flex min-h-64 items-center justify-center">
            {qrFor && connected(qrFor.status) ? <p className="flex items-center gap-2 text-green-600"><CheckCircle2 /> Terhubung{qrFor.phone ? ` +${qrFor.phone}` : ''}</p>
              : qr ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={qr} alt="QR WhatsApp" className="h-64 w-64" />
              : <Loader2 className="h-8 w-8 animate-spin" />}
          </div>
          <DialogFooter>
            {qrFor && connected(qrFor.status) && !devices.find(d=>d.id===qrFor.id)?.active &&
              <Button onClick={() => act(qrFor, 'activate')}>Aktifkan perangkat ini</Button>}
            <Button variant="outline" onClick={() => { stopPoll(); setQrFor(null); load(); }}>Tutup</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
