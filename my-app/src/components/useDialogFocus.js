import * as React from 'react';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusableIn(node) {
    if (!node) return [];
    return [...node.querySelectorAll(FOCUSABLE)].filter((el) => el.getAttribute('tabindex') !== '-1');
}

/* Shared focus management for modal/dialog components: focus enters on open,
   Tab/Shift+Tab stay inside, Escape closes, and focus returns to the opener. */
export function useDialogFocus(dialogRef, open, onClose, fallbackRef, explicitOpenerRef) {
    const openerRef = React.useRef(null);
    const wasOpen = React.useRef(false);

    React.useEffect(() => {
        if (!open) return undefined;
        // A caller that tracks its own opener (HelpModal) uses only that; when it
        // opened without one (auto-open on first visit) the fallback takes over.
        openerRef.current = explicitOpenerRef ? explicitOpenerRef.current : document.activeElement;
        wasOpen.current = true;
        dialogRef.current?.focus();
        return undefined;
    }, [open]);

    React.useEffect(() => {
        if (open) return undefined;
        if (!wasOpen.current) return undefined;
        wasOpen.current = false;
        const back = openerRef.current;
        openerRef.current = null;
        if (back && back.isConnected) back.focus();
        else fallbackRef?.current?.focus?.();
        return undefined;
    }, [open, fallbackRef]);

    React.useEffect(() => {
        if (!open) return undefined;
        const onKey = (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onClose();
                return;
            }
            if (event.key !== 'Tab') return;
            const node = dialogRef.current;
            if (!node) return;
            const active = document.activeElement;
            const activeDialog = active?.closest?.('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]');
            if (activeDialog && activeDialog !== node) return;
            const focusable = focusableIn(node);
            if (!focusable.length) {
                event.preventDefault();
                node.focus();
                return;
            }
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            const inside = node.contains(active);
            if (!inside) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus();
                return;
            }
            if (event.shiftKey && (active === first || active === node)) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && active === last) {
                event.preventDefault();
                first.focus();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, onClose]);
}