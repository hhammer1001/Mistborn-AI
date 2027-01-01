import cv2,numpy as np,sys,os
cv2.setNumThreads(1)
from meta import *
from concurrent.futures import ProcessPoolExecutor
W,H=768,1073;S=2
ALLY={"Hostage","Researcher","Tracker","Disciple","Senator","King","Koloss","Bodyguard","Revolutionary"}
dec=lambda v:np.where(v<=.04045,v/12.92,((v+.055)/1.055)**2.4)
enc=lambda v:np.where(v<=.0031308,v*12.92,1.055*np.maximum(v,1e-9)**(1/2.4)-.055)
yy,xx=np.mgrid[0:H,0:W].astype(np.float32);X=xx/W*2-1;Y=yy/H*2-1
GB0=np.stack([X*0+1,X,Y,X*Y,X*X,Y*Y],-1);LB=np.stack([X*0+1,X,Y],-1)
def run(name):
    s=slug(name);ally=name in ALLY;E=Y if ally else X;GB=np.concatenate([GB0,(E**3)[...,None],(E**4)[...,None]],-1);a=np.load(f'warp/{s}.npy').astype(np.float32)
    o=cv2.resize(a,(W,H),interpolation=cv2.INTER_AREA);o3=cv2.GaussianBlur(o,(0,0),2)
    t=np.load(f"tpl_{'ally' if ally else 'act'}.npz");T=dec(t['med']/255);dev=cv2.dilate(t['dev'],np.ones((7,7)))
    st=(dev<16);edge=np.zeros((H,W),bool);edge[14:-14,14:-14]=1;st&=edge
    if name in PLAIN:
        st[625:1020]=False
        lum=o3.mean(-1);pn=np.zeros((H,W),bool);pn[700:985,105:660]=1
        st|=pn&(lum<np.percentile(lum[pn],45));T=T.copy();T[pn]=dec(np.float32(27/255))
    # frame areas this card overprints (text, icons): reject by local outlier test in the robust fit
    lum=o.mean(-1);wh=np.zeros((H,W),bool)
    boxes=[(642,540,730,920),(520,560,585,980),(655,45,722,100),(655,965,722,1015)] if ally else [(150,50,620,112),(665,45,722,112)]+([(110,705,655,980)] if name in PLAIN else [(140,655,420,695),(140,845,290,882)])
    for x0,y0,x1,y1 in boxes:
        b=lum[y0:y1,x0:x1];hi=np.percentile(b,99.3);lo=np.percentile(b,30)
        m=(b>lo+.72*(hi-lo)).astype(np.uint8);wh[y0:y1,x0:x1]|=cv2.erode(m,np.ones((2,2)))>0
    P=np.concatenate([np.argwhere(st)[::5],np.argwhere(wh)]);isw=np.r_[np.zeros(len(P)-wh.sum(),bool),np.ones(wh.sum(),bool)]
    i,j=P.T;tt=T[i,j].copy();tt[isw]=dec(np.float32(238/255));oo=np.where(isw[:,None],o[i,j],o3[i,j])
    w0=np.where(isw,.5*(~isw).sum()/max(isw.sum(),1)*.3,1.)
    # one lamp: colour of light (k) and of glare (h) constant over the card, only brightness varies
    k=np.median(oo[isw],0)/dec(238/255);h=k*.08;p=np.array([1.,0,0]);q=np.array([1.]+[0]*7);w=np.repeat(w0[:,None],3,1)
    gb,lb=GB[i,j],LB[i,j];n3=k.copy()
    for it in range(60):
        A=np.vstack([np.hstack([gb*h[c]/n3[c],lb*(tt[:,c:c+1]*k[c]/n3[c])])*np.sqrt(w[:,c:c+1]) for c in range(3)])
        y=np.concatenate([oo[:,c]/n3[c]*np.sqrt(w[:,c]) for c in range(3)])
        reg=np.diag([0,1,1,2,2,2,2,2,0,1,1.])*np.sqrt(len(y))*.004
        x=np.linalg.lstsq(np.vstack([A,reg]),np.r_[y,np.zeros(11)],rcond=None)[0];q,p=x[:8],x[8:]
        gs,ls=gb@q,lb@p
        for c in range(3):
            A=np.stack([gs,ls*tt[:,c]],-1);sw=np.sqrt(w[:,c]);h[c],k[c]=np.linalg.lstsq(A*sw[:,None],oo[:,c]*sw,rcond=None)[0]
            r=(oo[:,c]-A@[h[c],k[c]])/n3[c];sg=1.48*np.median(np.abs(r[~isw]))+1e-6;w[:,c]=w0/(1+(r/np.where(isw,10*sg,2*sg))**2)
    G=(GB@q)[...,None]*h;L=(LB@p)[...,None]*k;G=G.astype(np.float32);L=L.astype(np.float32);res=sg
    # glare can never exceed the darkest thing seen nearby
    env=cv2.erode(o3,np.ones((61,61)));env=cv2.GaussianBlur(env,(0,0),40);G=np.clip(np.minimum(G,env*1.03),0,None)
    L=np.maximum(L,.3*L.mean((0,1)))
    up=lambda z:cv2.resize(z,(W*S,H*S),interpolation=cv2.INTER_LINEAR)
    out=(a-up(G))/up(L)
    out=np.maximum(out,0);kn=.55;out=np.where(out>kn,kn+(1-kn)*(1-np.exp(-(out-kn)/(1-kn))),out)
    os.makedirs('stage1',exist_ok=True);np.save(f'stage1/{s}.npy',enc(out).astype(np.float32))
    return name,'glare/light %s'%np.round((G/L).mean((0,1)),3),'light',np.round(L.mean((0,1)),3),'tilt',np.round(p[1:]/p[0],2),'white px',int(wh.sum()),'res',np.round(res,4)
if __name__=='__main__':
    with ProcessPoolExecutor(6) as ex:
        for r in ex.map(run,sys.argv[1:] or NAMES.values()):print(*r)
