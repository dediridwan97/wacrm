'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { QrCode, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';

declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    FB?: any;
    fbAsyncInit?: () => void;
  }
}

const CONFIG_ID = process.env.NEXT_PUBLIC_META_EMBEDDED_SIGNUP_CONFIG_ID;
const APP_ID = process.env.NEXT_PUBLIC_META_APP_ID;

/**
 * Coexistence onboarding: nomor tetap hidup di aplikasi WhatsApp
 * Business di HP sekaligus terhubung ke Cloud API. Jalur ini hanya
 * tersedia lewat Embedded Signup milik Meta Tech Provider / Solution
 * Partner — bukan registrasi nomor biasa. Di flow Meta, pemilik nomor
 * memindai QR dari aplikasi WhatsApp Business-nya.
 */
export function CoexistenceCard() {
  const [launching, setLaunching] = useState(false);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!String(event.origin).endsWith('facebook.com')) return;
      try {
        const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
        if (data?.type === 'WA_EMBEDDED_SIGNUP') {
          if (data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
            toast.success(`Coexistence terhubung. WABA ID: ${data.data?.waba_id ?? '-'}. Sinkronisasi kontak & riwayat akan masuk lewat webhook.`);
          } else if (data.event === 'CANCEL') {
            toast.info('Onboarding coexistence dibatalkan.');
          }
        }
      } catch { /* bukan pesan Embedded Signup */ }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  function launch() {
    if (!CONFIG_ID) return;
    setLaunching(true);
    const start = () => {
      window.FB?.login(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (response: any) => {
          setLaunching(false);
          if (response?.authResponse?.code) {
            toast.success('Kode otorisasi Meta diterima. Selesaikan pertukaran token di server untuk mengaktifkan nomor.');
          }
        },
        {
          config_id: CONFIG_ID,
          response_type: 'code',
          override_default_response_type: true,
          extras: {
            setup: {},
            featureType: 'whatsapp_business_app_onboarding',
            sessionInfoVersion: '3',
          },
        },
      );
    };
    if (window.FB) { start(); return; }
    window.fbAsyncInit = () => {
      window.FB?.init({ appId: APP_ID, autoLogAppEvents: true, xfbml: true, version: 'v23.0' });
      start();
    };
    const script = document.createElement('script');
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.defer = true;
    script.onerror = () => { setLaunching(false); toast.error('Gagal memuat Facebook SDK.'); };
    document.body.appendChild(script);
  }

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle className="text-foreground text-base flex items-center gap-2">
          <QrCode className="size-4" /> Coexistence WhatsApp Business
        </CardTitle>
        <CardDescription className="text-muted-foreground">
          Nomor tetap bisa dipakai di aplikasi WhatsApp Business di HP, sekaligus
          masuk ke LabbaikWA. Pendaftaran lewat QR hanya tersedia melalui
          Embedded Signup Meta untuk Tech Provider / Solution Partner, dan nomor
          harus masih aktif di aplikasi WhatsApp Business saat onboarding.
          Nomor yang sudah pindah total ke Cloud API tidak bisa coexistence.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="list-disc list-inside text-sm text-muted-foreground space-y-1">
          <li>Balasan dari aplikasi HP otomatis tampil di Kotak Masuk dan AI dijeda.</li>
          <li>Kontak dan riwayat chat lama tersinkron lewat webhook Meta.</li>
          <li>Aplikasi di HP perlu dibuka berkala agar coexistence tetap aktif.</li>
        </ul>
        <Button onClick={launch} disabled={!CONFIG_ID || launching} className="w-full">
          {launching ? <Loader2 className="size-4 animate-spin" /> : <QrCode className="size-4" />}
          Hubungkan nomor via QR
        </Button>
        {!CONFIG_ID && (
          <p className="text-xs text-muted-foreground">
            Belum aktif: atur <code>NEXT_PUBLIC_META_EMBEDDED_SIGNUP_CONFIG_ID</code> dari
            konfigurasi Embedded Signup Meta Tech Provider untuk mengaktifkan tombol ini.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
