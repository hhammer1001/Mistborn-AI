import { useCallback, useRef, useState } from "react";
import { advantage } from "../engine/advantageModel";
import type { GameSession } from "../engine/session";

const KEY = "mistborn.showWinChance";

/** Whether the live win-chance bar is on (off until the player asks for it). */
export function useShowAdvantage(): [boolean, () => void] {
  const [show, setShow] = useState(() => localStorage.getItem(KEY) === "true");
  const toggle = useCallback(() => {
    setShow((s) => {
      localStorage.setItem(KEY, String(!s));
      return !s;
    });
  }, []);
  return [show, toggle];
}

/** Reads the seat's win chance during its own turn; between turns and while a
 *  prompt is open it repeats the last reading. */
export function useAdvantageReader(seat: 0 | 1): (session: GameSession | null) => number | null {
  const last = useRef<{ session: GameSession | null; value: number | null }>({ session: null, value: null });
  return useCallback((session) => {
    if (last.current.session !== session) last.current = { session, value: null };
    if (session && session.phase === "actions" && session.activePlayer === seat) {
      last.current.value = advantage(session.players[seat], session.game);
    }
    return last.current.value;
  }, [seat]);
}
