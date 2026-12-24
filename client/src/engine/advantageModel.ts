/**
 * advantageModel.ts — instant "who is winning?" estimate for the player whose
 * turn it is, using only what that player can legitimately know.
 *
 * Separate from valueModel.ts on purpose: that one steers Anvil's decisions
 * and hides resource features a search would farm. This one only reports, so
 * it can see everything: cards in hand / draw pile / discard, every card the
 * opponent owns, allies, the market, metals, and which missions are in play.
 *
 * Hidden information: the opponent's hand and draw pile are merged into one
 * unordered pool, the player's own draw pile is an unordered pool, and the
 * market deck is not read at all. advantageTest.ts checks this by re-dealing
 * the hidden cards and requiring an identical answer.
 *
 * Trained by advantageTrain.ts on advantageDataGen.ts self-play.
 */

import type { Game } from "./game";
import type { Player } from "./player";
import { Action, type Card } from "./card";
import { featurize, VALUE_FEATURE_NAMES } from "./valueModel";
import { marketDeckDefs } from "./deck";
import { STARTER_DECKS } from "./data/starterDecks";
import { ALL_MISSION_NAMES, WOA_MISSION_NAMES } from "./types";
import modelJson from "./data/advantage_model.json";

const CARD_NAMES = [...new Set([...STARTER_DECKS, ...marketDeckDefs(true)].map((d) => d.name))];
const CARD_INDEX = new Map(CARD_NAMES.map((n, i) => [n, i]));
const MISSIONS = [...ALL_MISSION_NAMES, ...WOA_MISSION_NAMES];
const MISSION_INDEX = new Map(MISSIONS.map((n, i) => [n, i]));

const ZONES = ["handReady", "handSpent", "library", "discard", "allies", "oppHidden", "oppDiscard", "oppAllies", "market"] as const;
const MISSION_SLOTS = 5;
const METAL_SLOTS = 9 * 3;
const EXTRA = 7;

const SCALARS_AT = 0;
const CARDS_AT = SCALARS_AT + VALUE_FEATURE_NAMES.length;
const MISSIONS_AT = CARDS_AT + ZONES.length * CARD_NAMES.length;
const METALS_AT = MISSIONS_AT + MISSION_SLOTS * MISSIONS.length;
const EXTRA_AT = METALS_AT + METAL_SLOTS;
export const ADVANTAGE_INPUTS = EXTRA_AT + EXTRA;

/** Changes whenever the input layout does, so stale weights are refused. */
export const ADVANTAGE_LAYOUT = [ADVANTAGE_INPUTS, VALUE_FEATURE_NAMES.length, CARD_NAMES.length, MISSIONS.length].join("-");

export interface SparseInput { idx: number[]; val: number[] }

/** Inputs for the player to move, mid-turn or at the start of the turn. */
export function advantageInput(player: Player, game: Game): SparseInput {
  const opp = game.players[1 - player.turnOrder];
  const dense = new Map<number, number>();
  const add = (i: number, v: number) => { if (v) dense.set(i, (dense.get(i) ?? 0) + v); };

  featurize(player, game, 1).forEach((v, i) => add(SCALARS_AT + i, v));

  const zone = (z: (typeof ZONES)[number], cards: readonly Card[]) => {
    const base = CARDS_AT + ZONES.indexOf(z) * CARD_NAMES.length;
    for (const c of cards) {
      const i = CARD_INDEX.get(c.name);
      if (i !== undefined) add(base + i, 0.5);
    }
  };
  const spent = (c: Card) => c instanceof Action && (c.burned || c.metalUsed > 0);
  zone("handReady", player.deck.hand.filter((c) => !spent(c)));
  zone("handSpent", player.deck.hand.filter(spent));
  zone("library", player.deck.cards);
  zone("discard", player.deck.discard);
  zone("allies", player.allies);
  zone("oppHidden", [...opp.deck.hand, ...opp.deck.cards]);
  zone("oppDiscard", opp.deck.discard);
  zone("oppAllies", opp.allies);
  zone("market", game.market.hand);

  for (const m of game.missions) {
    const i = MISSION_INDEX.get(m.name);
    if (i === undefined) continue;
    const at = MISSIONS_AT + i * MISSION_SLOTS;
    const mine = m.playerRanks[player.turnOrder];
    const theirs = m.playerRanks[opp.turnOrder];
    add(at, 1);
    add(at + 1, mine / 12);
    add(at + 2, theirs / 12);
    add(at + 3, mine >= 12 ? 1 : 0);
    add(at + 4, theirs >= 12 ? 1 : 0);
  }

  for (let i = 0; i < 9; i++) {
    add(METALS_AT + i, player.metalTokens[i] / 2);
    add(METALS_AT + 9 + i, player.metalAvailable[i] / 2);
    add(METALS_AT + 18 + i, opp.metalTokens[i] / 2);
  }

  [
    Math.min(opp.curBoxings, 10) / 5,
    opp.atium / 3,
    (opp.handSize - 5) / 2,
    opp.pDamage / 3,
    opp.pMoney / 3,
    opp.burns / 2,
    game.woa ? 1 : 0,
  ].forEach((v, i) => add(EXTRA_AT + i, v));

  return { idx: [...dense.keys()], val: [...dense.values()] };
}

// ── Network: sparse input → ReLU hidden layer → win chance ──

export interface AdvantageNet {
  hidden: number;
  /** [input * hidden + unit] */
  w1: ArrayLike<number>;
  b1: ArrayLike<number>;
  w2: ArrayLike<number>;
  b2: number;
}

export function runNet(net: AdvantageNet, x: SparseInput): number {
  const act = new Float64Array(net.hidden);
  for (let h = 0; h < net.hidden; h++) act[h] = net.b1[h];
  for (let k = 0; k < x.idx.length; k++) {
    const row = x.idx[k] * net.hidden;
    const v = x.val[k];
    for (let h = 0; h < net.hidden; h++) act[h] += net.w1[row + h] * v;
  }
  let z = net.b2;
  for (let h = 0; h < net.hidden; h++) if (act[h] > 0) z += net.w2[h] * act[h];
  return 1 / (1 + Math.exp(-z));
}

/** On disk: w1 as base64 int8 with one scale per hidden unit. */
export interface AdvantageFile {
  layout: string;
  hidden: number;
  w1: string;
  scale: number[];
  b1: number[];
  w2: number[];
  b2: number;
  report?: unknown;
}

export function packNet(net: AdvantageNet): AdvantageFile {
  const { hidden } = net;
  const n = net.w1.length;
  const scale = new Array<number>(hidden).fill(1e-9);
  for (let i = 0; i < n; i++) scale[i % hidden] = Math.max(scale[i % hidden], Math.abs(net.w1[i]) / 127);
  let bytes = "";
  for (let i = 0; i < n; i++) bytes += String.fromCharCode(Math.round(net.w1[i] / scale[i % hidden]) & 0xff);
  return { layout: ADVANTAGE_LAYOUT, hidden, w1: btoa(bytes), scale, b1: Array.from(net.b1), w2: Array.from(net.w2), b2: net.b2 };
}

export function unpackNet(f: AdvantageFile): AdvantageNet | null {
  if (f.layout !== ADVANTAGE_LAYOUT) return null;
  const bytes = atob(f.w1);
  const w1 = new Float32Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) w1[i] = ((bytes.charCodeAt(i) << 24) >> 24) * f.scale[i % f.hidden];
  return { hidden: f.hidden, w1, b1: f.b1, w2: f.w2, b2: f.b2 };
}

let net: AdvantageNet | null | undefined;

/** Win chance (0–1) for the player to move; null if the weights don't fit
 *  this version's cards and missions. */
export function advantage(player: Player, game: Game): number | null {
  if (net === undefined) net = unpackNet(modelJson as AdvantageFile);
  return net && runNet(net, advantageInput(player, game));
}
