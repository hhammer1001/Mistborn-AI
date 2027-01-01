import cv2,numpy as np,sys,os
cv2.setNumThreads(1)
from meta import *
from restore import ALLY
from concurrent.futures import ProcessPoolExecutor
W,H=768,1073;N=512;Q=256
win=np.sqrt(np.outer(np.hanning(N+1)[:N],np.hanning(N+1)[:N])).astype(np.float32)
fy,fx=np.mgrid[-N//2:N//2,-N//2:N//2];RAD=np.hypot(fy,fx)
def descreen(a):
    p=np.pad(a,((N,N),(N,N),(0,0)),mode='reflect');h,w=p.shape[:2]
    pos=[(y,x) for y in range(0,h-N+1,Q) for x in range(0,w-N+1,Q)]
    lum=p.mean(-1);hp=lum-cv2.GaussianBlur(lum,(0,0),6);P=np.zeros((N,N));c=0
    for y,x in pos:
        if N//2<=y<h-N-N//2 and N//2<=x<w-N-N//2:P+=np.log(np.abs(np.fft.fftshift(np.fft.fft2(hp[y:y+N,x:x+N]*win**2)))+1e-3);c+=1
    P=(P/c).astype(np.float32);D=P-cv2.blur(P,(17,17))
    pk=(D==cv2.dilate(D,np.ones((7,7))))&(D>.55)&(RAD>34)
    m=cv2.dilate(pk.astype(np.uint8),cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(5,5))).astype(np.float32)
    F=np.fft.ifftshift((1-np.clip(cv2.GaussianBlur(m,(0,0),.8),0,1))).astype(np.float32)
    o=np.zeros_like(p);ww=np.zeros((h,w,1),np.float32)
    for y,x in pos:
        t=p[y:y+N,x:x+N]*win[...,None]
        o[y:y+N,x:x+N]+=np.fft.ifft2(np.fft.fft2(t,axes=(0,1))*F[...,None],axes=(0,1)).real*win[...,None];ww[y:y+N,x:x+N]+=win[...,None]**2
    return (o/np.maximum(ww,1e-6))[N:-N,N:-N],int(pk.sum())
def corner(r=40):
    m=np.zeros((H*4,W*4),np.uint8);R=r*4
    cv2.rectangle(m,(R,0),(W*4-R,H*4),255,-1);cv2.rectangle(m,(0,R),(W*4,H*4-R),255,-1)
    for x in(R,W*4-R-1):
        for y in(R,H*4-R-1):cv2.circle(m,(x,y),R,255,-1)
    return cv2.resize(m,(W,H),interpolation=cv2.INTER_AREA)[...,None]/255.
MASK=corner()
def plates(name):
    """(text panels, footer/side strips, true black level) for areas printed solid black"""
    p=np.zeros((H,W),np.float32);f=p.copy()
    if name in ALLY:
        f[:,:54]=1
        for x0,y0,x1,y1 in [(360,560,512,925)]+([] if name=='Revolutionary' else [(96,560,248,925)]):p[y0:y1,x0:x1]=1
    elif name in PLAIN:
        p[684:1000,78:694]=1;f[1024:]=1;r=np.clip((np.arange(H)-670)/110,0,1)[:,None];f[:1024,:50]=r[:1024];f[:1024,722:]=r[:1024]
    else:
        p[706:808,138:612]=1;p[896:996,138:612]=1;f[1020:]=1
    if name in ALLY:f[1005:1050,:54]=0
    else:f[1020:1062,706:750]=0
    return cv2.GaussianBlur(p,(0,0),3)[...,None],cv2.GaussianBlur(f,(0,0),5)[...,None]
def run(name):
    s=slug(name);a,npk=descreen(np.load(f'stage1/{s}.npy'))
    e=14;el,et={'Electrum':(30,14),'Convince':(30,34)}.get(name,(e,e));a=a[et:-e,el:-e]                                   # trim table slivers (~7px of 768)
    d=cv2.resize(a,(W,H),interpolation=cv2.INTER_AREA)
    b=(np.clip(d,0,1)*255).astype(np.uint8)
    d=.88*cv2.fastNlMeansDenoisingColored(b,None,6,14,5,17).astype(np.float32)+.12*b
    ds=cv2.fastNlMeansDenoisingColored(b,None,11,22,5,17).astype(np.float32);k=np.clip((95-cv2.GaussianBlur(ds.mean(-1),(0,0),3))/50,0,1)[...,None]*.85;d=d*(1-k)+ds*k
    y=d@np.float32([.114,.587,.299]);d=y[...,None]+(d-y[...,None])*1.18
    p,f=plates(name);ss=lambda v:(lambda t:t*t*(3-2*t))(np.clip(v,0,1))
    yb=cv2.GaussianBlur(y,(0,0),.8);ch=cv2.GaussianBlur(d.max(-1)-d.min(-1),(0,0),1.5)
    # panels: flat black behind text and icons
    bg=cv2.GaussianBlur(cv2.erode(cv2.GaussianBlur(y,(0,0),2),np.ones((31,31))),(0,0),10)
    al=np.maximum(ss((yb-bg-22)/26),ss((ch-40)/30));al=np.maximum(al,cv2.GaussianBlur((cv2.dilate((al>.95).astype(np.uint8),np.ones((3,3)))).astype(np.float32),(0,0),.8))[...,None]
    d=d*(1-p)+p*(al*d+(1-al)*27)
    # strips: only thin text there, so anything broad is a reflection
    op=cv2.GaussianBlur(cv2.morphologyEx(cv2.GaussianBlur(y,(0,0),1),cv2.MORPH_OPEN,np.ones((13,13))),(0,0),3)
    al=ss((yb-op-26)/34)[...,None];d=d*(1-f)+f*(al*d+(1-al)*14)
    d=d+.5*(d-cv2.GaussianBlur(d,(0,0),1.0))
    os.makedirs('out',exist_ok=True);cv2.imwrite(f'out/{s}.png',np.clip(d*MASK,0,255).astype(np.uint8))
    return name,npk
if __name__=='__main__':
    with ProcessPoolExecutor(6) as ex:print(*ex.map(run,sys.argv[1:] or NAMES.values()))
