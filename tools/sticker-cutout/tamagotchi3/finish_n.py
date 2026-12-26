import cv2,numpy as np,pickle,sys,os
from PIL import Image
from scipy.ndimage import binary_fill_holes
sys.path.insert(0,'/tmp/tm3'); os.chdir('/tmp/tm3')
import os;os.chdir('/tmp/tm3');import finish
from finish import mask_of,e,B
full=cv2.imread('/tmp/tm3/full.png')
def stage2n(k,rimw=7,rimA=0.26):
    mb0,(X0,Y0),s=mask_of(k)
    h0,w0=mb0.shape
    w=int(round(w0/s)); h=int(round(h0/s))
    W2,H2=w*2,h*2
    crop=full[2*Y0:2*Y0+H2,2*X0:2*X0+W2]
    a=cv2.resize(mb0.astype(np.float32),(W2,H2),interpolation=cv2.INTER_AREA)
    a=cv2.GaussianBlur(a,(0,0),1.5)
    mb=(a>0.5).astype(np.uint8)
    mb=cv2.morphologyEx(mb,cv2.MORPH_OPEN,e(3))
    _n,_l,_st,_=cv2.connectedComponentsWithStats(mb)
    if _n>2: mb=(_l==1+np.argmax(_st[1:,4])).astype(np.uint8)
    mb=binary_fill_holes(mb).astype(np.uint8)
    a=cv2.GaussianBlur(mb.astype(np.float32),(0,0),2.0)
    mb=(a>0.5).astype(np.uint8)
    out=crop.astype(np.float32)
    inner=cv2.erode(mb,e(2)).astype(np.float32)
    num=cv2.GaussianBlur(out*inner[...,None],(0,0),3); den=cv2.GaussianBlur(inner,(0,0),3)[...,None]
    ext=num/(den+1e-4)
    out2=np.where(inner[...,None]>0,out,np.where(den>0.02,ext,out))
    dist=cv2.distanceTransform((a<0.5).astype(np.uint8),cv2.DIST_L2,5)
    rim=np.clip(1-dist/(rimw*2),0,1)**2*rimA
    alpha=np.maximum(a,rim*(a<0.5))
    rimcol=out2*0.4+255*0.6
    outf=np.where((a<0.5)[...,None],rimcol,out2)
    A=(np.clip(alpha,0,1)*255).astype(np.uint8)
    ys2,xs2=np.where(A>6); bx0,bx1,by0,by1=xs2.min(),xs2.max()+1,ys2.min(),ys2.max()+1
    rgba=np.dstack([np.clip(outf,0,255).astype(np.uint8)[...,::-1],A])[by0:by1,bx0:bx1]
    return rgba,(X0+bx0/2,Y0+by0/2,(bx1-bx0)/2,(by1-by0)/2)
if __name__=='__main__':
    ks=[int(a)-1 for a in sys.argv[1:]] or range(len(B))
    P='/tmp/tm3/res.pkl'
    res=pickle.load(open(P,'rb')) if os.path.exists(P) else {}
    for k in ks:
        rgba,box=stage2n(k); res[k]=(rgba,box)
        Image.fromarray(rgba,'RGBA').save(f'/tmp/tm3/n_{k+1:02d}.png'); print(k+1,flush=True)
    pickle.dump(res,open(P,'wb'))
