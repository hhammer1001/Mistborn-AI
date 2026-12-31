import { useEffect, useState } from "react";
import { addTally, EMPTY_TALLY, tallyGap, type TurnInfo, type TurnTally } from "../engine/gameReview";
import type { MatchPlayerRow, MatchRow } from "../engine/matchReplay";
import type { ReviewReply, ReviewRequest } from "../workers/review.worker";

/** Bump when scoring or the move lists change, so stored reviews are redone. */
const REVIEW_VERSION = 2;
const CACHE_KEY = "mistborn.reviews";
const CACHE_LIMIT = 40;

const CHUNK = 8;
/** Deals per turn on the first pass. */
const FIRST_PASS = 24;
/** The biggest swings are then re-scored on fresh deals, and only those new
 *  numbers are shown: the first pass picks them partly for being lucky. */
const RECHECK_TURNS = 4;
const RECHECK = 72;
const RECHECK_FROM = 10_000;

/** A difference worth calling out: clearly bigger than chance, and big enough to matter. */
const MIN_GAP = 0.08;

export interface ReviewSource { match: MatchRow; players: MatchPlayerRow[]; seat: 0 | 1 }

export interface ReviewedTurn extends TurnInfo {
  /** Win chance at the start and end of the turn; null until scored. */
  before: number | null;
  after: number | null;
  /** After your turn minus after Anvil's turn. */
  gap: number;
  verdict: "cost" | "gain" | null;
}

export interface GameReviewState {
  status: "working" | "done" | "failed";
  progress: number;
  turns: ReviewedTurn[];
}

type Cached = { key: string; turns: ReviewedTurn[] };

function readCache(): Cached[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed as Cached[] : [];
  } catch {
    return [];
  }
}

function writeCache(entry: Cached): void {
  try {
    const rest = readCache().filter((c) => c.key !== entry.key);
    localStorage.setItem(CACHE_KEY, JSON.stringify([entry, ...rest].slice(0, CACHE_LIMIT)));
  } catch {
    // Storage full or disabled: the review is simply redone next time.
  }
}

function summarize(info: TurnInfo, first: TurnTally, recheck: TurnTally): ReviewedTurn {
  const t = recheck.samples > 0 ? recheck : first;
  if (t.samples === 0) return { ...info, before: null, after: null, gap: 0, verdict: null };
  const after = t.yours / t.samples;
  const before = t.anvil / t.samples;
  if (info.sameMoves) {
    const p = (after + before) / 2;
    return { ...info, before: p, after: p, gap: 0, verdict: null };
  }
  const { gap, se } = tallyGap(t);
  const clear = recheck.samples >= RECHECK && Math.abs(gap) >= MIN_GAP && Math.abs(gap) > 2 * se;
  return { ...info, before, after, gap, verdict: clear ? (gap < 0 ? "cost" : "gain") : null };
}

export function useGameReview({ match, players, seat }: ReviewSource): GameReviewState {
  const key = `${REVIEW_VERSION}:${match.id}:${seat}`;
  const [state, setState] = useState<GameReviewState>(() => {
    const hit = readCache().find((c) => c.key === key);
    return hit ? { status: "done", progress: 1, turns: hit.turns } : { status: "working", progress: 0, turns: [] };
  });

  useEffect(() => {
    if (readCache().some((c) => c.key === key)) return;

    let info: TurnInfo[] = [];
    let first: TurnTally[] = [];
    let recheck: TurnTally[] = [];
    let queue: Extract<ReviewRequest, { type: "score" }>[] = [];
    let pending = 0;
    let done = 0;
    let total = 1;
    let rechecking = false;
    let stopped = false;
    const idle: Worker[] = [];
    const workers: Worker[] = [];

    const stop = () => { stopped = true; workers.forEach((w) => w.terminate()); };
    const fail = () => {
      if (stopped) return;
      stop();
      setState({ status: "failed", progress: 0, turns: [] });
    };
    const publish = (status: GameReviewState["status"]) => {
      const turns = info.map((t, i) => summarize(t, first[i], recheck[i]));
      if (status === "done") writeCache({ key, turns });
      setState({ status, progress: Math.min(done / total, 1), turns });
    };
    const enqueue = (indexes: number[], from: number, count: number) => {
      // Every turn gets its first deals before any turn gets its last.
      for (let d = 0; d < count; d += CHUNK) {
        for (const index of indexes) queue.push({ type: "score", index, from: from + d, to: from + d + CHUNK });
      }
    };
    const dispatch = () => {
      while (idle.length > 0 && queue.length > 0) {
        pending++;
        idle.pop()!.postMessage(queue.shift());
      }
      if (pending > 0 || queue.length > 0 || info.length === 0) return;
      if (rechecking) { publish("done"); stop(); return; }
      rechecking = true;
      const biggest = info.map((_, i) => i)
        .filter((i) => !info[i].sameMoves)
        .sort((a, b) => Math.abs(tallyGap(first[b]).gap) - Math.abs(tallyGap(first[a]).gap))
        .slice(0, RECHECK_TURNS);
      enqueue(biggest, RECHECK_FROM, RECHECK);
      total = done + queue.length;
      dispatch();
    };

    const spawn = (describe: boolean) => {
      const w = new Worker(new URL("../workers/review.worker.ts", import.meta.url), { type: "module" });
      workers.push(w);
      w.onerror = fail;
      w.onmessage = ({ data }: MessageEvent<ReviewReply>) => {
        if (stopped) return;
        if (data.type === "ready") {
          if (!data.ok || (describe && !data.turns?.length)) { fail(); return; }
          if (describe) {
            info = data.turns!;
            first = info.map(() => EMPTY_TALLY);
            recheck = info.map(() => EMPTY_TALLY);
            enqueue(info.map((_, i) => i), 0, FIRST_PASS);
            total = queue.length + (RECHECK_TURNS * RECHECK) / CHUNK;
            // The first worker proved the match rebuilds; bring in the rest,
            // leaving cores free so the page stays smooth.
            const extra = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 2)) - 1;
            for (let i = 0; i < extra; i++) spawn(false);
            publish("working");
          }
        } else {
          pending--;
          done++;
          const into = rechecking ? recheck : first;
          into[data.index] = addTally(into[data.index], data.tally);
          publish("working");
        }
        idle.push(w);
        dispatch();
      };
      w.postMessage({ type: "init", match, players, seat, describe } satisfies ReviewRequest);
    };

    spawn(true);
    return () => { stop(); queue = []; };
    // `key` identifies the match and seat; row objects change identity on every query tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return state;
}
