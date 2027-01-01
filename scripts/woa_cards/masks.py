# which frame pixels are constant & dark / constant at all across the clean base cards
import numpy as np,cv2
from align import ACT,CREW
for nm,L in(('act',ACT),('ally',CREW)):
    a=np.stack(L).astype(np.float32);med=np.median(a,0);dev=np.percentile(np.abs(a-med).max(-1),85,axis=0)
    np.savez(f'tpl_{nm}.npz',med=med,dev=dev)
    dark=(med.max(-1)<40)&(dev<14)
    v=med.copy();v[dark]=(0,255,0);cv2.imwrite(f'tpl_{nm}.png',np.hstack([med,v]));print(nm,dark.mean(),med[dark].mean(0))
