import { useEffect, useMemo, useRef, useState } from "react";
import { useGameReview, type ReviewedTurn, type ReviewSource } from "../hooks/useGameReview";
import { compareMoves, type ComparedMove } from "../engine/gameReview";
import { LineChart, type ChartMarker } from "./LogCharts";

const pct = (p: number) => `${Math.round(p * 100)}%`;
const points = (gap: number) => `${gap > 0 ? "+" : "−"}${Math.abs(Math.round(gap * 100))}`;

/** Win-chance graph of a finished match, with the turns that decided it. */
export function GameReview({ source, onClose }: { source: ReviewSource; onClose: () => void }) {
  const { status, progress, turns } = useGameReview(source);
  const [picked, setPicked] = useState<number | null>(null);
  // A native modal draws above the whole page, whatever layer its parent is in.
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialogRef.current?.open) dialogRef.current?.showModal();
  }, []);
  const won = source.match.winnerIndex === source.seat;

  const { series, markers, turnAt } = useMemo(() => {
    const pts: { label: string; value: number }[] = [];
    const marks: ChartMarker[] = [];
    const at: number[] = [];
    turns.forEach((t, i) => {
      if (t.before === null || t.after === null) return;
      pts.push({ label: `Turn ${t.turn}, start`, value: t.before * 100 });
      pts.push({ label: `Turn ${t.turn}, end`, value: t.after * 100 });
      at.push(i, i);
      if (t.verdict) marks.push({ index: pts.length - 1, kind: t.verdict });
    });
    if (status === "done" && pts.length > 0) {
      pts.push({ label: won ? "You won" : "You lost", value: won ? 100 : 0 });
      at.push(turns.length - 1);
    }
    return { series: { points: pts, yMin: 0, yMax: 100, unit: "%", zeroLine: false }, markers: marks, turnAt: at };
  }, [turns, status, won]);

  const key = turns.filter((t) => t.verdict);
  const pickedTurn = picked ?? turns.findIndex((t) => t === [...key].sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap))[0]);

  return (
    <dialog ref={dialogRef} className="gr-overlay" aria-labelledby="gr-title" onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="gr-panel">
        <header className="gr-head">
          <h2 id="gr-title">Game review</h2>
          <button className="gg-btn gg-btn-ghost" onClick={onClose}>Close</button>
        </header>

        {status === "failed" ? (
          <p className="gr-note">
            This game can’t be rebuilt. It was saved by an older version of the game,
            before bot moves were recorded. Games you play from now on can be reviewed.
          </p>
        ) : (
          <>
            <p className="gr-note">
              Your win chance through the game, with Anvil playing out the rest many times
              from each point. Hidden cards are dealt at random every time.
            </p>
            {status === "working" && (
              <div className="gr-progress" role="progressbar" aria-label="Playing out the game"
                aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: pct(progress) }} />
              </div>
            )}
            <div className="gr-chart">
              {!turns.some((t) => t.before !== null) || turns.some((t) => t.before === null) ? (
                <p className="gr-note">Playing out each turn…</p>
              ) : (
                <LineChart series={series} refValue={50} markers={markers}
                  onSelect={(i) => setPicked(turnAt[i] ?? null)} />
              )}
            </div>
            {markers.length > 0 && (
              <div className="gr-legend">
                <span><i className="mark cost">▼</i> cost you</span>
                <span><i className="mark gain">▲</i> better than Anvil</span>
              </div>
            )}
            {status === "done" && key.length === 0 && (
              <p className="gr-note">No single turn clearly decided this game.</p>
            )}
            <TurnTable turns={turns} picked={pickedTurn} onPick={setPicked} />
          </>
        )}
      </div>
    </dialog>
  );
}

function TurnTable({ turns, picked, onPick }: { turns: ReviewedTurn[]; picked: number; onPick: (i: number) => void }) {
  return (
    <table className="gr-table">
      <thead>
        <tr><th>Turn</th><th>Start</th><th>End</th><th>You vs Anvil</th><th>Your moves</th></tr>
      </thead>
      <tbody>
        {turns.map((t, i) => (
          <TurnRow key={t.turn} t={t} open={i === picked} onPick={() => onPick(i === picked ? -1 : i)} />
        ))}
      </tbody>
    </table>
  );
}

function TurnRow({ t, open, onPick }: { t: ReviewedTurn; open: boolean; onPick: () => void }) {
  const yours = compareMoves(t.yours, t.anvil);
  const anvil = compareMoves(t.anvil, t.yours);
  return (
    <>
      <tr className={`gr-row${open ? " open" : ""}`} onClick={onPick}>
        <td><button type="button" aria-expanded={open}>{t.turn}</button></td>
        <td>{t.before === null ? "…" : pct(t.before)}</td>
        <td>{t.after === null ? "…" : pct(t.after)}</td>
        <td>
          {t.sameMoves ? "same moves"
            : t.verdict ? <><i className={`mark ${t.verdict}`}>{t.verdict === "cost" ? "▼" : "▲"}</i> {points(t.gap)} points</>
            : t.before === null ? "…" : "no clear difference"}
        </td>
        <td className="moves">{yours.filter((m) => /^(Buy|Advance)/.test(m.name)).map(moveText).join(", ") || "No buys or advances"}</td>
      </tr>
      {open && (
        <tr className="gr-detail">
          <td colSpan={5}>
            <div>
              <section><h4>You</h4><MoveList moves={yours} /></section>
              <section><h4>Anvil</h4>{t.sameMoves ? <p>The same moves</p> : <MoveList moves={anvil} />}</section>
            </div>
            {!t.sameMoves && <p className="gr-key"><mark>Highlighted</mark> moves are only in that list.</p>}
          </td>
        </tr>
      )}
    </>
  );
}

const moveText = (m: ComparedMove) => (m.count > 1 ? `${m.name} ×${m.count}` : m.name);

function MoveList({ moves }: { moves: ComparedMove[] }) {
  if (moves.length === 0) return <p>Nothing</p>;
  return (
    <ul className="gr-moves">
      {moves.map((m) => (
        <li key={m.name}>{m.unique ? <mark>{moveText(m)}</mark> : moveText(m)}</li>
      ))}
    </ul>
  );
}
