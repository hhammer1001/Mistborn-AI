"""Fit the WoA rating-exploration experiment (woaExplore.ts output).

win ~ b0 + sum_i (a_i x_i + c_i x_i^2) + char dummies, x_i = delta_i - center_i.
Deltas are randomized per game, so the coefficients are causal effects of
the policy parameters. Reports per-card slope (pp per rating unit), the
fitted optimum within the explored box, and writes a new center table.

usage: python3 woaFit.py <seat> <center.json|-> <halfWidth> <out.json> files...
"""
import json, sys
import numpy as np

CARDS = sorted([
    "Traverse", "Pinpoint", "Convince", "Atium Duel", "Barrage", "Intrude", "Snatch",
    "Incite Anarchy", "Targeted Silence", "Covert Soothe", "Scheme", "Pewter Drag", "Lead",
    "Reinforced Shot", "Without a Trace", "Research", "Terrify", "Electrum", "Gold", "Aluminum",
    "Supply Cache", "Atium Bead", "Duralumin", "Hostage", "Researcher", "Tracker", "Disciple",
    "King", "Bodyguard", "Senator", "Koloss", "Revolutionary",
])
DEFAULT_CENTER = 2.0

seat, center_path, half, out_path, *files = sys.argv[1:]
half = float(half)
center = json.load(open(center_path)) if center_path != "-" else {}
rows = [json.loads(l) for f in files for l in open(f) if l.startswith("{")]
D = np.array([r["d"] for r in rows], dtype=float)
y = np.array([r["win"] for r in rows], dtype=float)
c0 = np.array([center.get(c, DEFAULT_CENTER) for c in CARDS])
X = (D - c0) / half  # scaled to [-1, 1]
chars = sorted({r["cA"] for r in rows})
cd = np.array([[1.0 if r["cA"] == ch else 0.0 for ch in chars[1:]] for r in rows])
A = np.hstack([np.ones((len(y), 1)), X, X ** 2 - 1 / 3, cd])
lam = 1.0
beta = np.linalg.solve(A.T @ A + lam * np.eye(A.shape[1]), A.T @ y)
resid = y - A @ beta
sigma2 = resid.var()
cov = sigma2 * np.linalg.inv(A.T @ A + lam * np.eye(A.shape[1]))
se = np.sqrt(np.diag(cov))
n = len(CARDS)
a, c = beta[1:1 + n], beta[1 + n:1 + 2 * n]
sa, sc = se[1:1 + n], se[1 + n:1 + 2 * n]
print(f"seat={seat} games={len(y)} winrate={y.mean():.3f}")
newc = {}
print(f"{'card':18} {'slope(pp/±box)':>15} {'z':>6} {'curv':>8} {'opt':>6} {'owned/g':>8}")
owned = {cname: sum(r["owned"].get(cname, 0) for r in rows) / len(rows) for cname in CARDS}
for i, cname in enumerate(CARDS):
    # Fitted f(x)=a x + c x^2 on [-1,1]; argmax.
    cands = [-1.0, 1.0]
    if c[i] < 0:
        cands.append(float(np.clip(-a[i] / (2 * c[i]), -1, 1)))
    f = lambda x: a[i] * x + c[i] * x * x
    xs = max(cands, key=f)
    # Shrink toward the center when the evidence is weak: move only by the
    # fraction of the slope's z-score that clears ~1 sigma.
    z = a[i] / sa[i]
    gain = f(xs) - f(0.0)
    conf = min(1.0, max(0.0, (abs(z) - 1.0) / 2.0)) if abs(z) > 1 else 0.0
    if c[i] < 0 and abs(-a[i] / (2 * c[i])) < 1:
        conf = max(conf, min(1.0, abs(c[i] / sc[i]) / 3))
    newc[cname] = round(float(c0[i] + conf * xs * half), 3)
    print(f"{cname:18} {100 * a[i]:+15.2f} {z:+6.2f} {100 * c[i]:+8.2f} {newc[cname]:6.2f} {owned[cname]:8.3f}")
json.dump(newc, open(out_path, "w"), indent=1, sort_keys=True)
print("wrote", out_path)
