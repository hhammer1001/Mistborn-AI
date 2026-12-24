/**
 * henryReplayGen.ts — reconstruct Henry's recorded matches into value-model
 * training rows by deterministic replay.
 *
 * Matches store the root seed + a structured actionLog where human moves map
 * 1:1 to GameSession entry-points and bot moves regenerate from the seed
 * (session.ts ActionEvent docs). We rebuild each match in a fresh
 * GameSession (matchReplay.ts), and capture dual-phase
 * feature rows at every turn boundary (game.attack), exactly like
 * valueDataGen.
 *
 * FIDELITY GATE: a replay only produces rows if its end state reproduces the
 * stored ground truth (winnerIndex, victoryType, turnCount, per-player
 * missionRanks + training). Engine changes since a match was recorded break
 * determinism — those matches are dropped, not approximated. Pre-SquashV3
 * matches are retried with SquashV3's flags disabled (= exact SquashV2).
 *
 * Run:
 *   npx tsx client/src/engine/henryReplayGen.ts fetch     # pull matches -> data/henry_matches.json
 *   npx tsx client/src/engine/henryReplayGen.ts replay    # replay + emit rows/report
 * Output: data/value_data_henry/henry.csv (+ henry_meta.json report)
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import type { GameSession } from "./session";
import { replaySavedMatch, type MatchPlayerRow, type MatchRow, type ReplayEvent } from "./matchReplay";
import type { Game } from "./game";
import type { Player } from "./player";
import { SquashV3Bot } from "./squashV3Bot";
import { AnvilSecondBot, ThinningConfig } from "./anvilBot";
import { featurize } from "./valueModel";

export type { ReplayEvent };

const APP_ID = "f31200dd-1c19-4cb6-9187-2e4cf731bb55";
const HENRY_USER_ID = "a8115d46-6e2c-4b84-a964-1246d2d9d564";
const TOKEN_PATH = new URL("../../../.claude/skills/analyze-bot-games/token.local.txt", import.meta.url).pathname;
const DATA_DIR = new URL("./data/value_data_henry/", import.meta.url).pathname;
const MATCHES_JSON = `${DATA_DIR}henry_matches.json`;

async function fetchAll(): Promise<void> {
  const token = readFileSync(TOKEN_PATH, "utf8").trim();
  const q = async (query: unknown) => {
    const res = await fetch("https://api.instantdb.com/admin/query", {
      method: "POST",
      headers: { "Authorization": `Bearer ${token}`, "App-Id": APP_ID, "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
    if (!res.ok) throw new Error(`InstantDB ${res.status}: ${await res.text()}`);
    return res.json();
  };

  const mres = await q({ matches: { $: { where: { kind: "bot" }, limit: 1000 } } });
  const matches = (mres.matches ?? []) as MatchRow[];
  console.log(`fetched ${matches.length} bot matches`);

  const ids = matches.map((m) => m.id);
  const players: MatchPlayerRow[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const pres = await q({ matchPlayers: { $: { where: { matchId: { $in: ids.slice(i, i + 100) } } } } });
    players.push(...((pres.matchPlayers ?? []) as MatchPlayerRow[]));
  }
  console.log(`fetched ${players.length} matchPlayers`);

  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(MATCHES_JSON, JSON.stringify({ matches, players }));
  console.log(`wrote ${MATCHES_JSON}`);
}

// ── Replay ──

type Row = { seat: number; isHenry: boolean; turn: number; feats: number[] };

/** Hook game.attack to capture dual-phase rows at each turn boundary (the
 * same phase points valueDataGen captures). Skips simulated attacks. */
function hookCapture(game: Game, rows: Row[], henryIndex: number): void {
  const orig = game.attack.bind(game);
  (game as Game).attack = (p: Player) => {
    const result = orig(p);
    const sim = (p as Player & { _simulating?: boolean })._simulating;
    if (!sim && !game.winner) {
      const saved = p.curDamage;
      p.curDamage = 0; // capture the post-playTurn distribution (damage reset)
      const opp = game.players[(p.turnOrder + 1) % 2];
      rows.push({ seat: p.turnOrder, isHenry: p.turnOrder === henryIndex, turn: game.turncount, feats: featurize(p, game, 0) });
      rows.push({ seat: opp.turnOrder, isHenry: opp.turnOrder === henryIndex, turn: game.turncount, feats: featurize(opp, game, 1) });
      p.curDamage = saved;
    }
    return result;
  };
}

export interface ReplayResult {
  ok: boolean;
  reason?: string;
  rows: Row[];
}

/** Replay one recorded match and collect value-model rows. `v2Mode` turns off
 * SquashV3's behavior flags (= exact SquashV2) for pre-V3 recordings. */
export function replayMatch(
  m: MatchRow,
  mps: MatchPlayerRow[],
  v2Mode: boolean,
  onHumanEvent?: (session: GameSession, ev: ReplayEvent, humanIndex: number) => void,
): ReplayResult {
  const henryIndex = mps.find((p) => p.playerIndex === 0)?.userId === HENRY_USER_ID ? 0 : 1;
  const humanIndex = mps.find((p) => p.playerIndex === 0)?.isBot ? 1 : 0;
  const flags = {
    nopen: SquashV3Bot.flagRaceNoPenalty, cardPlay: SquashV3Bot.flagCardPlay,
  };
  if (v2Mode) { SquashV3Bot.flagRaceNoPenalty = false; SquashV3Bot.flagCardPlay = false; }
  const rows: Row[] = [];
  try {
    const { ok, reason } = replaySavedMatch(m, mps, {
      onStart: (s) => hookCapture(s.game, rows, henryIndex),
      onEvent: (s, ev) => { if (ev.playerIndex === humanIndex) onHumanEvent?.(s, ev, humanIndex); },
    });
    return { ok, reason, rows: ok ? rows : [] };
  } finally {
    SquashV3Bot.flagRaceNoPenalty = flags.nopen;
    SquashV3Bot.flagCardPlay = flags.cardPlay;
  }
}

export function loadMatches(): { matches: MatchRow[]; players: MatchPlayerRow[] } {
  return JSON.parse(readFileSync(MATCHES_JSON, "utf8")) as { matches: MatchRow[]; players: MatchPlayerRow[] };
}

async function replayAll(): Promise<void> {
  const { matches, players } = loadMatches();
  const byMatch = new Map<string, MatchPlayerRow[]>();
  for (const p of players) {
    if (!byMatch.has(p.matchId)) byMatch.set(p.matchId, []);
    byMatch.get(p.matchId)!.push(p);
  }

  const lines: string[] = [];
  const report: Record<string, number> = {};
  const failReasons: Record<string, number> = {};
  let kept = 0, henryRows = 0;
  let idx = 0;
  for (const m of matches) {
    idx++;
    const mps = byMatch.get(m.id) ?? [];
    if (m.forfeiter != null && m.forfeiter >= 0) { report.forfeit = (report.forfeit ?? 0) + 1; continue; }
    let res = replayMatch(m, mps, false);
    if (!res.ok) {
      // Era ladder: bot features ship over time; recordings replay with the
      // era's config, tried newest -> oldest.
      //   rung 2: pre-thinning-suite (E boosts, mission reward bonus,
      //           commitment gradient absent)
      //   rung 3: pre-burst-solver era (also no bank verdict / damp)
      //   rung 4: pre-SquashV3 era
      const saved = { ...ThinningConfig };
      const b = AnvilSecondBot.missionBurstEnabled;
      const bv = AnvilSecondBot.bankVerdictEnabled;
      const bd = AnvilSecondBot.buyElimDamp;
      try {
        // rung 1.5: brief fuelGuard-on era (2026-08-25, reverted same day)
        ThinningConfig.fuelGuard = 8;
        res = replayMatch(m, mps, false);
        if (!res.ok) {
        ThinningConfig.effectBoost = 0; ThinningConfig.buyBoost = 0;
        ThinningConfig.burstEWeight = 1; ThinningConfig.missionRewardScale = 0;
        ThinningConfig.commitScale = 0; ThinningConfig.fuelGuard = 0;
        res = replayMatch(m, mps, false);
        }
        if (!res.ok) {
          AnvilSecondBot.missionBurstEnabled = false;
          AnvilSecondBot.bankVerdictEnabled = false;
          AnvilSecondBot.buyElimDamp = 1.0;
          res = replayMatch(m, mps, false);
        }
      } finally {
        Object.assign(ThinningConfig, saved);
        AnvilSecondBot.missionBurstEnabled = b;
        AnvilSecondBot.bankVerdictEnabled = bv;
        AnvilSecondBot.buyElimDamp = bd;
      }
    }
    if (!res.ok) {
      const retry = replayMatch(m, mps, true); // pre-V3-era bot
      if (retry.ok) res = retry;
    }
    if (!res.ok) {
      report.failed = (report.failed ?? 0) + 1;
      failReasons[res.reason ?? "?"] = (failReasons[res.reason ?? "?"] ?? 0) + 1;
      continue;
    }
    kept++;
    const gameKey = 90_000_000 + idx;
    const winnerIdx = m.winnerIndex!;
    for (const r of res.rows) {
      const label = r.seat === winnerIdx ? 1 : 0;
      // extra trailing metadata cols (isHenry, turn) — valueTrain ignores
      // lines whose column count mismatches, so henry rows get their own
      // loader; the shared prefix keeps formats aligned.
      lines.push(`${gameKey},${label},${r.feats.map((x) => Math.round(x * 10000) / 10000).join(",")},${r.isHenry ? 1 : 0},${r.turn}`);
      if (r.isHenry) henryRows++;
    }
  }

  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(`${DATA_DIR}henry.csv`, lines.join("\n") + "\n");
  writeFileSync(`${DATA_DIR}henry_meta.json`, JSON.stringify({ matches: matches.length, kept, rows: lines.length, henryRows, report, failReasons }, null, 2));
  console.log(`kept ${kept}/${matches.length} matches, ${lines.length} rows (${henryRows} Henry-perspective)`);
  console.log("skips:", JSON.stringify(report), "fail reasons:", JSON.stringify(failReasons));
}

// CLI — only when this file is the entry module (it is also imported as a
// library by henryDivergence.ts, whose argv must not trigger this).
if (process.argv[1]?.includes("henryReplayGen")) {
  const mode = process.argv[2];
  if (mode === "fetch") fetchAll().catch((e) => { console.error(e); process.exit(1); });
  else if (mode === "replay") replayAll().catch((e) => { console.error(e); process.exit(1); });
  else { console.error("Usage: henryReplayGen.ts <fetch|replay>"); process.exit(1); }
}
