import pickle,numpy as np,cv2,sys
res=pickle.load(open('/tmp/tm4/res_before_smooth.pkl','rb'))
SIG={}
exec(open('/tmp/tm4/rough.py').read().split("out=[]")[0]) if False else None
rough={21:1.32,2:1.2,16:1.16,41:1.13,5:1.11,4:1.08,26:1.08,24:1.01,3:.99,7:.98,9:.98,39:.92,27:.9,8:.88,1:.87,33:.87,25:.85}
def e(r): r=max(1,int(round(r))); return cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*r+1,2*r+1))
new={}
for k,(rgba,box) in res.items():
    n=k+1
    if n not in rough: new[k]=(rgba,box); continue
    sig=11 if rough[n]>1.05 else 8 if rough[n]>0.95 else 6
    A=rgba[...,3]; bgr=rgba[...,:3][...,::-1].copy()
    M=(A>128).astype(np.uint8)
    pad=40
    Mp=np.pad(M,pad); 
    hsv=cv2.cvtColor(bgr,cv2.COLOR_BGR2HSV)
    prot=((hsv[...,1]>45)&(M>0)).astype(np.uint8)
    prot=cv2.erode(prot,e(1)); prot=np.pad(prot,pad)
    R=int(sig*1.0)
    M1=cv2.morphologyEx(Mp,cv2.MORPH_CLOSE,e(R)); M1=cv2.morphologyEx(M1,cv2.MORPH_OPEN,e(R))
    Ms=(cv2.GaussianBlur(M1.astype(np.float32),(0,0),4)>0.5).astype(np.uint8)
    Ms=Ms|cv2.dilate(prot,e(2))
    Ms=(cv2.GaussianBlur(Ms.astype(np.float32),(0,0),2.0)>0.5).astype(np.uint8)
    # don't grow more than 3px beyond old mask
    Mo=cv2.dilate(Mp,e(6)); Ms=Ms&Mo
    # colors: extend from old mask
    bp=np.pad(bgr,((pad,pad),(pad,pad),(0,0)),mode='edge')
    inner=cv2.erode(Mp,e(1)).astype(np.float32)
    num=cv2.GaussianBlur(bp.astype(np.float32)*inner[...,None],(0,0),4); den=cv2.GaussianBlur(inner,(0,0),4)[...,None]
    ext=num/(den+1e-4)
    col=np.where(inner[...,None]>0,bp.astype(np.float32),ext)
    a=cv2.GaussianBlur(Ms.astype(np.float32),(0,0),1.1)
    dist=cv2.distanceTransform((a<0.5).astype(np.uint8),cv2.DIST_L2,5)
    rim=np.clip(1-dist/14,0,1)**2*0.26
    alpha=np.maximum(a,rim*(a<0.5))
    rimcol=col*0.4+255*0.6
    outc=np.where((a<0.5)[...,None],rimcol,col)
    Af=(np.clip(alpha,0,1)*255).astype(np.uint8)
    ys,xs=np.where(Af>6); x0,x1,y0,y1=xs.min(),xs.max()+1,ys.min(),ys.max()+1
    out=np.dstack([np.clip(outc,0,255).astype(np.uint8)[...,::-1],Af])[y0:y1,x0:x1]
    px,py,pw,ph=box
    ox=x0-pad; oy=y0-pad
    new[k]=(out,(px+ox/2,py+oy/2,(x1-x0)/2,(y1-y0)/2))
pickle.dump(new,open('/tmp/tm4/res.pkl','wb'))
