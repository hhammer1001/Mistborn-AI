import { useEffect, useRef, type ReactNode } from "react";

/** A native modal dialog. It draws above the whole page whatever layer its
 *  parent sits in, and closes with Esc, the back gesture or a click outside.
 *  `className` styles the full-screen backdrop; the children are the panel. */
export function Modal({ className, labelledBy, onClose, children }: {
  className: string;
  labelledBy: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} className={`modal-page ${className}`} aria-labelledby={labelledBy} onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {children}
    </dialog>
  );
}
