import cv2,numpy as np,glob,os
from concurrent.futures import ThreadPoolExecutor
from meta import CARDS
R=CARDS+'woa/'
old=os.path.exists('old') or os.system(f'cp -R "{R}" old')
def f(p):
    n=os.path.basename(p)[:-4];full=cv2.imread(f'old/{n}.jpg');art=cv2.imread(f'old/art/{n}.jpg');best=None
    for rot in(None,cv2.ROTATE_90_CLOCKWISE,cv2.ROTATE_90_COUNTERCLOCKWISE):
        F=full if rot is None else cv2.rotate(full,rot)
        if art.shape[0]>F.shape[0] or art.shape[1]>F.shape[1]:continue
        _,v,_,l=cv2.minMaxLoc(cv2.matchTemplate(F,art,cv2.TM_CCOEFF_NORMED))
        if best is None or v>best[0]:best=(v,rot,l)
    v,rot,(x,y)=best;new=cv2.imread(f'out/{n}.png');assert new.shape==full.shape
    N=new if rot is None else cv2.rotate(new,rot);a=N[y:y+art.shape[0],x:x+art.shape[1]];assert a.shape==art.shape
    q=[cv2.IMWRITE_JPEG_QUALITY,90]
    cv2.imwrite(R+n+'.jpg',new,q);cv2.imwrite(R+'art/'+n+'.jpg',a,q);return n,round(v,3),rot,(x,y)
with ThreadPoolExecutor(6) as ex:r=list(ex.map(f,sorted(glob.glob('out/*.png'))))
print(len(r),'min match',min(r,key=lambda t:t[1]),{(t[2],t[3]) for t in r})
T=[cv2.imread(R+'art/'+t[0]+'.jpg') for t in r];s=np.full((4*230,8*240,3),255,np.uint8)
for i,a in enumerate(T):
    k=min(236/a.shape[1],226/a.shape[0]);a=cv2.resize(a,None,fx=k,fy=k,interpolation=cv2.INTER_AREA);s[i//8*230:i//8*230+a.shape[0],i%8*240:i%8*240+a.shape[1]]=a
cv2.imwrite('arts.png',s)
