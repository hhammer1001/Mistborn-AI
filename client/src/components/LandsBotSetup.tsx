import { useState } from "react";
import type { FirstPlayerChoice } from "../hooks/useMinistryPrefs";
import type { LandsBotKind } from "../lands/hooks/useLandsGame";

const LANDS_BOT_OPTIONS: { value: LandsBotKind; label: string; blurb: string }[] = [
  { value: "random", label: "The Box", blurb: "A box that makes a legal decision at random." },
  { value: "flowchart", label: "The Cartographer", blurb: "Follows a fixed flowchart: early Plains/Swamp, then fills the rainbow." },
  { value: "planner", label: "The Strategist", blurb: "Looks two plies ahead and weighs every option against the leaf eval." },
];

const FIRST_PLAYER_OPTIONS: { value: FirstPlayerChoice; label: string }[] = [
  { value: "you", label: "You" },
  { value: "bot", label: "Bot" },
  { value: "random", label: "Random" },
];

// Lands setup (easter egg): stands in for the Play screen while BLG is on.

interface LandsBotSetupProps {
  defaultFirstPlayer: FirstPlayerChoice;
  onStart: (firstPlayer: FirstPlayerChoice, botKind: LandsBotKind) => void;
  onOnline?: () => void;
  onLands?: () => void;
}

export function LandsBotSetupView({ defaultFirstPlayer, onStart, onOnline, onLands }: LandsBotSetupProps) {
  const [firstPlayer, setFirstPlayer] = useState<FirstPlayerChoice>(defaultFirstPlayer);
  const [botKind, setBotKind] = useState<LandsBotKind>("flowchart");
  const selected = LANDS_BOT_OPTIONS.find((b) => b.value === botKind) ?? LANDS_BOT_OPTIONS[0];
  return (
    <div className="ms-stage-view">
      <div className="ms-setup-card">
        <div className="ms-setup-header">
          <div className="ms-setup-title">Play vs {selected.label}</div>
        </div>

        <div className="ms-qp-preview">{selected.blurb}</div>

        <div className="ms-or-row"><span>setup</span></div>

        <div className="ms-setup-form">
          <label>Opponent
            <select
              value={botKind}
              onChange={(e) => setBotKind(e.target.value as LandsBotKind)}
            >
              {LANDS_BOT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
          <label>Who goes first
            <select
              value={firstPlayer}
              onChange={(e) => setFirstPlayer(e.target.value as FirstPlayerChoice)}
            >
              {FIRST_PLAYER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
          <button className="start-btn" onClick={() => onStart(firstPlayer, botKind)}>Start Match</button>
          {onOnline && <button className="start-btn" onClick={onOnline}>Play Online</button>}
          {onLands && <button className="start-btn" onClick={onLands}>Lands</button>}
        </div>
      </div>
    </div>
  );
}
