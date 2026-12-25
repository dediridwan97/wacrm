'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import {
  BookOpenCheck, CheckCircle2, ClipboardList, Loader2, MessageSquare, RefreshCw,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
} from '@/components/ui/card';

interface Report {
  id: string;
  conversation_id: string | null;
  question: string;
  reason: string;
  status: 'baru' | 'ditangani';
  answer: string | null;
  knowledge_document_id: string | null;
  created_at: string;
  contact: { name: string | null; phone: string } | null;
}

interface Summary {
  baru: number; ditangani: number; tujuhHari: number;
  perAlasan: Record<string, number>;
}

const REASON_LABEL: Record<string, string> = {
  tidak_paham: 'Tidak dipahami AI',
  tanpa_pengetahuan: 'Tidak ada di pengetahuan',
  tanpa_jawaban: 'AI tidak menjawab',
};

function when(iso: string): string {
  return new Date(iso).toLocaleString('id-ID', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
}

export default function LaporanAiPage() {
  const [reports, setReports] = useState<Report[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [filter, setFilter] = useState<'baru' | 'semua'>('baru');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    const res = await fetch(`/api/ai/reports${filter === 'baru' ? '?status=baru' : ''}`);
    if (res.ok) {
      const d = await res.json();
      setReports(d.reports ?? []);
      setSummary(d.summary ?? null);
    }
    setLoading(false);
  }, [filter]);

  useEffect(() => { load(); }, [load]);

  const act = async (report: Report, action: 'handled' | 'learn') => {
    setBusy(report.id);
    try {
      const r = await fetch(`/api/ai/reports/${report.id}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, answer: answers[report.id] ?? '' }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Gagal');
      toast.success(
        action === 'learn'
          ? 'Jawaban tersimpan sebagai pengetahuan, AI akan memakainya berikutnya'
          : 'Laporan ditandai ditangani',
      );
      if (d.warning) toast.warning(d.warning);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <ClipboardList className="h-6 w-6" /> Laporan AI
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Pertanyaan jamaah yang tidak dipahami AI dan dialihkan ke manusia.
            Isi jawabannya agar AI belajar dan bisa menjawab sendiri berikutnya.
          </p>
        </div>
        <Button variant="outline" onClick={load}>
          <RefreshCw className="mr-2 h-4 w-4" /> Muat ulang
        </Button>
      </div>

      {summary && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['Baru', summary.baru],
            ['Ditangani', summary.ditangani],
            ['7 hari terakhir', summary.tujuhHari],
            ['Tidak dipahami', summary.perAlasan.tidak_paham ?? 0],
          ].map(([label, value]) => (
            <Card key={label as string}>
              <CardContent className="pt-4">
                <div className="text-2xl font-semibold">{value}</div>
                <div className="text-sm text-muted-foreground">{label}</div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <div className="flex gap-2">
        <Button variant={filter === 'baru' ? 'default' : 'outline'} onClick={() => setFilter('baru')}>
          Baru{summary ? ` (${summary.baru})` : ''}
        </Button>
        <Button variant={filter === 'semua' ? 'default' : 'outline'} onClick={() => setFilter('semua')}>
          Semua
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Memuat laporan…
        </div>
      ) : reports.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-10 text-center">
            <CheckCircle2 className="h-8 w-8 text-emerald-500" />
            <p className="font-medium">Tidak ada laporan baru</p>
            <p className="text-sm text-muted-foreground">
              Semua pertanyaan yang tidak dipahami AI sudah ditangani.
            </p>
          </CardContent>
        </Card>
      ) : (
        reports.map((report) => (
          <Card key={report.id}>
            <CardHeader className="pb-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={report.status === 'baru' ? 'destructive' : 'secondary'}>
                  {report.status === 'baru' ? 'Baru' : 'Ditangani'}
                </Badge>
                <Badge variant="outline">{REASON_LABEL[report.reason] ?? report.reason}</Badge>
                <span className="text-sm text-muted-foreground">{when(report.created_at)}</span>
                {report.contact && (
                  <span className="text-sm text-muted-foreground">
                    {report.contact.name || report.contact.phone}
                  </span>
                )}
              </div>
              <CardTitle className="text-base">{report.question}</CardTitle>
              {report.answer && (
                <CardDescription>Jawaban tersimpan: {report.answer}</CardDescription>
              )}
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {report.status === 'baru' && (
                <>
                  <Textarea
                    placeholder="Tulis jawaban yang benar, AI akan mempelajarinya…"
                    value={answers[report.id] ?? ''}
                    onChange={(e) =>
                      setAnswers((a) => ({ ...a, [report.id]: e.target.value }))}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      disabled={busy === report.id || !(answers[report.id] ?? '').trim()}
                      onClick={() => act(report, 'learn')}
                    >
                      <BookOpenCheck className="mr-2 h-4 w-4" />
                      Simpan jadi pengetahuan
                    </Button>
                    <Button
                      variant="outline" disabled={busy === report.id}
                      onClick={() => act(report, 'handled')}
                    >
                      Tandai ditangani
                    </Button>
                    {report.conversation_id && (
                      <Link
                        href={`/inbox?c=${report.conversation_id}`}
                        className="inline-flex h-10 items-center rounded-xl px-4 text-sm font-medium hover:bg-muted"
                      >
                        <MessageSquare className="mr-2 h-4 w-4" /> Buka chat
                      </Link>
                    )}
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        ))
      )}
    </div>
  );
}
