import { useMemo, useRef } from "react";
import { db } from "../lib/instantdb";
import type { BotType, VictoryType } from "../data/ministrySigils";
import { startingHealthForSeat } from "../engine/player";

export interface ChronicleEntry {
  id: string;
  date: string;
  /** Raw match timestamp — used by the full Ministry Log for sorting. */
  createdAt: number;
  opp: string;
  kind: "mp" | "bot";
  botType?: BotType;
  result: "win" | "loss";
  victory: VictoryType;
  turn: number;
  firstPlayer: "me" | "opp";
  myChar: string;
  oppChar: string;
  myLife: number;
  oppLife: number;
  myMission: number;
  oppMission: number;
  /** Your seat, for picking your deck out of useMatchDecks. */
  mySeat: 0 | 1;
}

interface MatchRow {
  id: string;
  kind?: "mp" | "bot";
  botStrategy?: string;
  createdAt?: number;
  endedAt?: number;
  durationMs?: number;
  turnCount?: number;
  firstPlayerIndex?: 0 | 1;
  winnerIndex?: 0 | 1;
  victoryType?: string;
  forfeiter?: number;
  missionNames?: string[];
  testDeck?: boolean;
  /** Absent on matches recorded before the expansion existed. */
  woa?: boolean;
}

interface PlayerRow {
  id: string;
  matchId: string;
  playerIndex: 0 | 1;
  profileId: string;
  userId: string;
  name: string;
  character: string;
  isBot: boolean;
  damage: number;
  mission: number;
  training?: number;
  burns?: number;
  atium?: number;
  finalDeck?: Record<string, number>;
}

const VICTORY_LETTER_TO_LABEL: Record<string, VictoryType> = {
  M: "Mission",
  D: "Combat",
  C: "Confrontation",
  F: "Forfeit",
};

// Starting HP for one player given who went first. Used to render life
// remaining; will undercount if heals were applied during play (engine
// tracks curHealth precisely but we don't snapshot it on the match record
// yet). Routes through startingHealthForSeat to keep the rule centralized.
const startingHP = (seat: number, firstPlayer: number) =>
  startingHealthForSeat(seat, firstPlayer).health;

function formatDate(ts?: number): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

// Only the columns the history list reads. Each match row also carries its
// replay (actionLog), activity log and full end-of-game zones; pulling those
// for every match grew into a payload the server's live query gave up on
// once history got long, which blanked the list ~30s after load. Decks are
// left out for the same reason; useMatchDecks loads them when needed.
const MATCH_FIELDS = [
  "kind", "botStrategy", "createdAt", "turnCount", "firstPlayerIndex",
  "winnerIndex", "victoryType",
] as const;
const PLAYER_FIELDS = [
  "matchId", "playerIndex", "userId", "name", "character",
  "damage", "mission",
] as const;

/** Final card counts ({ [cardName]: count }) of a match, by seat. */
export type MatchDecks = [Record<string, number>, Record<string, number>];

/** Final decks of the given matches, keyed by match id. Pass null to load
 *  nothing. Null until they arrive. */
export function useMatchDecks(matchIds: string[] | null): { decks: Map<string, MatchDecks> | null; failed: boolean } {
  const { data, error } = db.useQuery(
    matchIds && matchIds.length > 0
      ? { matchPlayers: { $: { where: { matchId: { $in: matchIds } }, fields: ["matchId", "playerIndex", "finalDeck"] } } }
      : null
  );
  if (error) console.error("Match decks query failed:", error);
  const rows = data?.matchPlayers as unknown as Pick<PlayerRow, "matchId" | "playerIndex" | "finalDeck">[] | undefined;
  const decks = useMemo(() => {
    if (!rows) return null;
    const byMatch = new Map<string, MatchDecks>();
    for (const r of rows) {
      const pair = byMatch.get(r.matchId) ?? [{}, {}];
      pair[r.playerIndex] = r.finalDeck ?? {};
      byMatch.set(r.matchId, pair);
    }
    return byMatch;
  }, [rows]);
  return { decks, failed: !!error };
}

export function useMatchHistory(userId: string | null): ChronicleEntry[] {
  // Step 1: fetch every matchPlayer row tied to the current user.
  const myRowsQuery = db.useQuery(
    userId
      ? { matchPlayers: { $: { where: { userId }, fields: ["matchId"] } } }
      : null
  );

  // Step 2: pull the corresponding matches + all opposing player rows in one go.
  const myRowsData = myRowsQuery.data?.matchPlayers;
  const matchIds = useMemo(
    () => (myRowsData ?? []).map((r) => (r as { matchId: string }).matchId),
    [myRowsData],
  );
  const detailsQuery = db.useQuery(
    matchIds.length > 0
      ? {
          matches:      { $: { where: { id:      { $in: matchIds } }, fields: [...MATCH_FIELDS] } },
          matchPlayers: { $: { where: { matchId: { $in: matchIds } }, fields: [...PLAYER_FIELDS] } },
        }
      : null
  );

  // A failed or reconnecting query reports no data; keep showing the last
  // good result rather than flashing an empty history.
  const lastGood = useRef<{ userId: string | null; matches: MatchRow[]; players: PlayerRow[] }>(
    { userId: null, matches: [], players: [] },
  );
  if (myRowsQuery.error) console.error("Match history query failed:", myRowsQuery.error);
  if (detailsQuery.error) console.error("Match history details query failed:", detailsQuery.error);
  if (detailsQuery.data) {
    lastGood.current = {
      userId,
      matches: detailsQuery.data.matches as unknown as MatchRow[],
      players: detailsQuery.data.matchPlayers as unknown as PlayerRow[],
    };
  } else if (myRowsQuery.data && matchIds.length === 0) {
    lastGood.current = { userId, matches: [], players: [] };
  }
  const stale = lastGood.current.userId === userId ? lastGood.current : null;
  const matches    = stale?.matches ?? [];
  const allPlayers = stale?.players ?? [];

  return useMemo<ChronicleEntry[]>(() => {
    if (!userId) return [];

    const playersByMatch = new Map<string, PlayerRow[]>();
    for (const p of allPlayers) {
      const arr = playersByMatch.get(p.matchId);
      if (arr) arr.push(p);
      else playersByMatch.set(p.matchId, [p]);
    }

    // Sort matches newest-first before mapping so the sidebar list comes
    // out in chronological order without needing createdAt on each entry.
    const sortedMatches = [...matches].sort(
      (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)
    );

    return sortedMatches
      .map((m): ChronicleEntry | null => {
        const players = playersByMatch.get(m.id) ?? [];
        const myRow  = players.find((p) => p.userId === userId);
        const oppRow = players.find((p) => p !== myRow);
        if (!myRow || !oppRow) return null;

        const myPlayerIndex = myRow.playerIndex;
        const result: "win" | "loss" =
          m.winnerIndex === myPlayerIndex ? "win" : "loss";
        const firstPlayer: "me" | "opp" =
          m.firstPlayerIndex === myPlayerIndex ? "me" : "opp";

        const firstPlayerIndex = m.firstPlayerIndex ?? 0;
        const myLife  = Math.max(0, startingHP(myPlayerIndex,    firstPlayerIndex) - (myRow.damage  ?? 0));
        const oppLife = Math.max(0, startingHP(oppRow.playerIndex, firstPlayerIndex) - (oppRow.damage ?? 0));

        return {
          id: m.id,
          date: formatDate(m.createdAt),
          createdAt: m.createdAt ?? 0,
          opp: oppRow.name,
          kind: m.kind === "mp" ? "mp" : "bot",
          botType: m.botStrategy ? (m.botStrategy as BotType) : undefined,
          result,
          victory: VICTORY_LETTER_TO_LABEL[m.victoryType ?? ""] ?? "Mission",
          turn: m.turnCount ?? 0,
          firstPlayer,
          myChar: myRow.character,
          oppChar: oppRow.character,
          myLife,
          oppLife,
          myMission: myRow.mission ?? 0,
          oppMission: oppRow.mission ?? 0,
          mySeat: myPlayerIndex,
        };
      })
      .filter((e): e is ChronicleEntry => e !== null);
  }, [matches, allPlayers, userId]);
}
