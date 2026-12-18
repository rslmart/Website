import * as React from 'react';

/* Bottom-sheet drawer used on mobile to hold a page's control panels. Slides up
   from the bottom, backed by a dismissable scrim, with a drag handle, title, and
   an internally-scrollable body so it stays usable in landscape / short screens.
   All styling lives in global.css under mobile media queries. */

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableIn(node) {
    if (!node) return [];
    return [...node.querySelectorAll(FOCUSABLE)].filter((el) => el.getAttribute('tabindex') !== '-1');
}

function MobileDrawer({ open, onClose, title, children }) {
    const dialogRef = React.useRef(null);
    const openerRef = React.useRef(null);
    const wasOpen = React.useRef(false);

    React.useEffect(() => {
        if (!open) return undefined;
        dialogRef.current?.focus();
        return undefined;
    }, [open]);

    React.useEffect(() => {
        if (open) {
            wasOpen.current = true;
            openerRef.current = document.activeElement;
            return undefined;
        }
        if (!wasOpen.current) return undefined;
        wasOpen.current = false;
        const back = openerRef.current;
        openerRef.current = null;
        if (back && back.isConnected) back.focus();
        return undefined;
    }, [open]);

    React.useEffect(() => {
        if (!open) return undefined;
        const onKey = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                onClose();
                return;
            }
            if (e.key !== 'Tab') return;
            const node = dialogRef.current;
            if (!node) return;
            const focusable = focusableIn(node);
            if (!focusable.length) {
                e.preventDefault();
                node.focus();
                return;
            }
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            const active = document.activeElement;
            const inside = node.contains(active);
            if (!inside) {
                e.preventDefault();
                (e.shiftKey ? last : first).focus();
                return;
            }
            if (e.shiftKey && (active === first || active === node)) {
                e.preventDefault();
                last.focus();
            } else if (!e.shiftKey && active === last) {
                e.preventDefault();
                first.focus();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, onClose]);

    if (!open) return null;

    return (
        <div className="mobile-drawer-overlay" onClick={onClose}>
            <div
                ref={dialogRef}
                className="mobile-drawer"
                role="dialog"
                aria-modal="true"
                aria-label={title}
                tabIndex={-1}
                onClick={(e) => e.stopPropagation()}
            >
                <div className="mobile-drawer-header">
                    <span className="mobile-drawer-handle" aria-hidden="true" />
                    <div className="mobile-drawer-titlebar">
                        <h3 className="mobile-drawer-title">{title}</h3>
                        <button
                            type="button"
                            className="mobile-drawer-close"
                            onClick={onClose}
                            aria-label="Close"
                        >
                            &times;
                        </button>
                    </div>
                </div>
                <div className="mobile-drawer-body">{children}</div>
            </div>
        </div>
    );
}

export default MobileDrawer;