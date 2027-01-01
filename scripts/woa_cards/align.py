import cv2,numpy as np,glob,os
from meta import *
R=CARDS
W,H=768,1073;S=2
ALLY={"Hostage","Researcher","Tracker","Disciple","Senator","King","Koloss","Bodyguard","Revolutionary"}
def cells(key,rows,n):
    im=cv2.imread(glob.glob(R+f'*{key}*')[0]);ch=im.shape[0]/rows
    o=[]
    for i in range(n):
        r,c=divmod(i,10);M=np.float32([[2,0,-c*768],[0,H/ch,-r*H]])
        o.append(cv2.warpAffine(im,M,(W,H),flags=cv2.INTER_CUBIC))
    return o
ACT=cells('13135413059729423061344',5,46);CREW=cells('10307375962418354840',3,21)
def g(im):return cv2.createCLAHE(3,(8,8)).apply(cv2.cvtColor(im,cv2.COLOR_BGR2GRAY))
sift=cv2.SIFT_create(4000,contrastThreshold=.02)
def feats(L):
    o=[]
    for im in L:
        k,d=sift.detectAndCompute(g(im),None);o.append((np.float32([p.pt for p in k]),d))
    return o
def dst_for(ally,w,h):
    # seeds: image TL,TR,BR,BL of card as photographed
    return np.float32([[0,0],[w,0],[w,h],[0,h]])
if __name__=='__main__':
    FA,FC=feats(ACT),feats(CREW);os.makedirs('warp',exist_ok=True)
    bf=cv2.BFMatcher()
    for n,name in NAMES.items():
        lin=np.load(f'lin/{n}.npy')[...,::-1].astype(np.float32)/65535
        q=np.float32(SEEDS[n])
        ally=name in ALLY
        # roll corners so q[0] is TL of the *stored portrait* card
        if ally: q=np.roll(q,1,axis=0)      # landscape stored 90 CW: BL->TL
        elif n in SIDEWAYS: q=np.roll(q,1,axis=0)
        M=cv2.getPerspectiveTransform(q,dst_for(ally,W,H))
        white=np.percentile(lin,99)
        tone=(np.clip(lin/white,0,1)**(1/2.2)*255).astype(np.uint8)
        info=[]
        for it,lim in enumerate((45,15,8)):
            k,d=sift.detectAndCompute(g(cv2.warpPerspective(tone,M,(W,H),flags=cv2.INTER_AREA)),None)
            p=np.float32([x.pt for x in k]);A=[];B=[]
            for tp,td in (FC if ally else FA):
                for a in bf.knnMatch(d,td,k=3):
                    a=[m for m in a if np.hypot(*(p[m.queryIdx]-tp[m.trainIdx]))<lim]
                    if a and a[0].distance<230: A.append(p[a[0].queryIdx]);B.append(tp[a[0].trainIdx])
            A=np.float32(A);B=np.float32(B)
            X,inl=cv2.findHomography(A,B,cv2.RANSAC,2.5,maxIters=20000,confidence=.9999)
            inl=inl.ravel()>0;M=X@M
            b=B[inl];info.append((len(A),int(inl.sum()),len(np.unique((b//[W/4,H/5]).astype(int),axis=0))))
        M2=np.diag([S,S,1]).astype(float)@M
        out=cv2.warpPerspective(lin,M2,(W*S,H*S),flags=cv2.INTER_CUBIC,borderMode=cv2.BORDER_REPLICATE)
        np.save(f'warp/{slug(name)}.npy',out.astype(np.float32));
        print(name,info,flush=True)
