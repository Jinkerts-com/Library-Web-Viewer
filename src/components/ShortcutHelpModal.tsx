import React, { useEffect, useRef } from 'react';

interface Props { onClose: () => void }

export function LibraryDialog({ title, onClose, children, drawer = false }: Props & {
    title: string;
    children: React.ReactNode;
    drawer?: boolean;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);

    return (
        <dialog ref={ref} aria-label={title} onCancel={onClose}
            onKeyDown={event => event.stopPropagation()}
            onClick={event => { if (event.target === event.currentTarget) onClose(); }}
            className={`fixed w-full max-w-md bg-white text-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 shadow-2xl backdrop:bg-black/50 ${drawer
                ? 'my-0 ml-auto mr-0 h-dvh max-h-dvh' : 'm-auto max-w-[min(26rem,92vw)] rounded-xl'}`}>
            <div className="min-h-full p-5">
                <header className="mb-5 flex items-center justify-between">
                    <h2 className="text-lg font-semibold">{title}</h2>
                    <button type="button" aria-label="Close" onClick={onClose}
                        className="size-8 rounded-md text-xl hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
                </header>
                {children}
            </div>
        </dialog>
    );
}

const shortcuts = [
    ['/', 'Focus library search'], ['?', 'Show keyboard shortcuts'],
    ['← / →', 'Previous or next item'], ['Esc', 'Close viewer or dialog'],
    ['Ctrl+C', 'Copy image'], ['i', 'Toggle item information'], ['Space', 'Play or pause slideshow'],
];

export default function ShortcutHelpModal({ onClose }: Props) {
    return (
        <LibraryDialog title="Keyboard shortcuts" onClose={onClose}>
            <dl className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {shortcuts.map(([key, action]) => (
                    <div key={key} className="flex items-center justify-between py-2 text-sm">
                        <dt>{action}</dt>
                        <dd><kbd className="rounded border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800 px-2 py-1 text-xs">{key}</kbd></dd>
                    </div>
                ))}
            </dl>
        </LibraryDialog>
    );
}
