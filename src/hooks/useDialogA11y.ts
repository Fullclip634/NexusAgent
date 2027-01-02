import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Traps keyboard focus inside a modal dialog, focuses the preferred element
 * (`[data-autofocus]` or the first focusable control), closes on Escape, and
 * restores focus to the previously focused element on unmount.
 *
 * Escape is handled on the document as well as on the dialog: a dialog whose
 * own buttons are temporarily disabled (or whose initial focus has not landed
 * yet) must still be dismissible, otherwise a control labelled "Deny (Esc)"
 * silently ignores Escape.
 */
export function useDialogA11y(
  ref: RefObject<HTMLElement | null>,
  onClose: () => void,
  active = true,
) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const container = ref.current;
    if (!container) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const getFocusable = () =>
      Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      );
    const preferred =
      (container.matches('[data-autofocus]')
        ? container
        : container.querySelector<HTMLElement>('[data-autofocus]')) ??
      getFocusable()[0] ??
      container;

    // Focus can be refused on the first attempt (a dialog whose controls are
    // all disabled during a re-arm window, or layout not settled yet), so
    // re-assert it on the next frames instead of leaving focus on <body>.
    let raf1 = 0;
    let raf2 = 0;
    const focusPreferred = () => {
      if (container.contains(document.activeElement)) return;
      preferred.focus({ preventScroll: true });
    };
    focusPreferred();
    raf1 = requestAnimationFrame(() => {
      focusPreferred();
      raf2 = requestAnimationFrame(focusPreferred);
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusable = getFocusable();
      if (focusable.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const activeEl = document.activeElement;
      if (e.shiftKey) {
        if (activeEl === first || !container.contains(activeEl)) {
          e.preventDefault();
          last.focus();
        }
      } else if (activeEl === last || !container.contains(activeEl)) {
        e.preventDefault();
        first.focus();
      }
    };
    container.addEventListener('keydown', onKeyDown);

    // Escape while focus sits outside this dialog (for example on <body>
    // because the initial focus has not landed). A dialog that currently owns
    // focus handles its own Escape, so stacked modals do not close together.
    const onDocumentKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl && container.contains(activeEl)) return;
      if (activeEl && activeEl.closest('[role="dialog"]')) return;
      e.preventDefault();
      onCloseRef.current();
    };
    document.addEventListener('keydown', onDocumentKeyDown, true);

    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      container.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keydown', onDocumentKeyDown, true);
      previouslyFocused?.focus?.();
    };
  }, [ref, active]);
}
