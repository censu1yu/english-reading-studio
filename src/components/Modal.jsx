import React, { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const openDialogs = [];

export default function Modal({ title, subtitle, children, onClose, wide = false, footer }) {
  const titleId = useId();
  const subtitleId = useId();
  const dialogRef = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const previousFocus = document.activeElement;
    const dialog = dialogRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    openDialogs.push(dialog);
    const getFocusable = () => [...dialog.querySelectorAll(FOCUSABLE)].filter(
      (node) => !node.closest('[hidden], [inert], [aria-hidden="true"]') && node.getClientRects().length > 0,
    );
    const initial = dialog.querySelector('[autofocus], [data-autofocus]')
      || getFocusable().find((node) => node.matches('input, textarea, select'))
      || getFocusable()[0] || dialog;
    initial.focus({ preventScroll: true });

    const onKeyDown = (event) => {
      if (openDialogs.at(-1) !== dialog) return;
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current?.();
      }
      if (event.key !== 'Tab') return;
      const items = getFocusable();
      const first = items[0];
      const last = items.at(-1);
      if (!first) {
        event.preventDefault();
        dialog.focus();
      } else if (event.shiftKey && (document.activeElement === first || !items.includes(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !items.includes(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    const onFocusIn = (event) => {
      if (openDialogs.at(-1) === dialog && !dialog.contains(event.target)) {
        (getFocusable()[0] || dialog).focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn);
      const index = openDialogs.indexOf(dialog);
      if (index !== -1) openDialogs.splice(index, 1);
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected && typeof previousFocus.focus === 'function') previousFocus.focus({ preventScroll: true });
    };
  }, []);

  // If a conditional child removes the focused element, keep keyboard focus inside.
  useEffect(() => {
    if (openDialogs.at(-1) === dialogRef.current && !dialogRef.current.contains(document.activeElement)) {
      dialogRef.current.focus();
    }
  });

  return createPortal(
    <div className="modal-backdrop" onClick={(event) => {
      if (event.target === event.currentTarget && openDialogs.at(-1) === dialogRef.current) onClose?.();
    }}>
      <section
        ref={dialogRef}
        className={`modal${wide ? ' modal-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitle ? subtitleId : undefined}
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <h2 id={titleId}>{title}</h2>
            {subtitle && <p id={subtitleId} className="muted">{subtitle}</p>}
          </div>
          <button type="button" className="icon-btn" aria-label="关闭弹窗" onClick={() => onClose?.()}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer != null && <footer className="modal-footer">{footer}</footer>}
      </section>
    </div>,
    document.body,
  );
}
