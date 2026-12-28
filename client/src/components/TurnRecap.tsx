import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { TurnRecap as TurnRecapData } from "../hooks/useGame";
import { RecapBody } from "./RecapBody";

interface Props {
  recap: TurnRecapData | null;
  onDone: () => void;
  /** When true, wait for flashes to finish first. */
  waiting: boolean;
}

/** How long the recap stays up; longer when there are cards to look at. */
const DURATION = 2000;
const DURATION_WITH_CARDS = 4500;
/** Once the pointer has been on it and left, it closes sooner. */
const DURATION_AFTER_LOOK = 1500;
const FADE_OUT = 220;

/** Recap of the opponent's turn. Closes by itself, but not while pointed at. */
export function TurnRecap({ recap, onDone, waiting }: Props) {
  const [held, setHeld] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const looked = useRef(false);
  const visible = !!recap && !waiting;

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

  if (!visible) return null;

  return createPortal(
    <div className="turn-recap-overlay">
      <div className={`turn-recap-panel${leaving ? " leaving" : ""}`}
        onPointerEnter={() => setHeld(true)}
        onPointerLeave={(e) => { looked.current = e.pointerType === "mouse"; setHeld(false); }}>
        <button type="button" className="turn-recap-close" aria-label="Close recap" onClick={onDone}>×</button>
        <div className="turn-recap-title">Opponent's turn</div>
        <RecapBody recap={recap} />
      </div>
    </div>,
    document.body,
  );
}
