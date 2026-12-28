/** Deterministic checks for Well of Ascension card mechanics.
 *  Run: npx tsx src/engine/woaCardTest.ts */

import { Game } from "./game";
import { createCard, resetCardIds, Action, Ally, Item } from "./card";
import { Twonky } from "./bot";
import type { Player } from "./player";
import { WOA_DECK } from "./data/woaDeck";
import { MARKET_DECK } from "./data/marketDeck";
import { restoreGame, snapshotGame } from "./gameSnapshot";
import type { GameActionInternal } from "./types";

let fails = 0;
function check(name: string, cond: boolean, detail = "") {
  if (!cond) { fails++; console.log(`FAIL ${name} ${detail}`); }
  else console.log(`ok   ${name}`);
}

function setup(): { game: Game; me: Player; opp: Player } {
  resetCardIds();
  const game = new Game({
    playerFactories: [(d, g, t, n, c) => new Twonky(d, g, t, n, c), (d, g, t, n, c) => new Twonky(d, g, t, n, c)],
    chars: ["Kelsier", "Vin"], seed: 42, woa: true,
  });
  const me = game.players[0];
  me.curMoney = 0; me.curDamage = 0; me.curMission = 0;
  return { game, me, opp: game.players[1] };
}

function give(p: Player, name: string) {
  const def = WOA_DECK.find((d) => d.name === name)!;
  const c = createCard(def);
  p.deck.hand.push(c);
  return c;
}

function act(p: Player, pred: (a: GameActionInternal) => boolean) {
  const a = p.availableActions(p.game).find(pred);
  if (!a) throw new Error("action not available");
  p.performAction(a, p.game);
}
const useMetal = (c: Action) => (a: GameActionInternal) => a.type === "use_metal" && a.card === c;

// Market composition
{
  const { game } = setup();
  const all = [...game.market.hand, ...game.market.cards];
  check("market has 37 expansion cards", all.filter((c) => c.def.expansion === "woa").length === 37);
  check("4 Duralumin / 2 Supply Cache / 2 Atium Bead",
    all.filter((c) => c.name === "Duralumin").length === 4 &&
    all.filter((c) => c.name === "Supply Cache").length === 2 &&
    all.filter((c) => c.name === "Atium Bead").length === 2);
  resetCardIds();
  const base = new Game({ seed: 42 });
  check("expansion off → no expansion cards",
    [...base.market.hand, ...base.market.cards].every((c) => !c.def.expansion));
}

// Barrage: coinshot 2 then coinshot 1
{
  const { me } = setup();
  const c = give(me, "Barrage") as Action;
  me.curBoxings = 3; me.metalAvailable[7] = 2;
  act(me, useMetal(c)); act(me, useMetal(c));
  check("Barrage coinshot 2+1", me.curDamage === 9 && me.curBoxings === 0 && me.woa.coinshotSpent === 3,
    `dmg=${me.curDamage} bx=${me.curBoxings}`);
}

// Reinforced Shot: ability 2 needs pewter, not steel
{
  const { me } = setup();
  const c = give(me, "Reinforced Shot") as Action;
  me.curBoxings = 2; me.metalAvailable[7] = 2;
  act(me, useMetal(c));
  const second = me.availableActions(me.game).some(useMetal(c));
  check("Reinforced Shot ability 2 blocked without pewter", !second);
  me.metalAvailable[0] = 1;
  act(me, useMetal(c));
  check("Reinforced Shot +pewter bonus", me.curDamage === 6 + 4, `dmg=${me.curDamage}`);
}

// Pewter Drag: heal then damage = healing gained
{
  const { me } = setup();
  const c = give(me, "Pewter Drag") as Action;
  me.metalAvailable[0] = 2;
  act(me, useMetal(c)); act(me, useMetal(c));
  check("Pewter Drag heal→damage", me.curDamage === 2 && me.woa.healed === 2);
}

// Convince: next acquired card goes on top of deck (bot opts in)
{
  const { me, game } = setup();
  const c = give(me, "Convince") as Action;
  me.metalAvailable[4] = 1;
  act(me, useMetal(c));
  me.curMoney = 20;
  const target = game.market.hand[0];
  act(me, (a) => a.type === "buy" && a.card === target);
  check("Convince top-decks next buy", me.deck.cards[0] === target && me.curMoney === 20 - target.cost);
}

// Atium Duel: reveal + eliminate 3 market cards
{
  const { me, game } = setup();
  const c = give(me, "Atium Duel") as Action;
  me.metalAvailable[8] = 1;
  const before = game.market.cards.length;
  act(me, useMetal(c));
  check("Atium Duel eliminates top 3 of market deck",
    game.market.cards.length === before - 3 && game.market.discard.length >= 3 && me.woa.duelCardIds.length === 3);
}

// Research: savant double on burn
{
  const { me } = setup();
  const r = give(me, "Research") as Action;
  const t = give(me, "Pewter Drag") as Action; // burn: D 2
  me.metalAvailable[3] = 1;
  act(me, useMetal(r));
  act(me, (a) => a.type === "burn_card" && a.card === t);
  check("Research doubles burn effects", me.curDamage === 4 && me.curMission === 2, `dmg=${me.curDamage}`);
}

// Duralumin + Koloss flare
{
  const { me, game } = setup();
  const k = createCard(WOA_DECK.find((d) => d.name === "Koloss")!) as Ally;
  me.allies.push(k);
  me.woa.duralumin = true;
  me.burns = 0; // force flare instead of burn
  const hand = me.deck.hand.length;
  act(me, (a) => a.type === "flare_metal" && a.metalIndex === 0);
  check("Duralumin flare = 2 copies", me.metalAvailable[0] === 2);
  check("Koloss draws on pewter flare", me.deck.hand.length === hand + 1);
  void game;
}

// Duralumin: flares offered while burn slots remain (alongside burns)
{
  const { me } = setup();
  me.burns = 2;
  const flares = () => me.availableActions(me.game).filter((a) => a.type === "flare_metal").length;
  const before = flares();
  me.woa.duralumin = true;
  const acts = me.availableActions(me.game);
  check("no early flares without Duralumin", before === 0, `flares=${before}`);
  check("Duralumin: burn AND flare offered per unused token",
    acts.some((a) => a.type === "burn_metal" && a.metalIndex === 3) && acts.some((a) => a.type === "flare_metal" && a.metalIndex === 3));
  act(me, (a) => a.type === "flare_metal" && a.metalIndex === 3);
  check("early flare: 2 copies, burn slot untouched",
    me.metalAvailable[3] === 2 && me.metalTokens[3] === 4 && me.availableActions(me.game).some((a) => a.type === "burn_metal"));
}

// Items: Atium Bead eliminates itself; play_item offered
{
  const { me, game } = setup();
  const bead = give(me, "Atium Bead") as Item;
  act(me, (a) => a.type === "play_item" && a.card === bead);
  check("Atium Bead: +1 atium, eliminated", me.atium === 1 && game.market.discard.includes(bead) && !me.deck.hand.includes(bead));
}

// Scheme +Bronze: opponent forced to flare same metal
{
  const { me, opp } = setup();
  const c = give(me, "Scheme") as Action;
  me.metalAvailable[2] = 2;
  act(me, useMetal(c)); act(me, useMetal(c));
  const flared = [0, 1, 2, 3, 4, 5, 6, 7].find((m) => me.metalTokens[m] === 4);
  check("Scheme flares a metal for both", flared !== undefined && opp.metalTokens[flared] === 2);
}

// King blocks opponent ally abilities unless burning zinc/copper
{
  const { me, opp } = setup();
  opp.allies.push(createCard(WOA_DECK.find((d) => d.name === "King")!) as Ally);
  const h = createCard(WOA_DECK.find((d) => d.name === "Hostage")!) as Ally;
  me.allies.push(h); me.metalBurned[7] = 1; me.curBoxings = 1;
  const blocked = !me.availableActions(me.game).some((a) => a.type === "ally_ability_1");
  me.metalBurned[4] = 1;
  const unblocked = me.availableActions(me.game).some((a) => a.type === "ally_ability_1");
  check("King lock", blocked && unblocked);
}

// Bodyguard: 2 boxings bought → +1
{
  const { me } = setup();
  me.allies.push(createCard(WOA_DECK.find((d) => d.name === "Bodyguard")!) as Ally);
  me.curMoney = 4; me.curBoxings = 0;
  act(me, (a) => a.type === "buy_boxing"); act(me, (a) => a.type === "buy_boxing");
  check("Bodyguard extra boxing", me.curBoxings === 3);
}

// Intrude React gating + side effects
{
  const { me, opp } = setup();
  const intrude = give(opp, "Intrude") as Action;
  check("Intrude is a sense card while tin unused", opp.isSenseCard(intrude));
  opp.senseCheckIn = () => true;
  const hand = opp.deck.hand.length;
  const blocked = opp.senseCheck();
  check("Intrude react: -2 mission, tin flared, drew 1",
    blocked === 2 && opp.metalTokens[1] === 2 && opp.deck.hand.length === hand, // -1 Intrude +1 draw
    `blocked=${blocked} tin=${opp.metalTokens[1]}`);
  const intrude2 = give(opp, "Intrude") as Action;
  check("Intrude unusable once tin is spent", !opp.isSenseCard(intrude2));
  void me;
}

// Snatch: ability 2 metal is tin; serialized nextMetal follows
{
  const { me } = setup();
  const c = give(me, "Snatch") as Action;
  const first = c.nextMetal;
  c.metalUsed = 1;
  const second: number = c.nextMetal;
  check("Snatch nextMetal iron→tin", first === 6 && second === 1);
}

// End of turn resets per-turn expansion state
{
  const { me } = setup();
  me.woa.duralumin = true; me.woa.coinshotSpent = 3;
  act(me, (a) => a.type === "end_actions");
  check("end_actions resets woa turn state", !me.woa.duralumin && me.woa.coinshotSpent === 0);
}

// Koloss draws on a forced off-turn pewter flare (into next-turn hand)
{
  const { me, opp } = setup();
  opp.allies.push(createCard(WOA_DECK.find((d) => d.name === "Koloss")!) as Ally);
  opp.metalTokens[0] = 0;
  const hand = opp.deck.hand.length;
  me.forceFlare(opp, 0);
  check("Koloss draws on forced pewter flare", opp.metalTokens[0] === 2 && opp.deck.hand.length === hand + 1);
}

// Buy + Eliminate works on Item cards
{
  const { me, game } = setup();
  const bead = createCard(WOA_DECK.find((d) => d.name === "Atium Bead")!) as Item;
  game.market.hand.push(bead);
  me.training = 8; me.curMoney = 10;
  act(me, (a) => a.type === "buy_eliminate" && a.card === bead);
  check("Buy + Eliminate an Item resolves its effect", me.atium === 1 && game.market.discard.includes(bead) && !me.deck.discard.includes(bead));
}

// Buy + Eliminate counts toward Lead's "cards eliminated this turn"
{
  const { me, game } = setup();
  const bead = createCard(WOA_DECK.find((d) => d.name === "Atium Bead")!) as Item;
  game.market.hand.push(bead);
  me.training = 8; me.curMoney = 10;
  const e0 = me.woa.eliminated;
  act(me, (a) => a.type === "buy_eliminate" && a.card === bead);
  check("Buy + Eliminate counts as an elimination this turn", me.woa.eliminated === e0 + 1, `${me.woa.eliminated}`);
  const m0 = me.curMission;
  me.resolve("elimToMi", "1");
  check("Lead ability 2 includes the buy-eliminated card", me.curMission - m0 >= 1);
}

// Discard effects may take an ally that came into play this turn, unused
{
  const { me } = setup();
  const oldAlly = createCard(WOA_DECK.find((d) => d.name === "Hostage")!) as Ally;
  me.allies.push(oldAlly);
  me.woa.alliesAtLastTurnEnd = [oldAlly.id];
  const fresh = createCard(WOA_DECK.find((d) => d.name === "King")!) as Ally;
  const used = createCard(WOA_DECK.find((d) => d.name === "Koloss")!) as Ally;
  me.allies.push(fresh, used);
  me.metalBurned[used.metal] = 1;
  act(me, (a) => a.type === "ally_ability_1" && a.card === used);
  const opts = me.discardOptions();
  check("fresh unused ally is a discard option; old / used allies aren't",
    opts.includes(fresh) && !opts.includes(oldAlly) && !opts.includes(used));
  me.discardChosen(fresh);
  check("discarding it leaves play into the discard pile", !me.allies.includes(fresh) && me.deck.discard.includes(fresh));
  act(me, (a) => a.type === "end_actions");
  check("end of turn records allies in play", me.woa.alliesAtLastTurnEnd.includes(used.id));
}

// An ally whose ability anything used this turn can't be discarded from play
{
  const ally = (p: Player, name: string) => {
    const c = createCard([...WOA_DECK, ...MARKET_DECK].find((d) => d.name === name)!) as Ally;
    p.allies.push(c);
    return c;
  };
  {
    const { me } = setup();
    const target = ally(me, "Koloss"), other = ally(me, "Hostage");
    me.pickCardIn = (_kind, cards) => cards.indexOf(target);
    me.resolve("useAnyAlly", "0");
    check("Incite Anarchy target can't be discarded", !me.discardOptions().includes(target) && me.discardOptions().includes(other));
    const snap = snapshotGame(me.game);
    me.woa.usedAllyIds = [];
    restoreGame(me.game, snap);
    check("...and undo/restore keeps that", !me.discardOptions().includes(target));
    me.removeAllyFromPlay(target);
    me.allies.push(target);
    check("an ally that left play and came back is unused", me.discardOptions().includes(target));
  }
  {
    const { me } = setup();
    const target = ally(me, "Koloss"), other = ally(me, "Hostage");
    me.riotIn = () => target;
    me.resolve("riot", "1");
    check("Rioted ally can't be discarded", !me.discardOptions().includes(target) && me.discardOptions().includes(other));
  }
  {
    const { me } = setup();
    const seeker = ally(me, "Seeker");
    me.metalBurned[seeker.metal] = 1;
    let during: boolean | null = null;
    me.seekIn = () => { during = me.discardOptions().includes(seeker); return [-1, -1]; };
    act(me, (a) => a.type === "ally_ability_1" && a.card === seeker);
    check("an ally can't be discarded by its own ability", during === false, String(during));
  }
  {
    const { me, opp } = setup();
    const target = ally(opp, "Koloss"), mine = ally(me, "Hostage");
    me.pickCardIn = (_kind, cards) => cards.indexOf(target);
    me.resolve("useAnyAlly", "0");
    check("using an opponent's ally leaves mine discardable", me.discardOptions().includes(mine));
  }
  // Ongoing effects count as use once they trigger
  {
    const { me } = setup();
    const koloss = ally(me, "Koloss");
    me.flareToken(1);
    check("Koloss stays discardable when another metal is flared", me.discardOptions().includes(koloss));
    me.flareToken(0);
    check("Koloss that drew on a Pewter flare can't be discarded", !me.discardOptions().includes(koloss));
  }
  {
    const { me } = setup();
    const old = ally(me, "Koloss");
    me.woa.alliesAtLastTurnEnd = [old.id];
    const fresh = ally(me, "Koloss");
    me.flareToken(0);
    check("with two Koloss, the older one takes the trigger", me.discardOptions().includes(fresh));
  }
  {
    const { me } = setup();
    const guard = ally(me, "Bodyguard");
    me.curMoney = 4;
    act(me, (a) => a.type === "buy_boxing");
    const early = me.discardOptions().includes(guard);
    act(me, (a) => a.type === "buy_boxing");
    check("Bodyguard can't be discarded once it pays", early && !me.discardOptions().includes(guard));
  }
  {
    const { me } = setup();
    const disciple = ally(me, "Disciple");
    me.metalPickIn = () => -1;
    me.flareToken(1);
    const early = me.discardOptions().includes(disciple);
    me.metalPickIn = () => 4;
    me.flareToken(2);
    check("Disciple can't be discarded once it converts a flare", early && !me.discardOptions().includes(disciple));
  }
  {
    const { me } = setup();
    const noble = ally(me, "Noble");
    noble.play(me);
    act(me, (a) => a.type === "burn_metal" && a.metalIndex === 1);
    const early = me.discardOptions().includes(noble);
    act(me, (a) => a.type === "burn_metal" && a.metalIndex === 2);
    check("Noble can't be discarded once its extra burn is spent", early && !me.discardOptions().includes(noble));
  }
}

// Seek can pick a metal-less Item (its effect is its top ability)
{
  const { me, game } = setup();
  const gold = createCard(WOA_DECK.find((d) => d.name === "Gold")!) as Item;
  game.market.hand.push(gold);
  me.seekIn = (_t, _s, choices) => [choices.indexOf(gold), -1];
  const m0 = me.curMoney;
  const sought = me.seek(-5); // Seeker
  check("Seeker can seek an Item", sought === gold && me.curMoney === m0 + 3 && game.market.hand.includes(gold));
  const seeker = createCard({ cardType: 3, name: "Seeker", cost: 5, metal: 2, health: 4,
    ability1Effect: "seek", ability1Amount: "-5", ability2Effect: "special16", ability2Amount: "0" }) as Ally;
  seeker.soughtCardId = gold.id;
  me.resolveSeekerAbility2(seeker);
  check("Seeker ability 2 replays the sought Item", me.curMoney === m0 + 6);
}

// Duralumin "put this card on top of your deck" follows the card
{
  const dura = () => createCard(WOA_DECK.find((d) => d.name === "Duralumin")!) as Item;
  // Seek it from the market → onto my deck, market refills
  {
    const { me, game } = setup();
    const d = dura(); game.market.hand.push(d);
    const n = game.market.hand.length;
    me.chooseIn = () => 0; // topdeckSelf
    me.seekIn = (_t, _s, choices) => [choices.indexOf(d), -1];
    me.seek(5);
    check("seeking Duralumin can top-deck it", me.deck.cards[0] === d && !game.market.hand.includes(d) && game.market.hand.length === n);
  }
  // Confrontation from the eliminated pile → onto my deck
  {
    const { me, game } = setup();
    const d = dura(); game.market.discard.push(d);
    me.chooseIn = () => 0;
    me.confrontationIn = (choices) => choices.indexOf(d);
    me.special12();
    check("Confrontation can top-deck Duralumin from the eliminated pile", me.deck.cards[0] === d && !game.market.discard.includes(d));
  }
  // Buy + Eliminate → stays eliminated
  {
    const { me, game } = setup();
    const d = dura(); game.market.hand.push(d);
    me.chooseIn = () => 0;
    me.training = 8; me.curMoney = 10;
    act(me, (a) => a.type === "buy_eliminate" && a.card === d);
    check("Buy + Eliminate Duralumin stays eliminated", game.market.discard.includes(d) && me.deck.cards[0] !== d);
  }
}

// Atium Bead / Supply Cache used from the eliminated pile: effect applies, card stays eliminated
{
  const { me, game } = setup();
  const bead = createCard(WOA_DECK.find((d) => d.name === "Atium Bead")!) as Item;
  const cache = createCard(WOA_DECK.find((d) => d.name === "Supply Cache")!) as Item;
  game.market.discard.push(bead, cache);
  me.confrontationIn = (choices) => choices.indexOf(bead);
  me.special12();
  me.metalTokens[3] = 2; me.metalTokens[5] = 2;
  me.confirmIn = () => true; // would eliminate if it were offered
  me.confrontationIn = (choices) => choices.indexOf(cache);
  me.special12();
  check("Atium Bead from eliminated pile: +1 atium, stays eliminated", me.atium === 1 && game.market.discard.includes(bead));
  check("Supply Cache from eliminated pile: refreshes, stays eliminated",
    me.metalTokens[3] === 0 && me.metalTokens[5] === 0 && game.market.discard.includes(cache));
}

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
