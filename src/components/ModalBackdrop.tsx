import type { MouseEventHandler, ReactNode } from 'react';

export type ModalLayer = 'modal' | 'confirm' | 'checkpoints' | 'palette';

const LAYER_CLASS: Record<ModalLayer, string> = {
  modal: 'z-[var(--z-modal)]',
  confirm: 'z-[var(--z-confirm)]',
  checkpoints: 'z-[var(--z-checkpoints)]',
  palette: 'z-[var(--z-palette)]',
};

interface ModalBackdropProps {
  id?: string;
  layer?: ModalLayer;
  align?: 'center' | 'start';
  className?: string;
  onClick?: MouseEventHandler<HTMLDivElement>;
  onMouseDown?: MouseEventHandler<HTMLDivElement>;
  children: ReactNode;
}

/**
 * Shared overlay for every dialog: one z-scale, one backdrop treatment.
 * The dialog itself owns role="dialog"/focus handling.
 */
export function ModalBackdrop({
  id,
  layer = 'modal',
  align = 'center',
  className = '',
  onClick,
  onMouseDown,
  children,
}: ModalBackdropProps) {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape handling lives in the dialog; this only closes on backdrop click
    <div
      id={id}
      role="presentation"
      className={`fixed inset-0 flex justify-center ${LAYER_CLASS[layer]} ${
        align === 'start' ? 'items-start px-4 pt-[10vh]' : 'items-center p-4'
      } bg-black/60 backdrop-blur-[2px] ${className}`}
      onClick={onClick}
      onMouseDown={onMouseDown}
    >
      {children}
    </div>
  );
}
