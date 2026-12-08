"""Binary-design fit (woaExplore.ts WOA_BINARY output): per-card on-effect on
win rate. usage: python3 fitbin.py <exploreDir> <onRating>"""
import json,glob,sys,numpy as np
CARDS=sorted(["Traverse","Pinpoint","Convince","Atium Duel","Barrage","Intrude","Snatch","Incite Anarchy","Targeted Silence","Covert Soothe","Scheme","Pewter Drag","Lead","Reinforced Shot","Without a Trace","Research","Terrify","Electrum","Gold","Aluminum","Supply Cache","Atium Bead","Duralumin","Hostage","Researcher","Tracker","Disciple","King","Bodyguard","Senator","Koloss","Revolutionary"])
d=sys.argv[1]; on=float(sys.argv[2])
res={}
for seat in ['second','first']:
  rows=[json.loads(l) for f in glob.glob(f'{d}/{seat}.*.jsonl') for l in open(f)]
  T=(np.array([r['d'] for r in rows])>=on-1e-6).astype(float); y=np.array([r['win'] for r in rows],float)
  O=np.array([[r['owned'].get(c,0) for c in CARDS] for r in rows],float)
  chars=sorted({r['cA'] for r in rows}); C=np.array([[r['cA']==c for c in chars[1:]] for r in rows],float)
  X=np.hstack([np.ones((len(y),1)),T,C]); b=np.linalg.lstsq(X,y,rcond=None)[0]
  s2=((y-X@b)**2).mean(); se=np.sqrt(np.diag(s2*np.linalg.inv(X.T@X)))
  bo=[np.linalg.lstsq(X,O[:,i],rcond=None)[0][1+i] for i in range(len(CARDS))]
  allon=T.sum(1); print(seat,len(y),'win',y.mean().round(3),'| #on slope pp/card', round(100*np.polyfit(allon,y,1)[0],2))
  res[seat]={}
  for i,c in sorted(enumerate(CARDS),key=lambda t:-b[1+t[0]]):
    res[seat][c]=(b[1+i],se[1+i],bo[i])
    print(f'  {c:18} on-effect {100*b[1+i]:+6.2f}pp z {b[1+i]/se[1+i]:+5.2f}  own+{bo[i]:.3f}')
json.dump(res,open(f'{d}/fit.json','w'))
