import React, { useState } from 'react';
import { markFoldersUnlocked, type Folder } from '../stores/libraryStore';

export default function LockScreen({ protectedFolder }: { protectedFolder: Folder | null }) {
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    const hint = protectedFolder?.passwordTips;

    const request = React.useRef<AbortController | null>(null);
    React.useLayoutEffect(() => () => {
        request.current?.abort();
        request.current = null;
    }, [protectedFolder?.id]);

    const submit = async () => {
        if (!protectedFolder || !password || busy) return;
        const controller = new AbortController();
        request.current = controller;
        const { signal } = controller;
        setBusy(true);
        setError('');
        try {
            const res = await fetch('/api/unlock', {
                method: 'POST',
                signal,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ folderId: protectedFolder.id, password })
            });
            if (signal.aborted) return;
            if (res.status === 401 || res.status === 403) {
                setError('Incorrect password. Try again.');
                setPassword('');
            } else if (res.status === 429) {
                setError('Too many attempts. Wait a moment and try again.');
            } else if (!res.ok) {
                setError('Unable to unlock this folder. Try again later.');
            } else {
                const data = await res.json();
                if (signal.aborted) return;
                if (data.success) markFoldersUnlocked(data.unlockedIds || [protectedFolder.id]);
                else setError('Unable to unlock this folder. Try again later.');
            }
        } catch {
            if (!signal.aborted) setError('Unable to unlock this folder. Check your connection and try again.');
        } finally {
            if (!signal.aborted) {
                request.current = null;
                setBusy(false);
            }
        }
    };

    return (
        <div className="w-full h-[70vh] flex flex-col items-center justify-center text-center px-4">
            <svg className="w-20 h-20 mb-6 text-zinc-300 dark:text-zinc-700" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M18,8A2,2 0 0,1 20,10V20A2,2 0 0,1 18,22H6A2,2 0 0,1 4,20V10C4,8.89 4.9,8 6,8H7V6A5,5 0 0,1 12,1A5,5 0 0,1 17,6V8H18M12,3A3,3 0 0,0 9,6V8H15V6A3,3 0 0,0 12,3M12,17A2,2 0 0,0 14,15A2,2 0 0,0 12,13A2,2 0 0,0 10,15A2,2 0 0,0 12,17Z" />
            </svg>
            <h3 className="text-xl font-bold text-zinc-800 dark:text-zinc-100 mb-2">Unlock to view Contents</h3>
            {hint && <p className="text-sm text-zinc-500 mb-5">Hint: {hint}</p>}
            <form className="w-full max-w-64 flex flex-col gap-3" onSubmit={event => {
                event.preventDefault();
                void submit();
            }}>
                <input
                    type="password"
                    placeholder="Enter Password"
                    aria-label="Folder password"
                    autoFocus
                    value={password}
                    disabled={busy}
                    onChange={(e) => { setPassword(e.target.value); setError(''); }}
                    className={`w-full px-4 py-2.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 text-zinc-800 dark:text-zinc-100 border focus:outline-none focus:ring-2 transition-colors ${error ? 'border-red-500 focus:ring-red-500' : 'border-zinc-300 dark:border-zinc-700 focus:ring-blue-500'}`}
                />
                <button type="submit" disabled={busy || !password || !protectedFolder}
                    className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium py-2.5 disabled:opacity-50">
                    {busy ? 'Unlocking…' : 'Unlock'}
                </button>
                {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
            </form>
        </div>
    );
}
