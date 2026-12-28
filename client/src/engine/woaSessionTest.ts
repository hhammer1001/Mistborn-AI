/** Drives GameSession as a human to check that Well of Ascension prompts
 *  round-trip through the snapshot/replay prompt mechanism.
 *  Run: npx tsx src/engine/woaSessionTest.ts */

import { GameSession, BACK_TO_TURN } from "./session";
import { createCard, resetCardIds, type Action } from "./card";
import { WOA_DECK } from "./data/woaDeck";
import { MARKET_DECK } from "./data/marketDeck";
import type { Ally } from "./card";
import { Mission } from "./mission";
import { MISSION_TIERS } from "./types";

let fails = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (!cond) { fails++; console.log(`FAIL ${name} ${detail}`); } else console.log(`ok   ${name}`);
};

type Prompt = { type: string; options: { index: number; name?: string }[]; context: string };
type State = { availableActions: { index: number; type: string; cardId?: number }[]; prompt?: Prompt; phase: string };

function newSession() {
  resetCardIds();
  const s = new GameSession({
    players: [
      { kind: "human", name: "Me", character: "Kelsier" },
      { kind: "bot_twonky", name: "Bot", character: "Vin" },
    ],
    firstPlayer: 0, seed: 7, woa: true,
  });
  return s;
}
const me = (s: GameSession) => s.players[0];
function give(s: GameSession, name: string) {
  const c = createCard(WOA_DECK.find((d) => d.name === name)!);
  me(s).deck.hand.push(c);
  return c;
}
function state(s: GameSession): State { return s.getState(0) as unknown as State; }
function play(s: GameSession, type: string, cardId?: number): State {
  const a = state(s).availableActions.find((x) => x.type === type && (cardId === undefined || x.cardId === cardId));
  if (!a) throw new Error(`no ${type} action`);
  return s.playAction(0, a.index) as unknown as State;
}
const respond = (s: GameSession, p: Prompt, v: number) => s.respondToPrompt(0, p.type, v) as unknown as State;

// Traverse: discard 2 cards one prompt at a time, then stop → +2 boxings
{
  const s = newSession();
  const t = give(s, "Traverse") as Action;
  me(s).metalAvailable[6] = 1;
  const bx0 = me(s).curBoxings;
  let st = play(s, "use_metal", t.id);
  check("Traverse prompts for a discard", st.prompt?.type === "traverse_discard", JSON.stringify(st.prompt?.type));
  st = respond(s, st.prompt!, 0);
  check("Traverse asks again after first discard", st.prompt?.type === "traverse_discard");
  st = respond(s, st.prompt!, 0);
  st = respond(s, st.prompt!, -1);
  check("Traverse resolved: +2 boxings", !st.prompt && me(s).curBoxings === bx0 + 2, `bx=${me(s).curBoxings}`);
}

// Coinshot amount prompt (Barrage) — choose 1 of 2
{
  const s = newSession();
  const b = give(s, "Barrage") as Action;
  me(s).metalAvailable[7] = 1; me(s).curBoxings = 2;
  let st = play(s, "use_metal", b.id);
  check("Barrage asks coinshot amount", st.prompt?.type === "coinshot");
  st = respond(s, st.prompt!, 1);
  check("Coinshot paid 1 → 3 damage", me(s).curDamage === 3 && me(s).curBoxings === 1);
}

// Item: Gold → choose prompt, money 3
{
  const s = newSession();
  const g = give(s, "Gold");
  const m0 = me(s).curMoney;
  let st = play(s, "play_item", g.id);
  check("Gold asks choose", st.prompt?.type === "choose");
  st = respond(s, st.prompt!, 0);
  check("Gold: +3 money, card discarded", me(s).curMoney === m0 + 3 && me(s).deck.discard.includes(g));
}

// Electrum: discard none, then order the top cards
{
  const s = newSession();
  const e = give(s, "Electrum");
  const top = me(s).deck.cards.slice(0, 5).map((c) => c.id);
  let st = play(s, "play_item", e.id);
  check("Electrum asks discard", st.prompt?.type === "electrum_discard");
  st = respond(s, st.prompt!, -1);
  let guard = 0;
  while (st.prompt?.type === "electrum_order" && guard++ < 10) {
    st = respond(s, st.prompt!, st.prompt!.options.length - 1); // pick last each time → reverses
  }
  const after = me(s).deck.cards.slice(0, top.length).map((c) => c.id);
  check("Electrum reordered top cards", after.join() === [...top].reverse().join(), `${after} vs ${top}`);
}

// Supply Cache: yes/no prompt on self-elimination
{
  const s = newSession();
  const c = give(s, "Supply Cache");
  me(s).metalTokens[3] = 2; me(s).metalTokens[5] = 2;
  let st = play(s, "play_item", c.id);
  let guard = 0;
  while (st.prompt && st.prompt.type === "refresh" && guard++ < 4) st = respond(s, st.prompt, st.prompt.options[0].index);
  check("Supply Cache asks to eliminate itself", st.prompt?.type === "supply_cache_elim");
  st = respond(s, st.prompt!, 1);
  check("Supply Cache refreshed & eliminated",
    me(s).metalTokens[3] === 0 && me(s).metalTokens[5] === 0 && s.game.market.discard.includes(c));
}

// Human end of turn resets per-turn expansion state (session path)
{
  const s = newSession();
  me(s).woa.duralumin = true;
  const st = play(s, "end_actions");
  if (st.phase === "damage") s.assignDamage(0, -1);
  check("human end of turn resets woa state", me(s).woa.duralumin === false);
}

// Canton Of Orthodoxy tier reached first: one "eliminate up to 2" prompt;
// skipping the first pick ends it.
{
  const s = newSession();
  const m = new Mission("Canton Of Orthodoxy", s.game, MISSION_TIERS["Canton Of Orthodoxy"]);
  s.game.missions[0] = m;
  m.playerRanks[0] = 4;
  me(s).curMission = 1;
  const a = state(s).availableActions.find((x) => x.type === "advance_mission")!;
  let r = s.playAction(0, a.index) as unknown as State;
  check("Canton first: one prompt for up to 2", r.prompt?.type === "eliminate" && /up to 2/.test(r.prompt.context), r.prompt?.context);
  const n0 = s.game.market.discard.length;
  r = respond(s, r.prompt!, -1);
  check("skipping ends the elimination", !r.prompt && s.game.market.discard.length === n0, JSON.stringify(r.prompt?.type));
}
{
  const s = newSession();
  const m = new Mission("Canton Of Orthodoxy", s.game, MISSION_TIERS["Canton Of Orthodoxy"]);
  s.game.missions[0] = m;
  m.playerRanks[0] = 4;
  me(s).curMission = 1;
  const a = state(s).availableActions.find((x) => x.type === "advance_mission")!;
  let r = s.playAction(0, a.index) as unknown as State;
  r = respond(s, r.prompt!, r.prompt!.options[0].index);
  check("after one pick, asks for the second", r.prompt?.type === "eliminate" && !/up to/.test(r.prompt.context), r.prompt?.context);
  r = respond(s, r.prompt!, r.prompt!.options[0].index);
  check("two cards eliminated, then done", !r.prompt && me(s).woa.eliminated === 2);
}

// Skaa Caverns tier reached first: the tier + first-place refreshes run as
// one "1 of 2" / "2 of 2" sequence.
{
  const s = newSession();
  const m = new Mission("Skaa Caverns", s.game, MISSION_TIERS["Skaa Caverns"]);
  s.game.missions[0] = m;
  m.playerRanks[0] = 4;
  me(s).curMission = 1;
  me(s).metalTokens[1] = 2; me(s).metalTokens[3] = 2; me(s).metalTokens[5] = 2;
  const a = state(s).availableActions.find((x) => x.type === "advance_mission")!;
  let r = s.playAction(0, a.index) as unknown as State;
  check("Skaa first: refresh 1 of 2", r.prompt?.type === "refresh" && /1 of 2/.test(r.prompt.context), r.prompt?.context);
  r = respond(s, r.prompt!, r.prompt!.options[0].index);
  check("then refresh 2 of 2", r.prompt?.type === "refresh" && /2 of 2/.test(r.prompt.context), r.prompt?.context);
  r = respond(s, r.prompt!, r.prompt!.options[0].index);
  check("two metals refreshed", !r.prompt && me(s).metalTokens.filter((v) => v === 2).length === 1);
}

// Two atium burned this turn: the atium slot counts them, and must not be
// offered (or taken) as a flared metal.
{
  const s = newSession();
  const m = new Mission("Skaa Caverns", s.game, MISSION_TIERS["Skaa Caverns"]);
  s.game.missions[0] = m;
  m.playerRanks[0] = 4;
  me(s).curMission = 1;
  me(s).metalTokens[3] = 2; me(s).metalTokens[4] = 2; me(s).metalTokens[8] = 2;
  const a = state(s).availableActions.find((x) => x.type === "advance_mission")!;
  let r = s.playAction(0, a.index) as unknown as State;
  const offered = r.prompt?.options.map((o) => o.index).join();
  check("atium isn't offered as a metal to refresh", offered === "3,4", offered);
  while (r.prompt?.type === "refresh") r = respond(s, r.prompt, r.prompt.options[0].index);
  check("refreshing leaves the atium count alone",
    me(s).metalTokens[8] === 2 && me(s).metalTokens[3] === 0 && me(s).metalTokens[4] === 0, me(s).metalTokens.join());
}

// The bots pick their own refresh; same rule.
for (const kind of ["bot_twonky", "bot_squash", "bot_squashV2", "bot_zoom", "bot_hulk", "bot_anvil", "bot_synergy", "bot_random"] as const) {
  const s = new GameSession({
    players: [{ kind: "human", name: "Me", character: "Kelsier" }, { kind, name: "Bot", character: "Vin" }],
    firstPlayer: 0, seed: 7, woa: true,
  });
  const bot = s.players[1];
  bot.metalTokens[8] = 2;
  bot.refresh(1);
  bot.metalTokens[5] = 2;
  bot.refresh(2);
  check(`${kind}: refresh leaves burned atium alone`, bot.metalTokens[8] === 2 && bot.metalTokens[5] === 0, bot.metalTokens.join());
}

// Multi-pick: Canton's "up to 2" answered with both cards at once
{
  const s = newSession();
  const m = new Mission("Canton Of Orthodoxy", s.game, MISSION_TIERS["Canton Of Orthodoxy"]);
  s.game.missions[0] = m;
  m.playerRanks[0] = 4;
  me(s).curMission = 1;
  const a = state(s).availableActions.find((x) => x.type === "advance_mission")!;
  let r = s.playAction(0, a.index) as unknown as State & { prompt?: Prompt & { multi?: { max: number } } };
  check("eliminate prompt is multi-pick, max 2", r.prompt?.multi?.max === 2, JSON.stringify(r.prompt?.multi));
  const ids = r.prompt!.options.filter((o) => o.index >= 0).slice(0, 2).map((o) => (o as { cardId?: number }).cardId!);
  r = s.respondToPrompt(0, "eliminate", ids) as unknown as State;
  const trash = s.game.market.discard.map((c) => c.id);
  check("both picked cards eliminated in one answer", !r.prompt && ids.every((id) => trash.includes(id)));
}
// Multi-pick with one card picked of two: the rest is skipped
{
  const s = newSession();
  const m = new Mission("Canton Of Orthodoxy", s.game, MISSION_TIERS["Canton Of Orthodoxy"]);
  s.game.missions[0] = m;
  m.playerRanks[0] = 4;
  me(s).curMission = 1;
  const a = state(s).availableActions.find((x) => x.type === "advance_mission")!;
  let r = s.playAction(0, a.index) as unknown as State;
  const id = (r.prompt!.options[0] as { cardId?: number }).cardId!;
  r = s.respondToPrompt(0, "eliminate", [id]) as unknown as State;
  check("one of two picked: done, one eliminated", !r.prompt && me(s).woa.eliminated === 1);
}
// Traverse: discard two in one answer
{
  const s = newSession();
  const t = give(s, "Traverse") as Action;
  me(s).metalAvailable[6] = 1;
  const bx0 = me(s).curBoxings;
  let st = play(s, "use_metal", t.id) as State & { prompt?: Prompt & { multi?: { max: number } } };
  check("Traverse prompt is multi-pick", (st.prompt?.multi?.max ?? 0) > 1);
  const ids = st.prompt!.options.filter((o) => o.index >= 0).slice(0, 2).map((o) => (o as { cardId?: number }).cardId!);
  st = s.respondToPrompt(0, "traverse_discard", ids) as unknown as State;
  check("Traverse multi: +2 boxings", !st.prompt && me(s).curBoxings === bx0 + 2, `bx=${me(s).curBoxings}`);
}
// Damage phase: back to the turn restores it
{
  const s = newSession();
  me(s).curDamage = 3; me(s).curMoney = 5;
  const hand = me(s).deck.hand.map((c) => c.id).join();
  let st = play(s, "end_actions") as State & { canReturnToTurn?: boolean };
  check("damage phase offers back to turn", st.phase === "damage" && st.canReturnToTurn === true, st.phase);
  st = s.assignDamage(0, BACK_TO_TURN) as unknown as State;
  check("back to turn: actions phase, money/damage/hand restored",
    st.phase === "actions" && me(s).curMoney === 5 && me(s).curDamage === 3 &&
    me(s).deck.hand.map((c) => c.id).join() === hand, st.phase);
  st = play(s, "end_actions");
  s.assignDamage(0, -1);
  check("ending again works", me(s).curDamage === 0 || s.phase !== "damage");
}

// Eliminate can take an ally in play; its ongoing effect is undone.
{
  const s = newSession();
  const noble = createCard(MARKET_DECK.find((d) => d.name === "Noble")!) as Ally;
  me(s).allies.push(noble);
  me(s).extraBurn(1); // Noble's on-play effect
  const burnsBefore = me(s).burns;
  const dec = createCard(MARKET_DECK.find((d) => d.name === "Deceive")!);
  me(s).deck.hand.push(dec);
  me(s).metalAvailable[5] = 1;
  const st = play(s, "use_metal", dec.id);
  const opts = (st.prompt?.options ?? []) as { index: number; cardId?: number; source?: string }[];
  const opt = opts.find((o) => o.cardId === noble.id);
  check("eliminate prompt lists the ally in play", st.prompt?.type === "eliminate" && opt?.source === "in play", JSON.stringify(st.prompt?.options));
  s.respondToPrompt(0, "eliminate", [noble.id]);
  check("ally eliminated: out of play, in the trash, burn bonus removed",
    !me(s).allies.includes(noble) && s.game.market.discard.includes(noble)
    && !me(s).deck.discard.includes(noble) && me(s).burns === burnsBefore - 1);
}

// Tripwire: leaving a prompt without answering it is recorded; answering isn't.
{
  const s = newSession();
  const wat = give(s, "Without a Trace");
  me(s).metalAvailable[3] = 1;
  const st = play(s, "use_metal", wat.id);
  respond(s, st.prompt!, 0); // answered normally → no diagnostic
  const diag = () => s.getActionLog().filter((e) => e.type === "diagnostic");
  check("answering a prompt leaves no diagnostic", diag().length === 0);
  check("still awaiting the discard prompt", s.phase === "awaiting_prompt");
  s.phase = "actions"; // simulate whatever dropped the prompt live
  check("dropping a prompt records a diagnostic", diag().length === 1
    && diag()[0].args.kind === "prompt_left_unanswered" && diag()[0].args.promptType === "discard", JSON.stringify(diag()));
}

// Without a Trace: both discards are picked before anything is drawn.
{
  const s = newSession();
  const wat = give(s, "Without a Trace");
  me(s).metalAvailable[3] = 1;
  let st = play(s, "use_metal", wat.id) as State & { prompt?: Prompt & { multi?: { max: number } } };
  st = respond(s, st.prompt!, 0) as typeof st; // discard 2, draw 2
  const p = st.prompt!;
  check("Without a Trace asks for up to 2 discards at once", p.type === "discard" && p.multi?.max === 2, JSON.stringify(p.multi));
  const ids = p.options.filter((o) => o.index >= 0).slice(0, 2).map((o) => (o as { cardId?: number }).cardId!);
  const handBefore = me(s).deck.hand.length;
  s.respondToPrompt(0, "discard", ids);
  check("both picks discarded, then 2 drawn", !me(s).deck.hand.some((c) => ids.includes(c.id))
    && me(s).deck.discard.filter((c) => ids.includes(c.id)).length === 2 && me(s).deck.hand.length <= handBefore,
    JSON.stringify(me(s).deck.hand.map((c) => c.name)));
}

 // Atium Duel: the played-card log entry carries the three resolved cards.
{
  const s = newSession();
  const duel = give(s, "Atium Duel");
  const top3 = s.game.market.cards.slice(0, 3).filter((c) => c.name !== "Atium Duel").map((c) => c.name);
  me(s).metalAvailable[8] = 1;
  let st = play(s, "use_metal", duel.id);
  for (let i = 0; i < 20 && st.prompt; i++) {
    const p = st.prompt;
    const opt = p.options.find((o) => o.index === -1) ?? p.options.find((o) => o.index === 0) ?? p.options[0];
    st = respond(s, p, opt.index);
  }
  const log = (s.getState(0) as unknown as { playerLog: { text: string; card?: { name: string }; resolvedCards?: { name: string }[] }[] }).playerLog;
  const entry = log.find((e) => e.card?.name === "Atium Duel" && e.resolvedCards);
  check("Atium Duel log entry lists resolved cards",
    !!entry && JSON.stringify(entry.resolvedCards!.map((c) => c.name)) === JSON.stringify(top3),
    JSON.stringify({ top3, got: entry?.resolvedCards?.map((c) => c.name) }));
  check("each resolved card has its own log line",
    top3.every((n) => log.some((e) => e.text.startsWith(`Atium Duel: used ${n}`) && e.card?.name === n)));
}

// Without a Trace, opponent option: the log says what the opponent did.
{
  const s = newSession();
  const wat = give(s, "Without a Trace");
  me(s).metalAvailable[3] = 1;
  let st = play(s, "use_metal", wat.id);
  const opts = st.prompt!.options;
  const oppOpt = opts.find((o) => /opponent|flare/i.test(o.name ?? "")) ?? opts[1];
  st = respond(s, st.prompt!, oppOpt.index);
  for (let i = 0; i < 10 && st.prompt; i++) st = respond(s, st.prompt, st.prompt.options[0].index);
  const log = (s.getState(0) as unknown as { playerLog: { text: string }[] }).playerLog;
  const opp = s.players[1].name;
  check("log reports the opponent's flare or discard",
    log.some((e) => new RegExp(`${opp} (flared \\w+|discarded .+|had nothing to discard)`).test(e.text)),
    JSON.stringify({ labels: opts.map((o) => o.name), log: log.map((e) => e.text) }));
}

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
