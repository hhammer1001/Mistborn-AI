/** Paired A/B for the Anvil Well of Ascension layer.
 *
 *   pair <first|second> <shard> <n> <seedBase>
 *       Anvil in the given seat vs the reference bot of the other seat
 *       (Zoom when Anvil moves first, SquashV3 when second), WoA on. Every
 *       seed is played twice: layer OFF (current Anvil) and ON. Reports the
 *       winner-flip asymmetry.
 *   h2h <shard> <n> <seedBase>
 *       WoA-Anvil vs current Anvil in the same game; each seed is played in
 *       both seat orientations.
 *
 * Env: WOA_POLICY=<json> candidate rating table ({first,second}) instead of
 *      the committed one; WOA_HOOKS=0 / WOA_TIMING=0 / WOA_RATINGS=0 ablate
 *      parts of the layer for the ON arm; WOA_BASE=1 plays base games (the
 *      layer must then be inert: expect zero flips). WOA_EVAL=0 keeps the
 *      shared WoA-aware evaluator off in the ON arm.
 */
import { readFileSync } from "fs";
import { Game, type PlayerFactory } from "./game";
import { resetCardIds } from "./card";
import type { Player } from "./player";
import { createAnvilBot, AnvilWoa, setAnvilWoaRatings, type AnvilWoaPolicy } from "./anvilBot";
import { AnvilWoaHooks } from "./anvilWoaHooks";
import { WoaEval } from "./squashBotEval";
import { WoaValueModel } from "./valueModel";
import { createSquashV3Bot } from "./squashV3Bot";
import { createZoomBot } from "./zoomBot";
import { CHARACTERS } from "./types";
import committed from "./data/anvil_woa_policy.json";

const [mode, ...rest] = process.argv.slice(2);
const CH = [...CHARACTERS];
const WOA = process.env.WOA_BASE !== "1";
const policy: AnvilWoaPolicy = process.env.WOA_POLICY ? JSON.parse(readFileSync(process.env.WOA_POLICY, "utf8")) : (committed as AnvilWoaPolicy);
const policyB: AnvilWoaPolicy | null = process.env.WOA_POLICY_B ? JSON.parse(readFileSync(process.env.WOA_POLICY_B, "utf8")) : null;
if (process.env.WOA_RATINGS === "0") { setAnvilWoaRatings("first", {}); setAnvilWoaRatings("second", {}); }
else { setAnvilWoaRatings("first", policy.first); setAnvilWoaRatings("second", policy.second); }
if (process.env.WOA_HOOKS === "0") AnvilWoaHooks.picks = false;
if (process.env.WOA_TIMING === "0") AnvilWoaHooks.itemTiming = false;

function chars(seed: number): [string, string] {
  const a = CH[seed % CH.length];
  let b = CH[Math.floor(seed / CH.length) % CH.length];
  if (b === a) b = CH[(CH.indexOf(a) + 1) % CH.length];
  return [a, b];
}

if (mode === "pair") {
  const [seat, shardS, nS, baseS] = rest;
  const shard = +shardS, n = +nS, base = +baseS;
  const anvilSeat = seat === "first" ? 0 : 1;
  const opp = (anvilSeat === 0 ? createZoomBot : createSquashV3Bot) as PlayerFactory;
  const play = (seed: number, on: boolean): boolean => {
    // WOA_CONTROL=eval0: control arm = full layer minus the WoA-aware
    // evaluator (isolates the evaluator's contribution).
    const evalOnly = process.env.WOA_CONTROL === "eval0";
    // WOA_CONTROL=vm0: control arm = full layer with the BASE value model
    // (isolates the WoA value model's contribution). The OFF arm of the
    // default comparison always uses the base model.
    if (process.env.WOA_CONTROL === "vm0") {
      AnvilWoa.enabled = true; WoaEval.enabled = true; WoaValueModel.enabled = on;
      resetCardIds(); return playGame(seed);
    }
    WoaValueModel.enabled = on && process.env.WOA_VM !== "0";
    // WOA_POLICY_B=<json>: control arm = full layer with policy B (policy
    // vs policy comparison); the ON arm uses WOA_POLICY.
    if (policyB) {
      AnvilWoa.enabled = true; WoaEval.enabled = true;
      const p = on ? policy : policyB;
      setAnvilWoaRatings("first", p.first); setAnvilWoaRatings("second", p.second);
      resetCardIds(); return playGame(seed);
    }
    AnvilWoa.enabled = on || evalOnly;
    if (evalOnly) { WoaEval.enabled = on; resetCardIds(); return playGame(seed); }
    // The WoA-aware evaluator is shared by every bot; the OFF arm restores
    // the pre-training evaluator (WOA_EVAL=0 keeps it off in the ON arm too).
    WoaEval.enabled = on && process.env.WOA_EVAL !== "0";
    resetCardIds();
    return playGame(seed);
  };
  const playGame = (seed: number): boolean => {
    const [cA, cO] = chars(seed);
    const g = anvilSeat === 0
      ? new Game({ playerFactories: [createAnvilBot as PlayerFactory, opp], names: ["Anvil", "Opp"], chars: [cA, cO], seed, woa: WOA })
      : new Game({ playerFactories: [opp, createAnvilBot as PlayerFactory], names: ["Opp", "Anvil"], chars: [cO, cA], seed, woa: WOA });
    return g.play().name === "Anvil";
  };
  let toWin = 0, toLoss = 0, wOff = 0, wOn = 0, cnt = 0, err = 0;
  for (let i = 0; i < n; i++) {
    const seed = base + (shard * n + i) * 37;
    try {
      const a = play(seed, false), b = play(seed, true);
      wOff += +a; wOn += +b; cnt++;
      if (a !== b) { if (b) toWin++; else toLoss++; }
    } catch (e) { err++; if (err < 4) console.error(`ERR ${seed}: ${(e as Error).message}`); }
  }
  console.log(JSON.stringify({ mode, seat, shard, toWin, toLoss, wOff, wOn, n: cnt, err }));
} else if (mode === "h2h") {
  const [shardS, nS, baseS] = rest;
  const shard = +shardS, n = +nS, base = +baseS;
  AnvilWoa.enabled = true;
  const mk = (layer: boolean): PlayerFactory => ((d, g, t, nm, c) => {
    const p = createAnvilBot(d, g, t, nm, c) as Player & { woaLayer?: boolean };
    p.woaLayer = layer;
    return p;
  }) as PlayerFactory;
  let wNew = 0, cnt = 0, err = 0, newFirstW = 0, newSecondW = 0;
  for (let i = 0; i < n; i++) {
    const seed = base + (shard * n + i) * 37;
    const [c1, c2] = chars(seed);
    for (const newFirst of [true, false]) {
      try {
        resetCardIds();
        const g = new Game({
          playerFactories: newFirst ? [mk(true), mk(false)] : [mk(false), mk(true)],
          names: newFirst ? ["New", "Old"] : ["Old", "New"],
          chars: newFirst ? [c1, c2] : [c2, c1], seed, woa: WOA,
        });
        const won = g.play().name === "New";
        wNew += +won; cnt++;
        if (won) { if (newFirst) newFirstW++; else newSecondW++; }
      } catch (e) { err++; if (err < 4) console.error(`ERR ${seed}: ${(e as Error).message}`); }
    }
  }
  console.log(JSON.stringify({ mode, shard, wNew, newFirstW, newSecondW, n: cnt, err }));
} else {
  console.error("usage: woaAB.ts pair <first|second> <shard> <n> <seedBase> | h2h <shard> <n> <seedBase>");
  process.exit(1);
}
