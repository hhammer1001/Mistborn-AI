/** Scores turns of a finished match off the main thread (engine/gameReview.ts).
 *  Several run at once; each replays the match itself, then takes tasks. */
import { collectTurns, scoreTurn, turnInfo, type TurnInfo, type TurnPosition, type TurnTally } from "../engine/gameReview";
import type { MatchPlayerRow, MatchRow } from "../engine/matchReplay";

export type ReviewRequest =
  | { type: "init"; match: MatchRow; players: MatchPlayerRow[]; seat: 0 | 1; describe: boolean }
  | { type: "score"; index: number; from: number; to: number };
export type ReviewReply =
  | { type: "ready"; ok: boolean; reason?: string; turns?: TurnInfo[] }
  | { type: "scored"; index: number; tally: TurnTally };

const scope = self as unknown as {
  postMessage: (msg: ReviewReply) => void;
  onmessage: ((e: MessageEvent<ReviewRequest>) => void) | null;
};

let turns: TurnPosition[] = [];
let seat: 0 | 1 = 0;

scope.onmessage = ({ data }) => {
  if (data.type === "init") {
    seat = data.seat;
    const collected = collectTurns(data.match, data.players, seat);
    turns = collected.turns;
    scope.postMessage({
      type: "ready", ok: collected.ok, reason: collected.reason,
      turns: data.describe ? turns.map((t) => turnInfo(t, seat)) : undefined,
    });
    return;
  }
  scope.postMessage({ type: "scored", index: data.index, tally: scoreTurn(turns[data.index], seat, data.from, data.to) });
};
