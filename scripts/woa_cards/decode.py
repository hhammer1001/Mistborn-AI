import rawpy,cv2,numpy as np,glob,os,sys
from concurrent.futures import ProcessPoolExecutor
def f(p):
    n=os.path.basename(p)[:-4]
    im=rawpy.imread(p).postprocess(gamma=(1,1),no_auto_bright=True,output_bps=16,use_camera_wb=True)
    np.save(f'lin/{n}.npy',im)
    t=cv2.resize(im,None,fx=.1,fy=.1,interpolation=cv2.INTER_AREA).astype(float); t/=np.percentile(t,99.5)
    return n,(np.clip(t,0,1)**(1/2.2)*255).astype(np.uint8),im.shape
if __name__=='__main__':
    os.makedirs('lin',exist_ok=True)
    with ProcessPoolExecutor(6) as ex: R=list(ex.map(f,sorted(glob.glob(os.path.join(sys.argv[1],'*.DNG')))))
    s=np.full((410*4,410*8,3),255,np.uint8)
    for i,(n,t,sh) in enumerate(R):
        print(n,sh); y,x=i//8*410,i%8*410; s[y:y+t.shape[0],x:x+t.shape[1]]=t
        cv2.putText(s,n[4:],(x+5,y+30),0,1,(255,0,0),2)
    cv2.imwrite('raw.jpg',s[...,::-1])
