import React, { useEffect, useState } from 'react';
import type { LibraryStats } from '../lib/statsHandler';
import { typeLabel } from '../lib/itemFacets';
import { LibraryDialog } from './ShortcutHelpModal';

function formatBytes(bytes: number) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let index = 0;
    while (bytes >= 1024 && index < units.length - 1) {
        bytes /= 1024;
        index++;
    }
    return `${bytes.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${units[index]}`;
}

function Breakdown({ title, rows }: { title: string; rows: [string, number][] }) {
    const max = Math.max(1, ...rows.map(([, count]) => count));
    return (
        <section className="mt-6">
            <h3 className="mb-2 text-sm font-semibold">{title}</h3>
            {!rows.length && <p className="text-sm text-zinc-500">No data yet</p>}
            <dl className="space-y-1">
                {rows.map(([label, count]) => (
                    <div key={label} className="relative flex items-center justify-between gap-3 rounded px-2 py-1 text-sm">
                        <div aria-hidden="true" className="absolute inset-y-0 left-0 rounded bg-blue-500/10" style={{ width: `${100 * count / max}%` }} />
                        <dt className="relative truncate" title={label}>{label}</dt>
                        <dd className="relative tabular-nums">{count.toLocaleString()}</dd>
                    </div>
                ))}
            </dl>
        </section>
    );
}

export default function StatsModal({ onClose }: { onClose: () => void }) {
    const [stats, setStats] = useState<LibraryStats | null>(null);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        async function load() {
            try {
                const response = await fetch('/api/stats', { signal, cache: 'no-store' });
                if (!response.ok) throw new Error();
                const data: LibraryStats = await response.json();
                if (!Number.isFinite(data.totalItems) || !Number.isFinite(data.totalBytes)
                    || !Array.isArray(data.topExtensions) || !Array.isArray(data.topTags)
                    || !data.topExtensions.every(row => typeof row?.ext === 'string' && Number.isFinite(row.count))
                    || !data.topTags.every(row => typeof row?.tag === 'string' && Number.isFinite(row.count))
                    || ![0, 1, 2, 3, 4, 5].every(n => Number.isFinite(data.ratedCounts?.[n]))) throw new Error();
                if (!signal.aborted) setStats(data);
            } catch {
                if (!signal.aborted) setFailed(true);
            }
        }
        void load();
        return () => controller.abort();
    }, [attempt]);

    return (
        <LibraryDialog title="Library Stats" onClose={onClose} drawer>
            {failed ? (
                <div role="alert" className="text-sm">
                    Couldn’t load library stats.
                    <button type="button" className="ml-2 text-blue-600 dark:text-blue-400 underline"
                        onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>Retry</button>
                </div>
            ) : !stats ? <p role="status">Loading library stats…</p> : (
                <>
                    <dl className="grid grid-cols-2 gap-3">
                        {['Total items', 'Total size'].map((label, i) => (
                            <div key={label} className="rounded-lg bg-zinc-100 dark:bg-zinc-800 p-3">
                                <dt className="text-xs text-zinc-600 dark:text-zinc-400">{label}</dt>
                                <dd className="mt-1 text-lg font-semibold tabular-nums">{i ? formatBytes(stats.totalBytes) : stats.totalItems.toLocaleString()}</dd>
                            </div>
                        ))}
                    </dl>
                    <Breakdown title="Ratings" rows={[5, 4, 3, 2, 1, 0].map(n => [n ? '★'.repeat(n) : 'Unrated', stats.ratedCounts[n]])} />
                    <Breakdown title="Top file types" rows={stats.topExtensions.map(({ ext, count }) => [typeLabel(ext), count])} />
                    <Breakdown title="Top tags" rows={stats.topTags.map(({ tag, count }) => [tag, count])} />
                </>
            )}
        </LibraryDialog>
    );
}
