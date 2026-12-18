/** Off-turn forced flare / discard prompts (human defender).
 *  Run: npx tsx src/engine/woaOffTurnTest.ts */

import { GameSession } from "./session";
import { createCard, resetCardIds, Action } from "./card";
import type { GameActionInternal } from "./types";
import { WOA_DECK } from "./data/woaDeck";
import { MISSION_TIERS } from "./types";
import { Mission } from "./mission";

let fails = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (!cond) { fails++; console.log(`FAIL ${name} ${detail}`); } else console.log(`ok   ${name}`);
};
type Prompt = { type: string; options: { index: number }[] };
type State = { availableActions: { index: number; type: string; cardId?: number }[]; prompt?: Prompt; phase: string; activePlayer: number };
const make = (name: string) => createCard(WOA_DECK.find((d) => d.name === name)!);

// 1. Human vs human: attacker's Without a Trace prompts the defender.
{
  resetCardIds();
  const s = new GameSession({
    players: [{ kind: "human", name: "A", character: "Kelsier" }, { kind: "human", name: "B", character: "Vin" }],
    firstPlayer: 0, seed: 3, woa: true,
  });
  const [a, b] = s.players;
  const w = make("Without a Trace") as Action;
  a.deck.hand.push(w);
  a.metalAvailable[3] = 1;
  const st0 = s.getState(0) as unknown as State;
  const use = st0.availableActions.find((x) => x.type === "use_metal" && x.cardId === w.id)!;
  let st = s.playAction(0, use.index) as unknown as State;
  check("attacker chooses option", st.prompt?.type === "choose");
  st = s.respondToPrompt(0, "choose", 1) as unknown as State;
  check("defender gets forced_flare prompt", s.activePlayer === 1 && (s.getState(1) as unknown as State).prompt?.type === "forced_flare");
  check("attacker can't answer it", !!(s.respondToPrompt(0, "forced_flare", 2) as { error?: string }).error);
  st = s.respondToPrompt(1, "forced_flare", 2) as unknown as State;
  check("flare applied, control back to attacker", b.metalTokens[2] === 2 && s.activePlayer === 0 && s.phase === "actions" && w.metalUsed === 1);
  check("attacker oppLoss counted", a.woa.oppLoss === 1);
}

// 2. Bot attacker: the bot's turn pauses for the human's choice, then finishes.
{
  resetCardIds();
  const s = new GameSession({
    players: [{ kind: "human", name: "Me", character: "Kelsier" }, { kind: "bot_twonky", name: "Bot", character: "Vin" }],
    firstPlayer: 0, seed: 5, woa: true,
  });
  const [me, bot] = s.players;
  // The bot opens its turn by firing Without a Trace's "opponent flares or discards".
  const w = make("Without a Trace") as Action;
  bot.deck.hand.push(w);
  bot.chooseIn = () => 1;
  const orig = bot.selectAction.bind(bot);
  bot.selectAction = (actions: GameActionInternal[], g) => {
    if (bot.deck.hand.includes(w) && w.metalUsed === 0) {
      const use = actions.find((a) => a.type === "use_metal" && a.card === w);
      if (use) return use;
      const burn = actions.find((a) => a.type === "burn_metal" && a.metalIndex === 3);
      if (burn) return burn;
    }
    return orig(actions, g);
  };
  const handBefore = () => me.deck.hand.length;
  const end = (s.getState(0) as unknown as State).availableActions.find((x) => x.type === "end_actions")!;
  let st = s.playAction(0, end.index) as unknown as State;
  if (st.phase === "damage") st = s.assignDamage(0, -1) as unknown as State;
  st = s.getState(0) as unknown as State;
  check("bot turn paused on human prompt", s.phase === "awaiting_prompt" && s.activePlayer === 0 && st.prompt?.type === "forced_flare",
    `${s.phase} ${st.prompt?.type}`);
  const n = handBefore();
  st = s.respondToPrompt(0, "forced_flare", -1) as unknown as State;
  check("chose discard → asked which card", st.prompt?.type === "forced_discard");
  st = s.respondToPrompt(0, "forced_discard", 0) as unknown as State;
  check("bot finished its turn, back to me", s.phase === "actions" && s.activePlayer === 0 && !st.prompt, `${s.phase} ap=${s.activePlayer}`);
  check("discarded one card from my next-turn hand", me.deck.hand.length === n - 1);
  const botLog = (s.getState(0) as unknown as { botLog: { text: string }[] }).botLog;
  check("bot log shows Without a Trace once", botLog.filter((e) => e.text.startsWith("Used ability 1 of Without a Trace")).length === 1,
    JSON.stringify(botLog.map((e) => e.text)));
}

// 3. Bot advances a mission; I block with Intrude while holding Urteau → the
//    Intrude Tin flare offers Urteau's eliminate, and the bot's turn resumes.
{
  resetCardIds();
  const s = new GameSession({
    players: [{ kind: "human", name: "Me", character: "Kelsier" }, { kind: "bot_twonky", name: "Bot", character: "Vin" }],
    firstPlayer: 0, seed: 7, woa: true,
  });
  const [me, bot] = s.players;
  s.game.missions[2] = new Mission("Urteau", s.game, MISSION_TIERS["Urteau"]);
  s.game.missions[2].playerRanks[0] = 12;
  const intrude = make("Intrude") as Action;
  let fired = false;
  const orig = bot.selectAction.bind(bot);
  bot.selectAction = (actions: GameActionInternal[], g) => {
    if (!fired) {
      fired = true;
      me.deck.hand.push(intrude); // my turn's cleanup already ran
      me.metalTokens[1] = 0;
      bot.curMission = Math.max(bot.curMission, 1);
      return { type: "advance_mission", index: 0, mission: s.game.missions[0] } as GameActionInternal;
    }
    return orig(actions, g);
  };
  const end = (s.getState(0) as unknown as State).availableActions.find((x) => x.type === "end_actions")!;
  let st = s.playAction(0, end.index) as unknown as State;
  if (st.phase === "damage") st = s.assignDamage(0, -1) as unknown as State;
  check("bot advance asks me for sense", s.phase === "sense_defense", s.phase);
  const elimBefore = me.eliminatedCardNames.length;
  st = s.resolveSense(0, [intrude.id]) as unknown as State;
  st = s.getState(0) as unknown as State;
  check("Intrude's flare offers Urteau's eliminate", s.phase === "awaiting_prompt" && st.prompt?.type === "urteau_eliminate",
    `${s.phase} ${st.prompt?.type}`);
  const pick = st.prompt!.options.find((o) => o.index >= 0)!;
  st = s.respondToPrompt(0, "urteau_eliminate", pick.index) as unknown as State;
  check("card eliminated, tin spent, Intrude used",
    me.eliminatedCardNames.length === elimBefore + 1 && me.metalTokens[1] === 2 && !me.deck.hand.includes(intrude),
    JSON.stringify({ e: me.eliminatedCardNames.length - elimBefore, t: me.metalTokens, inDiscard: me.deck.discard.includes(intrude), inHand: me.deck.hand.includes(intrude), inDeck: me.deck.cards.includes(intrude) }));
  check("bot finished its turn, back to me", s.phase === "actions" && s.activePlayer === 0, `${s.phase} ap=${s.activePlayer}`);
  const myLog = (s.getState(0) as unknown as { playerLog: { text: string }[] }).playerLog;
  check("sense block logged once", myLog.filter((e) => e.text.startsWith("Used Intrude to block")).length === 1,
    JSON.stringify(myLog.map((e) => e.text)));
}

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
