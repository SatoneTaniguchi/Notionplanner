import cv2,numpy as np,pickle,sys
from scipy.ndimage import binary_fill_holes
e=lambda r:cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*int(r)+1,2*int(r)+1))
res=pickle.load(open('/tmp/shin/res.pkl','rb'))
def clean(k,rgba,sig=6.0,dehaze=True):
    bgr=rgba[...,:3][...,::-1].astype(np.float32)   # rgba stored RGB
    rgb=rgba[...,:3].astype(np.float32)
    A=rgba[...,3].astype(np.float32)/255
    m=(A>0.5).astype(np.uint8)
    hh=m.shape[0]
    if k==0: m[:41]=0; m=cv2.morphologyEx(m,cv2.MORPH_OPEN,e(4))
    hs0=cv2.cvtColor(rgba[...,:3],cv2.COLOR_RGB2HSV)
    strip=((rgb[...,2]-rgb[...,0]>12)&(hs0[...,1]>20)&(hs0[...,2]>150))
    strip[int(hh*0.16):]=0
    if strip.sum()>200 and k in (0,3):
        sr=cv2.dilate(strip.astype(np.uint8),e(5)); m=(m&(1-sr)).astype(np.uint8)
        m=cv2.morphologyEx(m,cv2.MORPH_OPEN,e(6))
    # colour core: chromatic or dark pixels (not pale film)
    hsv=cv2.cvtColor(rgba[...,:3],cv2.COLOR_RGB2HSV).astype(np.float32)
    L=cv2.cvtColor(rgba[...,:3],cv2.COLOR_RGB2GRAY).astype(np.float32)
    core=(((hsv[...,1]>55)&(hsv[...,2]>60))|(L<120))&(m>0)
    core=cv2.morphologyEx(core.astype(np.uint8),cv2.MORPH_OPEN,e(1))
    core=cv2.morphologyEx(core,cv2.MORPH_CLOSE,e(5)); core=binary_fill_holes(core).astype(np.uint8)
    # smooth outline
    pad=40
    mp=np.pad(m,pad); cp=np.pad(core,pad)
    sm=cv2.GaussianBlur(mp.astype(np.float32),(0,0),sig)
    ms=(sm>0.5).astype(np.uint8)
    ms=np.maximum(ms,cv2.dilate(cp,e(2)))            # keep coloured parts whole
    ms=cv2.morphologyEx(ms,cv2.MORPH_OPEN,e(3))
    n,l,st,_=cv2.connectedComponentsWithStats(ms)
    if n>2: ms=(l==1+np.argmax(st[1:,4])).astype(np.uint8)
    ms=binary_fill_holes(ms).astype(np.uint8)
    # final anti-aliased alpha at 4x supersample
    big=cv2.resize(ms.astype(np.float32),None,fx=4,fy=4,interpolation=cv2.INTER_LINEAR)
    big=cv2.GaussianBlur(big,(0,0),4*1.6); big=(big>0.5).astype(np.float32)
    a=cv2.resize(cv2.GaussianBlur(big,(0,0),2.0),(ms.shape[1],ms.shape[0]),interpolation=cv2.INTER_AREA)
    a=a[pad:-pad,pad:-pad]; ms=ms[pad:-pad,pad:-pad]
    out=rgb.copy()
    # fill colour outward from the inside so edge pixels have real colour
    inner=cv2.erode(ms,e(3)).astype(np.float32)
    num=cv2.GaussianBlur(out*inner[...,None],(0,0),4); den=cv2.GaussianBlur(inner,(0,0),4)[...,None]
    ext=num/np.maximum(den,1e-4)
    out=np.where(inner[...,None]>0,out,np.where(den>0.02,ext,out))
    if dehaze:
        msk=inner>0
        Lg=cv2.cvtColor(np.clip(out,0,255).astype(np.uint8),cv2.COLOR_RGB2GRAY).astype(np.float32)
        lo=np.percentile(Lg[msk],0.8); hi=np.percentile(Lg[msk],99.7)
        lo=min(lo,70); g=255.0/max(hi-lo*0.6,1)
        out=np.clip((out-lo*0.6)*g,0,255)
        hsv2=cv2.cvtColor(out.astype(np.uint8),cv2.COLOR_RGB2HSV).astype(np.float32); hsv2[...,1]=np.clip(hsv2[...,1]*1.10,0,255)
        out=cv2.cvtColor(hsv2.astype(np.uint8),cv2.COLOR_HSV2RGB).astype(np.float32)
        bl=cv2.GaussianBlur(out,(0,0),2.2); out=np.clip(out+0.7*(out-bl),0,255)
    A8=(np.clip(a,0,1)*255).astype(np.uint8)
    return np.dstack([out.astype(np.uint8),A8])
if __name__=='__main__':
    res2={}
    for k,(rgba,box) in res.items():
        res2[k]=(clean(k,rgba),box)
    pickle.dump(res2,open('/tmp/shin/res2.pkl','wb'))
    print('ok')
