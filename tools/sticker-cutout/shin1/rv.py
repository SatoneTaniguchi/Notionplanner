import cv2,numpy as np,pickle,sys
res=pickle.load(open(sys.argv[1],'rb'))
pk=cv2.imread('/tmp/shin/pk.png')
S=2
def panel(k):
    rgba,(cx,cy,w,h)=res[k]
    H,W=rgba.shape[:2]   # 2x
    x0=cx;y0=cy
    M=12
    # crop original with margin, upscale 2x aligned to rgba
    X0=int(round(x0))-M;Y0=int(round(y0))-M
    cw=int(round(w))+2*M;ch=int(round(h))+2*M
    crop=pk[max(Y0,0):Y0+ch,max(X0,0):X0+cw]
    crop=cv2.copyMakeBorder(crop,max(-Y0,0),max(Y0+ch-pk.shape[0],0),max(-X0,0),max(X0+cw-pk.shape[1],0),cv2.BORDER_CONSTANT,value=(255,255,255))
    big=cv2.resize(crop,None,fx=S,fy=S,interpolation=cv2.INTER_CUBIC)
    # contrast boost to see film edges
    lab=cv2.cvtColor(big,cv2.COLOR_BGR2LAB);cl=cv2.createCLAHE(3.0,(4,4));lab[...,0]=cl.apply(lab[...,0]);enh=cv2.cvtColor(lab,cv2.COLOR_LAB2BGR)
    # place rgba into canvas
    ox=int(round((x0-X0)*S));oy=int(round((y0-Y0)*S))
    A=np.zeros(big.shape[:2],np.float32);RGB=np.zeros(big.shape,np.float32)
    hh=min(H,big.shape[0]-oy);ww=min(W,big.shape[1]-ox)
    RGB[oy:oy+hh,ox:ox+ww]=rgba[:hh,:ww,:3][...,::-1];A[oy:oy+hh,ox:ox+ww]=rgba[:hh,:ww,3]/255
    ov=enh.copy()
    cs,_=cv2.findContours((A>0.5).astype(np.uint8),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE)
    cv2.drawContours(ov,cs,-1,(0,0,255),1)
    bg=np.full(big.shape,(200,60,200),np.float32)  # magenta
    cut=(RGB*A[...,None]+bg*(1-A[...,None])).astype(np.uint8)
    cv2.putText(ov,str(k+1),(4,18),cv2.FONT_HERSHEY_SIMPLEX,0.6,(0,0,0),2)
    return np.hstack([enh if False else ov,cut])
ks=sorted(res)
per=int(sys.argv[3]) if len(sys.argv)>3 else 3
for i in range(0,len(ks),per):
    ps=[panel(k) for k in ks[i:i+per]]
    hm=max(p.shape[0] for p in ps)
    ps=[cv2.copyMakeBorder(p,0,hm-p.shape[0],0,6,cv2.BORDER_CONSTANT,value=(255,255,255)) for p in ps]
    cv2.imwrite(f'/tmp/shin/rv/{sys.argv[2]}_{i//per+1:02d}.png',np.hstack(ps))
print('done')
