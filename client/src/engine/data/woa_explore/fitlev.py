"""Round-4 level fit: usage python3 fitlev.py <policy.json> <exploreDir> <out.json>
(woaExplore.ts WOA_LEVELS output; picks a level only if it beats the current
rating by >1.5 SE — still noisy across 96 comparisons; validate with woaAB.)"""
import json,glob,sys,numpy as np
CARDS=sorted(["Traverse","Pinpoint","Convince","Atium Duel","Barrage","Intrude","Snatch","Incite Anarchy","Targeted Silence","Covert Soothe","Scheme","Pewter Drag","Lead","Reinforced Shot","Without a Trace","Research","Terrify","Electrum","Gold","Aluminum","Supply Cache","Atium Bead","Duralumin","Hostage","Researcher","Tracker","Disciple","King","Bodyguard","Senator","Koloss","Revolutionary"])
LEV=[-3.0,2.0,4.0,6.0]
cand=json.load(open(sys.argv[1])); new={}
for seat in ['second','first']:
  rows=[json.loads(l) for f in glob.glob(f'{sys.argv[2]}/{seat}.*.jsonl') for l in open(f)]
  D=np.array([r['d'] for r in rows]); y=np.array([r['win'] for r in rows],float)
  cols=[];names=[]
  for i,c in enumerate(CARDS):
    for L in LEV[1:]:
      cols.append(np.isclose(D[:,i],L).astype(float)); names.append((c,L))
  chars=sorted({r['cA'] for r in rows})
  C=np.array([[r['cA']==ch for ch in chars[1:]] for r in rows],float)
  X=np.column_stack([np.ones(len(y))]+cols+[C]); b=np.linalg.lstsq(X,y,rcond=None)[0]
  s2=((y-X@b)**2).mean(); se=np.sqrt(np.diag(s2*np.linalg.inv(X.T@X)))
  print(seat,len(y),'win',y.mean().round(3))
  new[seat]={}
  for i,c in enumerate(CARDS):
    eff={-3.0:(0.0,0.0)}
    for j,L in enumerate(LEV[1:]): k=1+i*3+j; eff[L]=(b[k],se[k])
    cur=cand[seat][c]
    # pick best level only if it beats current by > 1.5 SE of the difference
    best=max(LEV,key=lambda L:eff[L][0])
    diff=eff[best][0]-eff[cur][0]; sd=np.hypot(eff[best][1],eff[cur][1])+1e-9
    pick=best if (best!=cur and diff>1.5*sd) else cur
    new[seat][c]=pick
    flag='  <-- '+str(pick) if pick!=cur else ''
    print(f"  {c:18} cur {cur:+.0f} | "+" ".join(f"{L:+.0f}:{100*eff[L][0]:+5.1f}" for L in LEV)+flag)
json.dump(new,open(sys.argv[3],'w'),indent=1,sort_keys=True)
