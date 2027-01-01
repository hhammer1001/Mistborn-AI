import cv2,numpy as np,sys
cv2.setNumThreads(2)
from align import *
from concurrent.futures import ProcessPoolExecutor
def t8(a):
    a=cv2.resize(a,(W,H),interpolation=cv2.INTER_AREA);return (np.clip(a/np.percentile(a,99),0,1)**(1/2.2)*255).astype(np.uint8)
def run(name):
    n=[k for k,v in NAMES.items() if v==name][0]
    F=feats([t8(np.load(f'warp/{r}.npy')) for r in('supply-cache','atium-bead')]+ACT)
    lin=np.load(f'lin/{n}.npy')[...,::-1].astype(np.float32)/65535
    M=cv2.getPerspectiveTransform(np.float32(SEEDS[n]),np.float32([[0,0],[W,0],[W,H],[0,H]]))
    tone=(np.clip(lin/np.percentile(lin,99),0,1)**(1/2.2)*255).astype(np.uint8)
    bf=cv2.BFMatcher();rng=np.random.default_rng(0);info=[]
    for lim in(60,40,20,10,10):
        k,d=sift.detectAndCompute(g(cv2.warpPerspective(tone,M,(W,H),flags=cv2.INTER_AREA)),None)
        p=np.float32([x.pt for x in k]);A=[];B=[]
        for tp,td in F:
            for a in bf.knnMatch(d,td,k=3):
                a=[m for m in a if np.hypot(*(p[m.queryIdx]-tp[m.trainIdx]))<lim]
                if a and a[0].distance<230:
                    b=tp[a[0].trainIdx]
                    if 130<b[1]<640 and 30<b[0]<740: continue   # stained-glass art: not frame
                    A.append(p[a[0].queryIdx]);B.append(b)
        A=np.float32(A);B=np.float32(B);c=(B//[W/4,H/10]).astype(int);c=c[:,1]*4+c[:,0]
        I=np.concatenate([rng.permutation(np.where(c==u)[0])[:60] for u in np.unique(c)]);A,B=A[I],B[I]
        X,inl=cv2.findHomography(A,B,cv2.RANSAC,3,maxIters=20000,confidence=.9999);M=X@M
        b=B[inl.ravel()>0];info.append((len(A),len(b),len(np.unique((b//[W/4,H/10]).astype(int),axis=0))))
    np.save(f'warp/{slug(name)}.npy',cv2.warpPerspective(lin,np.diag([S,S,1.])@M,(W*S,H*S),flags=cv2.INTER_CUBIC,borderMode=cv2.BORDER_REPLICATE))
    return name,info
if __name__=='__main__':
    with ProcessPoolExecutor(4) as ex:
        for r in ex.map(run,['Duralumin','Gold','Electrum','Aluminum']):print(*r)
