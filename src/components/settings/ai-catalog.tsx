'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Plus, Trash2, Pencil, FileText, Package } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { CatalogItem } from '@/lib/ai/catalog';

type EditTarget = 'new' | string | null;

/** Katalog Paket: flyer + itinerary per paket, dikirim AI via [[KIRIM:code]]. */
export function AiCatalogSection({
  accountId,
  canEdit,
}: {
  accountId: string | null;
  canEdit: boolean;
}) {
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<EditTarget>(null);
  const [form, setForm] = useState({ code: '', title: '', flyer_url: '', itinerary_url: '' });
  const [saving, setSaving] = useState(false);
  const loadedRef = useRef<string | null>(null);

  const fetchItems = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ai/catalog');
      const data = await res.json();
      if (res.ok) setItems(data.items ?? []);
      else toast.error(data.error ?? 'Gagal memuat katalog.');
    } catch {
      toast.error('Gagal memuat katalog.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!accountId || loadedRef.current === accountId) return;
    loadedRef.current = accountId;
    void fetchItems();
  }, [accountId, fetchItems]);

  const openNew = () => {
    setEditing('new');
    setForm({ code: '', title: '', flyer_url: '', itinerary_url: '' });
  };
  const openEdit = (item: CatalogItem) => {
    setEditing(item.id);
    setForm({
      code: item.code,
      title: item.title,
      flyer_url: item.flyer_url ?? '',
      itinerary_url: item.itinerary_url ?? '',
    });
  };

  const save = async () => {
    if (!form.code.trim() || !form.title.trim()) {
      toast.error('Kode dan judul wajib diisi.');
      return;
    }
    setSaving(true);
    try {
      const isNew = editing === 'new';
      const res = await fetch(isNew ? '/api/ai/catalog' : `/api/ai/catalog/${editing}`, {
        method: isNew ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: form.code.trim().toLowerCase(),
          title: form.title.trim(),
          flyer_url: form.flyer_url.trim() || null,
          itinerary_url: form.itinerary_url.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? 'Gagal menyimpan katalog.');
        return;
      }
      toast.success(isNew ? 'Paket ditambahkan ke katalog.' : 'Katalog diperbarui.');
      setEditing(null);
      await fetchItems();
    } catch {
      toast.error('Gagal menyimpan katalog.');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (item: CatalogItem, active: boolean) => {
    setItems((xs) => xs.map((x) => (x.id === item.id ? { ...x, is_active: active } : x)));
    try {
      const res = await fetch(`/api/ai/catalog/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: active }),
      });
      if (!res.ok) throw new Error();
    } catch {
      toast.error('Gagal mengubah status katalog.');
      void fetchItems();
    }
  };

  const remove = async (item: CatalogItem) => {
    if (!window.confirm(`Hapus "${item.title}" dari katalog?`)) return;
    try {
      const res = await fetch(`/api/ai/catalog/${item.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error();
      toast.success('Paket dihapus dari katalog.');
      setItems((xs) => xs.filter((x) => x.id !== item.id));
    } catch {
      toast.error('Gagal menghapus katalog.');
    }
  };

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-medium">
            <Package className="h-4 w-4 text-primary" /> Katalog Paket
          </h3>
          <p className="text-xs text-muted-foreground">
            Flyer dan itinerary PDF yang dikirim AI saat jamaah meminta paket tertentu.
          </p>
        </div>
        {canEdit && editing === null && (
          <Button variant="outline" size="sm" onClick={openNew}>
            <Plus className="mr-2 h-4 w-4" /> Tambah Paket
          </Button>
        )}
      </div>

      {loading ? (
        <div className="flex items-center py-4 text-sm text-muted-foreground">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Memuat katalog…
        </div>
      ) : (
        <>
          {items.length === 0 && editing === null && (
            <p className="text-sm text-muted-foreground">Belum ada paket di katalog.</p>
          )}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((item) => (
              <div
                key={item.id}
                className={`overflow-hidden rounded-md border border-border ${item.is_active ? '' : 'opacity-60'}`}
              >
                {item.flyer_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={item.flyer_url}
                    alt={`Flyer ${item.title}`}
                    className="aspect-[4/3] w-full object-cover object-top"
                    loading="lazy"
                  />
                ) : (
                  <div className="flex aspect-[4/3] w-full items-center justify-center bg-muted text-xs text-muted-foreground">
                    Belum ada flyer
                  </div>
                )}
                <div className="space-y-1 p-3">
                  <p className="text-sm font-medium leading-snug">{item.title}</p>
                  <p className="text-xs text-muted-foreground">Kode: {item.code}</p>
                  {item.itinerary_url ? (
                    <a
                      href={item.itinerary_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                    >
                      <FileText className="h-3.5 w-3.5" /> Itinerary PDF
                    </a>
                  ) : (
                    <p className="text-xs text-muted-foreground">Tanpa itinerary PDF</p>
                  )}
                  {canEdit && (
                    <div className="flex items-center justify-between pt-1">
                      <label className="flex items-center gap-2 text-xs">
                        <Switch
                          checked={item.is_active}
                          onCheckedChange={(v) => void toggleActive(item, v)}
                        />
                        Aktif
                      </label>
                      <span className="flex gap-1">
                        <Button variant="ghost" size="sm" className="h-8 w-8 p-0" title="Ubah" onClick={() => openEdit(item)}>
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" size="sm" className="h-8 w-8 p-0 text-destructive hover:text-destructive" title="Hapus" onClick={() => void remove(item)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </span>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>

          {editing !== null && (
            <div className="space-y-3 rounded-md border border-border p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="catalog-code">Kode</Label>
                  <Input id="catalog-code" value={form.code} disabled={saving}
                    onChange={(e) => setForm({ ...form, code: e.target.value })}
                    placeholder="mis. apr05" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="catalog-title">Judul paket</Label>
                  <Input id="catalog-title" value={form.title} disabled={saving}
                    onChange={(e) => setForm({ ...form, title: e.target.value })}
                    placeholder="mis. 5 April 2027 Super Hemat" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="catalog-flyer">URL foto flyer</Label>
                  <Input id="catalog-flyer" value={form.flyer_url} disabled={saving}
                    onChange={(e) => setForm({ ...form, flyer_url: e.target.value })}
                    placeholder="/paket/apr05.jpg atau https://…" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="catalog-itinerary">URL itinerary PDF</Label>
                  <Input id="catalog-itinerary" value={form.itinerary_url} disabled={saving}
                    onChange={(e) => setForm({ ...form, itinerary_url: e.target.value })}
                    placeholder="/paket/apr05.pdf atau https://…" />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setEditing(null)} disabled={saving}>
                  Batal
                </Button>
                <Button onClick={() => void save()} disabled={saving}>
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Simpan
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
