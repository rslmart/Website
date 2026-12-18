import * as React from 'react';
import { useDialogFocus } from "./useDialogFocus";

/* Shared help-guide chrome: a floating "?" button that opens a scrollable
   dialog. Page-specific content is passed as children. Focus stays inside
   the dialog until it closes. */

export const helpSectionTitle = { margin: '16px 0 6px', fontSize: 15, color: 'var(--color-text)' };
export const helpList = { margin: '0 0 0 2px', paddingLeft: 18 };
export const helpListItem = { marginBottom: 4 };

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableIn(node) {
    if (!node) return [];
    return [...node.querySelectorAll(FOCUSABLE)].filter((el) => el.getAttribute('tabindex') !== '-1');
}

function HelpModal({
    open,
    onOpen,
    onClose,
    title,
    children,
    fabPosition = { top: 20, left: 20 },
    fabTitle = 'Help',
}) {
    const dialogRef = React.useRef(null);
    const fabRef = React.useRef(null);
    const titleId = React.useId();

    useDialogFocus(dialogRef, open, onClose, fabRef);

    if (!open) {
        return (
            <button
                ref={fabRef}
                onClick={() => {
                    onOpen();
                }}
                type="button"
                aria-label="Open help"
                title={fabTitle}
                className="fab help-fab"
                style={{ position: 'absolute', zIndex: 9999, ...fabPosition }}
            >
                ?
            </button>
        );
    }

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div
                ref={dialogRef}
                className="modal-card"
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                tabIndex={-1}
                onClick={(e) => e.stopPropagation()}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h2 id={titleId} style={{ margin: 0, fontSize: 20, color: 'var(--color-text)' }}>{title}</h2>
                    <button type="button" onClick={onClose} aria-label="Close help" className="modal-close">
                        &times;
                    </button>
                </div>
                {children}
                <div style={{ textAlign: 'right', marginTop: 20 }}>
                    <button type="button" onClick={onClose} className="btn-primary">Got it</button>
                </div>
            </div>
        </div>
    );
}

export default HelpModal;
