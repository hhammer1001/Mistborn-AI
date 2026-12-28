import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { TurnRecap as TurnRecapData } from "../hooks/useGame";
import { RecapBody } from "./RecapBody";

interface Props {
  recap: TurnRecapData | null;
  onDone: () => void;
}

/** How long the recap stays up; longer when there are cards to look at. */
const DURATION = 2000;
const DURATION_WITH_CARDS = 4500;
/** Once the pointer has been on it and left, it closes sooner. */
const DURATION_AFTER_LOOK = 1500;
const FADE_OUT = 220;

/** Recap of the opponent's turn. A click anywhere clears it; otherwise it
 *  closes by itself, but not while pointed at. */
export function TurnRecap({ recap, onDone }: Props) {
  const [held, setHeld] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const looked = useRef(false);
  // Touch has no hover, so a tap on a squeezed card opens it instead.
  const opensCard = useRef(false);
  const visible = !!recap;

  useEffect(() => {
    if (!visible || held) return;
    const stay = looked.current ? DURATION_AFTER_LOOK : recap.cards ? DURATION_WITH_CARDS : DURATION;
    const fade = window.setTimeout(() => setLeaving(true), stay - FADE_OUT);
    const done = window.setTimeout(onDone, stay);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(done);
      setLeaving(false);
    };
  }, [visible, recap, held, onDone]);

  // The panel can go away under the pointer, which then never "leaves" it.
  useEffect(() => {
    if (visible) return;
    setHeld(false);
    looked.current = false;
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onDone(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, onDone]);

  if (!visible) return null;

  return createPortal(
    <div className="turn-recap-overlay"
      onPointerOverCapture={(e) => {
        if (e.pointerType === "mouse") return;
        const card = (e.target as Element).closest(".card-accordion li, .recap-card-name");
        opensCard.current = !!card && !card.classList.contains("open");
      }}
      onClick={() => {
        if (!opensCard.current) onDone();
        opensCard.current = false;
      }}>
      <div className={`turn-recap-panel${leaving ? " leaving" : ""}`}
        onPointerEnter={() => setHeld(true)}
        onPointerLeave={(e) => { looked.current = e.pointerType === "mouse"; setHeld(false); }}>
        <div className="turn-recap-title">Opponent's turn</div>
        <RecapBody recap={recap} />
      </div>
    </div>,
    document.body,
  );
}
