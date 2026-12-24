/**
 * advantageTrain.ts — fit the advantage model on advantageDataGen.ts output.
 * One game in ten is held out whole; the model with the best held-out loss is
 * kept and compared with the older value model on the same positions.
 *
 * Run:  npx tsx client/src/engine/advantageTrain.ts <dataDir> [hidden=48] [epochs=8] [l2=1e-5] [out=client/src/engine/data/advantage_model.json]
 */

import { readdirSync, readFileSync, writeFileSync } from "fs";
import { ADVANTAGE_INPUTS, packNet, runNet, unpackNet, type AdvantageNet } from "./advantageModel";
import { Rng } from "./rng";
import { shuffle } from "./deck";

const dir = process.argv[2];
const HIDDEN = Number(process.argv[3] ?? 48);
const EPOCHS = Number(process.argv[4] ?? 8);
const L2 = Number(process.argv[5] ?? 1e-5);
const OUT = process.argv[6] ?? new URL("./data/advantage_model.json", import.meta.url).pathname;

type Row = { file: Float32Array; at: number };
const HEAD = 6;
const train: Row[] = [];
const held: Row[] = [];
for (const f of readdirSync(dir).filter((n) => n.endsWith(".bin"))) {
  const buf = readFileSync(`${dir}/${f}`);
  const file = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + (buf.byteLength & ~3)));
  for (let at = 0; at + HEAD + 2 * file[at + 5] <= file.length; at += HEAD + 2 * file[at + 5]) {
    (Math.floor(file[at] / 2) % 10 === 0 ? held : train).push({ file, at });
  }
}
console.log(`train ${train.length}, held out ${held.length}, inputs ${ADVANTAGE_INPUTS}`);

const label = (r: Row) => r.file[r.at + 1];
const input = (r: Row) => {
  const n = r.file[r.at + 5];
  const s = r.at + HEAD;
  return { idx: Array.from(r.file.subarray(s, s + n)), val: Array.from(r.file.subarray(s + n, s + 2 * n)) };
};

function score(rows: Row[], predict: (r: Row) => number) {
  const preds = rows.map((r) => ({ p: predict(r), y: label(r) })).sort((a, b) => a.p - b.p);
  let loss = 0, right = 0, rankSum = 0, wins = 0;
  preds.forEach(({ p, y }, i) => {
    const q = Math.min(Math.max(p, 1e-6), 1 - 1e-6);
    loss -= y ? Math.log(q) : Math.log(1 - q);
    if ((p >= 0.5) === (y === 1)) right++;
    if (y) { rankSum += i + 1; wins++; }
  });
  const n = preds.length;
  return { n, loss: +(loss / n).toFixed(4), accuracy: +(right / n).toFixed(4), auc: +((rankSum - wins * (wins + 1) / 2) / (wins * (n - wins))).toFixed(4) };
}

// Adagrad on a sparse-input, one-hidden-layer network.
const rng = new Rng(20261224);
const w1 = Float32Array.from({ length: ADVANTAGE_INPUTS * HIDDEN }, () => (rng.next() - 0.5) * 0.1);
const b1 = new Float32Array(HIDDEN);
const w2 = Float32Array.from({ length: HIDDEN }, () => (rng.next() - 0.5) * 0.5);
const net: AdvantageNet = { hidden: HIDDEN, w1, b1, w2, b2: 0 };
const g1 = new Float32Array(w1.length).fill(0.1);
const gb = new Float32Array(HIDDEN).fill(0.1);
const g2 = new Float32Array(HIDDEN).fill(0.1);
let gz = 0.1;
const act = new Float32Array(HIDDEN);

let best = Infinity;
let bestFile = "";
for (let ep = 0; ep < EPOCHS; ep++) {
  const lr = 0.03 * (1 - ep / EPOCHS) + 0.002;
  shuffle(train, rng);
  for (const r of train) {
    const f = r.file;
    const n = f[r.at + 5];
    const s = r.at + HEAD;
    act.set(b1);
    for (let k = 0; k < n; k++) {
      const row = f[s + k] * HIDDEN;
      const v = f[s + n + k];
      for (let h = 0; h < HIDDEN; h++) act[h] += w1[row + h] * v;
    }
    let z = net.b2;
    for (let h = 0; h < HIDDEN; h++) if (act[h] > 0) z += w2[h] * act[h];
    const err = 1 / (1 + Math.exp(-z)) - label(r);
    gz += err * err;
    net.b2 -= (lr * err) / Math.sqrt(gz);
    for (let h = 0; h < HIDDEN; h++) {
      if (act[h] <= 0) { act[h] = 0; continue; }
      const d2 = err * act[h];
      const back = err * w2[h];
      g2[h] += d2 * d2;
      w2[h] -= (lr * d2) / Math.sqrt(g2[h]);
      gb[h] += back * back;
      b1[h] -= (lr * back) / Math.sqrt(gb[h]);
      act[h] = back;
    }
    for (let k = 0; k < n; k++) {
      const row = f[s + k] * HIDDEN;
      const v = f[s + n + k];
      for (let h = 0; h < HIDDEN; h++) {
        if (act[h] === 0) continue;
        const d = act[h] * v + L2 * w1[row + h];
        g1[row + h] += d * d;
        w1[row + h] -= (lr * d) / Math.sqrt(g1[row + h]);
      }
    }
  }
  const ev = score(held, (r) => runNet(net, input(r)));
  console.log(`epoch ${ep + 1}: held-out ${JSON.stringify(ev)}`);
  if (ev.loss < best) { best = ev.loss; bestFile = JSON.stringify(packNet(net)); }
}

const file = JSON.parse(bestFile);
const packed = unpackNet(file)!;
const report: Record<string, unknown> = {};
for (const [name, rows] of Object.entries({
  all: held,
  base: held.filter((r) => !r.file[r.at + 2]),
  expansion: held.filter((r) => r.file[r.at + 2]),
  turnStarts: held.filter((r) => r.file[r.at + 3]),
})) {
  report[name] = { new: score(rows, (r) => runNet(packed, input(r))), old: score(rows, (r) => r.file[r.at + 4]) };
}
const cal = Array.from({ length: 10 }, () => [0, 0, 0]);
for (const r of held) {
  const p = runNet(packed, input(r));
  const c = cal[Math.min(9, Math.floor(p * 10))];
  c[0]++; c[1] += p; c[2] += label(r);
}
console.log("predicted → actual:", cal.map(([n, p, y]) => `${(100 * p / n).toFixed(0)}→${(100 * y / n).toFixed(0)}`).join("  "));
console.log(JSON.stringify(report, null, 1));
writeFileSync(OUT, JSON.stringify({ ...file, report }));
console.log(`wrote ${OUT} (${(bestFile.length / 1024).toFixed(0)} KB)`);
