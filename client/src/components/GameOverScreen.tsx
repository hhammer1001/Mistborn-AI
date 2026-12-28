import { useState, type ReactNode } from "react";
import type { GameState, PlayerData } from "../types/game";
import type { LogEntry } from "../hooks/useGame";
import { ActivityLog } from "./ActivityLog";
import { PostgameDetailPopup } from "./PostgameDetailPopup";
import { GameReview } from "./GameReview";
import { heroArt } from "../data/characterCards";
import type { ReviewSource } from "../hooks/useGameReview";

interface Props {
  gameState: GameState;
  you: PlayerData;
  opp: PlayerData;
  log: LogEntry[];
  youWon: boolean;
  backLabel: string;
  onBack: () => void;
  /** Deal the same game again, same seat. Offered after a loss. */
  onRetry?: () => void;
  /** Start a fresh game from the other player's seat. */
  onReplayOpposite?: () => void;
  /** Everything needed to rebuild the match; enables the game review. */
  reviewSource?: ReviewSource | null;
  /** More buttons for the action row. */
  extraActions?: ReactNode;
}

const VICTORY_LABEL: Record<string, string> = {
  M: "by Mission",
  D: "by Combat",
  T: "as Time Ran Out",
  C: "by Confrontation",
  F: "by Forfeit",
};

export function GameOverScreen({ gameState, you, opp, log, youWon, backLabel, onBack, onRetry, onReplayOpposite, reviewSource, extraActions }: Props) {
  const [showDetails, setShowDetails] = useState(false);
  const [showReview, setShowReview] = useState(false);
  const outcome = youWon ? "Victorious" : "Defeated";
  const tone = youWon ? "win" : "loss";
  const victoryPhrase = VICTORY_LABEL[gameState.victoryType ?? ""] ?? gameState.victoryType ?? "—";
  const canRetry = !youWon && !!onRetry;
  const missionTotal = (turnOrder: number) =>
    (gameState.missions ?? []).reduce((sum, m) => sum + (m.playerRanks?.[turnOrder] ?? 0), 0);

  return (
    <div className={`gg-scene gg-${tone}`}>
      <img className="gg-hero" src={heroArt(you.character)} alt="" />
      <div className="gg-ash" aria-hidden>
        {Array.from({ length: 40 }).map((_, i) => (
          <span key={i} style={{ left: `${(i * 2.5 + (i % 7) * 3) % 100}%`, animationDelay: `${(i % 11) * 0.6}s`, animationDuration: `${10 + (i % 6) * 3}s` }} />
        ))}
      </div>

      <header className="gg-header">
        <div className="gg-eyebrow">
          <span className="gg-eyebrow-rule" />
          <span>Final Empire · Chronicle {gameState.turnCount}</span>
          <span className="gg-eyebrow-rule" />
        </div>
        <h1 className="gg-outcome" data-text={outcome}>{outcome}</h1>
        <p className="gg-subtitle">
          {youWon
            ? <>You overcame <em>{opp.name}</em>, {victoryPhrase.toLowerCase()}.</>
            : <><em>{opp.name}</em> prevailed {victoryPhrase.toLowerCase()}.</>}
        </p>
      </header>

      <section className="gg-inscription" aria-label="Summary">
        <Inscription label="Outcome" value={victoryPhrase} />
        <Inscription label="Turns" value={String(gameState.turnCount)} />
        <Inscription label={`${you.name} HP`} value={String(you.health)} tone={you.health > 0 ? "ok" : "down"} />
        <Inscription label={`${opp.name} HP`} value={String(opp.health)} tone={opp.health > 0 ? "ok" : "down"} />
        <Inscription label={`${you.name} Missions`} value={String(missionTotal(you.turnOrder))} />
        <Inscription label={`${opp.name} Missions`} value={String(missionTotal(opp.turnOrder))} />
      </section>

      <main className="gg-chronicle">
        <div className="gg-chronicle-label">
          <span>The Chronicle</span>
          <span className="gg-chronicle-rule" />
        </div>
        <ActivityLog log={log} />
      </main>

      <footer className="gg-actions">
        <button className="gg-btn gg-btn-ghost" onClick={() => setShowDetails(true)}>
          <span>Inspect the Final Board</span>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </button>
        {reviewSource && (
          <button className="gg-btn gg-btn-ghost" onClick={() => setShowReview(true)}>Review This Game</button>
        )}
        {onReplayOpposite && (
          <button className="gg-btn gg-btn-ghost" onClick={onReplayOpposite}>
            Replay as {opp.name}
          </button>
        )}
        {extraActions}
        <button className={`gg-btn ${canRetry ? "gg-btn-ghost" : "gg-btn-primary"}`} onClick={onBack}>{backLabel}</button>
        {canRetry && (
          <button className="gg-btn gg-btn-primary" title="Same heroes, same deal" onClick={onRetry}>Retry</button>
        )}
      </footer>

      {showReview && reviewSource && (
        <GameReview source={reviewSource} onClose={() => setShowReview(false)} />
      )}

      {showDetails && (
        <PostgameDetailPopup
          gameState={gameState}
          you={you}
          opp={opp}
          onClose={() => setShowDetails(false)}
        />
      )}
    </div>
  );
}

function Inscription({ label, value, tone }: { label: string; value: string; tone?: "ok" | "down" }) {
  return (
    <div className={`gg-inscr${tone ? ` gg-inscr-${tone}` : ""}`}>
      <span className="gg-inscr-label">{label}</span>
      <span className="gg-inscr-value">{value}</span>
    </div>
  );
}
