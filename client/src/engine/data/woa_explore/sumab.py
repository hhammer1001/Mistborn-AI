"""Summarize woaAB.ts pair shards: usage python3 sumab.py <dir of shard json>"""
import sys,json,glob,math
from collections import defaultdict
t=defaultdict(lambda: defaultdict(int))
for f in glob.glob(sys.argv[1]+'/*.json'):
  for l in open(f):
    if l.startswith('{'):
      d=json.loads(l)
      for k in ['toWin','toLoss','wOff','wOn','n','err']: t[d['seat']][k]+=d[k]
for s,v in t.items():
  w,l=v['toWin'],v['toLoss']; z=(w-l)/math.sqrt(max(1,w+l))
  print(f"{s}: off {100*v['wOff']/v['n']:.1f}% on {100*v['wOn']/v['n']:.1f}% (n={v['n']}) flips {w} to-win / {l} to-loss  z={z:+.2f} err={v['err']}")
