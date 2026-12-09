/** Well of Ascension missions. Run: npx tsx src/engine/woaMissionTest.ts */
import { Game } from "./game";
import { createCard, resetCardIds, Ally } from "./card";
import { Twonky } from "./bot";
import type { Player } from "./player";
import { GameSession } from "./session";
import { MISSION_TIERS, WOA_MISSION_NAMES, ALL_MISSION_NAMES } from "./types";
import { Mission } from "./mission";
import type { GameActionInternal } from "./types";

let fails = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (!cond) { fails++; console.log(`FAIL ${name} ${detail}`); } else console.log(`ok   ${name}`);
};
function setup(missionNames: string[]): { game: Game; me: Player; opp: Player } {
  resetCardIds();
  const game = new Game({
    playerFactories: [(d, g, t, n, c) => new Twonky(d, g, t, n, c), (d, g, t, n, c) => new Twonky(d, g, t, n, c)],
    chars: ["Kelsier", "Vin"], seed: 11, woa: true,
  });
  game.missionNames = missionNames;
  game.missions = missionNames.map((n) => new Mission(n, game, MISSION_TIERS[n]));
  return { game, me: game.players[0], opp: game.players[1] };
}
const act = (p: Player, pred: (a: GameActionInternal) => boolean) => {
  const a = p.availableActions(p.game).find(pred);
  if (!a) throw new Error("action not available");
  p.performAction(a, p.game);
};
const has = (p: Player, t: string) => p.availableActions(p.game).some((a) => a.type === t);

check("base pool unchanged (8 base missions)", ALL_MISSION_NAMES.length === 8 && !ALL_MISSION_NAMES.some((n) => WOA_MISSION_NAMES.includes(n)));
{
  let seen = new Set<string>();
  for (let s = 0; s < 200; s++) { resetCardIds(); const g = new Game({ seed: s, woa: true }); g.missionNames.forEach((n) => seen.add(n)); }
  check("all 4 new missions appear in expansion games", WOA_MISSION_NAMES.every((n) => seen.has(n)));
  seen = new Set();
  for (let s = 0; s < 200; s++) { resetCardIds(); const g = new Game({ seed: s }); g.missionNames.forEach((n) => seen.add(n)); }
  check("no new missions in base games", WOA_MISSION_NAMES.every((n) => !seen.has(n)));
}

// Fadrex City tiers + perk
{
  const { game, me } = setup(["Fadrex City", "Canton Of Orthodoxy", "Kredik Shaw"]);
  const m = game.missions[0];
  const bx = me.curBoxings, money = me.curMoney;
  m.progress(0, 4);
  check("Fadrex 4: +2 money, first +1 boxing", me.curMoney === money + 2 && me.curBoxings === bx + 1);
  m.progress(0, 8);
  me.curBoxings = 2;
  check("Fadrex perk action offered at 12", has(me, "mission_fadrex"));
  const t = me.training;
  act(me, (a) => a.type === "mission_fadrex");
  check("Fadrex perk: -2 boxings, +1 training, once per turn", me.curBoxings === 0 + 1 * 0 && me.training === t + 1 && !has(me, "mission_fadrex"),
    `bx=${me.curBoxings} t=${me.training}`);
}

// The Well perk: once per turn discard → draw
{
  const { game, me } = setup(["The Well", "Canton Of Orthodoxy", "Kredik Shaw"]);
  game.missions[0].progress(0, 12);
  check("The Well first-to-top gives atium", me.atium === 2); // tier 6 first A1 + tier 12 first A1
  check("Well perk action offered", has(me, "mission_well"));
  me.discardIn = (choices) => choices.length > 0 ? 0 : -1;
  const disc = me.deck.discard.length;
  act(me, (a) => a.type === "mission_well");
  check("Well perk discards one and is used up", me.deck.discard.length === disc + 1 && !has(me, "mission_well"));
}

// Urteau perk: eliminate when flaring, once per turn
{
  const { game, me } = setup(["Urteau", "Canton Of Orthodoxy", "Kredik Shaw"]);
  game.missions[0].progress(0, 12);
  me.eliminateIn = () => 0;
  me.burns = 0;
  const e0 = me.woa.eliminated;
  act(me, (a) => a.type === "flare_metal" && a.metalIndex === 1);
  act(me, (a) => a.type === "flare_metal" && a.metalIndex === 2);
  check("Urteau: one elimination on the first flare only", me.woa.eliminated === e0 + 1 && me.urteauUsedThisTurn());
}

// Urteau also triggers when an opponent forces you to flare (once per game turn)
{
  const { game, me, opp } = setup(["Urteau", "Canton Of Orthodoxy", "Kredik Shaw"]);
  game.missions[0].progress(1, 12); // opponent holds Urteau
  opp.eliminateIn = () => 0;
  const e0 = opp.woa.eliminated;
  me.forceFlare(opp, 3);
  me.forceFlare(opp, 4);
  check("Urteau on forced flare: defender eliminates once", opp.woa.eliminated === e0 + 1);
  game.turncount += 1;
  me.forceFlare(opp, 5);
  check("...and can use it again next turn", opp.woa.eliminated === e0 + 2);
}


// The Homeland: one-time ally from the market deck
{
  const { game, me } = setup(["The Homeland", "Canton Of Orthodoxy", "Kredik Shaw"]);
  const alliesInDeck = game.market.cards.filter((c) => c instanceof Ally).length;
  const n = me.allies.length;
  game.missions[0].progress(0, 12);
  check("Homeland puts a market-deck ally into play",
    me.allies.length === n + 1 && game.market.cards.filter((c) => c instanceof Ally).length === alliesInDeck - 1);
}

// Human session: perk buttons resolve through the session
{
  resetCardIds();
  const s = new GameSession({ players: [{ kind: "human", name: "Me", character: "Kelsier" }, { kind: "bot_twonky", name: "Bot", character: "Vin" }], firstPlayer: 0, seed: 4, woa: true });
  const g = s.game;
  g.missionNames = ["The Well", "Canton Of Orthodoxy", "Kredik Shaw"];
  g.missions = g.missionNames.map((n) => new Mission(n, g, MISSION_TIERS[n]));
  g.missions[0].playerRanks[0] = 12;
  const st = s.getState(0) as unknown as { availableActions: { index: number; code: number }[]; players: { missionPerks?: unknown[] }[] };
  const well = st.availableActions.find((a) => a.code === 19);
  check("human sees The Well perk (code 19) + missionPerks", !!well && (st.players[0].missionPerks?.length ?? 0) === 1);
  const r = s.playAction(0, well!.index) as unknown as { prompt?: { type: string } };
  check("The Well prompts a discard", r.prompt?.type === "discard");
}
void createCard;
console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
