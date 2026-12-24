/**
 * matchReplay.ts — rebuild a saved match by feeding its recorded moves into a
 * fresh GameSession. Browser-safe (no fs), shared by the in-app game review
 * and the offline analysis scripts (henryReplayGen.ts and friends).
 *
 * FIDELITY GATE: a replay only counts if its end state matches what was
 * stored (winner, victory type, turn count, mission ranks, training). Matches
 * saved with a bot tape repeat the bot's recorded choices; older ones re-run
 * the bot, so they stop rebuilding once the bot has changed.
 */

import { GameSession, opponentTypeToKind, type PlayerConfig } from "./session";
import { resetCardIds } from "./card";
import type { TapeEntry } from "./botTape";

export interface MatchRow {
  id: string;
  kind?: string;
  botStrategy?: string;
  victoryType?: string;
  winnerIndex?: number;
  firstPlayerIndex?: number;
  forfeiter?: number | null;
  turnCount?: number;
  seed?: number;
  createdAt?: number | string;
  /** Well of Ascension in the market. Absent on pre-expansion records. */
  woa?: boolean;
  testDeck?: boolean;
  actionLog?: ReplayEvent[];
}
export interface MatchPlayerRow {
  matchId: string;
  playerIndex: number;
  userId?: string;
  name?: string;
  character: string;
  isBot?: boolean;
  training?: number;
  missionRanks?: number[];
}
export type ReplayEvent = { type: string; playerIndex: 0 | 1; args: Record<string, unknown>; turncount: number };

export interface ReplayHooks {
  /** The session exists and nothing human has happened yet. (A bot that goes
   *  first has already taken its turn.) */
  onStart?: (session: GameSession) => void;
  /** Fires BEFORE each human event is applied — the session is exactly at
   *  the state where the human made that decision. */
  onEvent?: (session: GameSession, ev: ReplayEvent) => void;
}

export interface ReplayOutcome { ok: boolean; reason?: string; session?: GameSession }

export function replaySavedMatch(m: MatchRow, mps: MatchPlayerRow[], hooks: ReplayHooks = {}): ReplayOutcome {
  const seats = [0, 1].map((i) => mps.find((p) => p.playerIndex === i));
  const [p0, p1] = seats;
  if (!p0 || !p1 || m.seed === undefined || !m.actionLog?.length) return { ok: false, reason: "missing data" };

  const config = (p: MatchPlayerRow): PlayerConfig => ({
    kind: p.isBot ? opponentTypeToKind(m.botStrategy ?? "hulk") : "human",
    name: p.name ?? (p.isBot ? "Bot" : "Player"),
    character: p.character,
  });
  const tape = m.actionLog.find((e) => e.type === "bot_tape")?.args.tape as TapeEntry[] | undefined;

  try {
    resetCardIds();
    const session = new GameSession({
      seed: m.seed,
      firstPlayer: (m.firstPlayerIndex ?? 0) as 0 | 1,
      players: [config(p0), config(p1)],
      woa: m.woa ?? false,
      testDeck: m.testDeck ?? false,
      botTape: tape,
    });
    hooks.onStart?.(session);

    for (const ev of m.actionLog) {
      if (ev.type === "bot_action" || ev.type === "bot_tape" || ev.type === "diagnostic") continue;
      if (session.phase === "game_over") break;
      hooks.onEvent?.(session, ev);
      const r = applyEvent(session, ev);
      if (!r) return { ok: false, reason: `unknown event ${ev.type}` };
      if (r.error) return { ok: false, reason: `event rejected: ${ev.type} (${String(r.error)})` };
    }

    const reason = mismatch(m, [p0, p1], session);
    return reason ? { ok: false, reason } : { ok: true, session };
  } catch (e) {
    return { ok: false, reason: `exception: ${(e as Error).message?.slice(0, 80)}` };
  }
}

function applyEvent(session: GameSession, ev: ReplayEvent): Record<string, unknown> | null {
  const a = ev.args ?? {};
  const p = ev.playerIndex;
  switch (ev.type) {
    case "action": return session.playAction(p, a.actionIndex as number);
    case "composite": return session.playComposite(p, a.firstIndex as number, a.secondMatch as { code: number; cardIds?: number[] });
    case "advance_all": return session.advanceAllMission(p, a.missionName as string);
    case "prompt": return session.respondToPrompt(p, a.promptType as string, a.value as number | boolean);
    case "damage": return session.assignDamage(p, a.targetIndex as number);
    case "ally_defense": return session.resolveAllyDefense(p, a.cardId as number);
    case "sense": return session.resolveSense(p, a.cardId == null ? [] : [a.cardId as number]);
    case "cloud": return session.resolveCloud(p, (a.cardIds ?? []) as number[]);
    case "forfeit": return session.forfeit(p);
    default: return null;
  }
}

function mismatch(m: MatchRow, mps: MatchPlayerRow[], session: GameSession): string | null {
  const g = session.game;
  if (m.forfeiter == null || m.forfeiter < 0) {
    const winner = g.winner ? g.winner.turnOrder : null;
    if (winner !== m.winnerIndex) return `winner mismatch (${winner} vs ${m.winnerIndex})`;
    if ((m.victoryType ?? "") !== g.victoryType) return "victoryType mismatch";
  }
  if (m.turnCount !== undefined && g.turncount !== m.turnCount) {
    return `turnCount mismatch (${g.turncount} vs ${m.turnCount})`;
  }
  for (const mp of mps) {
    const ranks = g.missions.map((mi) => mi.playerRanks[mp.playerIndex]);
    if (mp.missionRanks && JSON.stringify(ranks) !== JSON.stringify(mp.missionRanks)) {
      return `missionRanks mismatch p${mp.playerIndex}`;
    }
    if (mp.training !== undefined && g.players[mp.playerIndex].training !== mp.training) {
      return `training mismatch p${mp.playerIndex}`;
    }
  }
  return null;
}
