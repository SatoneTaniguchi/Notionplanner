import cv2,numpy as np,pickle,sys
res=pickle.load(open(sys.argv[1],'rb'));pk=cv2.imread('/tmp/shin/pk.png')
S=3
def panel(k):
    rgba,(x0,y0,w,h)=res[k]
    M=18;X0=int(round(x0))-M;Y0=int(round(y0))-M;cw=int(round(w))+2*M;ch=int(round(h))+2*M
    crop=pk[Y0:Y0+ch,X0:X0+cw]
    big=cv2.resize(crop,None,fx=S,fy=S,interpolation=cv2.INTER_CUBIC)
    r=cv2.resize(rgba,None,fx=S/2,fy=S/2,interpolation=cv2.INTER_LINEAR)
    A=np.zeros(big.shape[:2],np.float32)
    oy=int(round((y0-Y0)*S));ox=int(round((x0-X0)*S))
    hh=min(r.shape[0],big.shape[0]-oy);ww=min(r.shape[1],big.shape[1]-ox)
    A[oy:oy+hh,ox:ox+ww]=r[:hh,:ww,3]/255
    cs,_=cv2.findContours((A>0.5).astype(np.uint8),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE)
    ov=big.copy()
    g0x=(X0//20+1)*20;g0y=(Y0//20+1)*20
    for gx in range(g0x,X0+cw,20):
        x=(gx-X0)*S;cv2.line(ov,(x,0),(x,ov.shape[0]),(120,170,120),1);cv2.putText(ov,str(gx),(x+1,10),cv2.FONT_HERSHEY_SIMPLEX,0.33,(0,90,0),1)
    for gy in range(g0y,Y0+ch,20):
        y=(gy-Y0)*S;cv2.line(ov,(0,y),(ov.shape[1],y),(120,170,120),1);cv2.putText(ov,str(gy),(1,y-2),cv2.FONT_HERSHEY_SIMPLEX,0.33,(0,90,0),1)
    cv2.drawContours(ov,cs,-1,(0,0,255),1)
    cv2.putText(ov,'#%d'%(k+1),(ov.shape[1]-50,ov.shape[0]-6),cv2.FONT_HERSHEY_SIMPLEX,0.6,(255,0,0),2)
    return ov
ks=[int(a)-1 for a in sys.argv[3:]]
ps=[panel(k) for k in ks];hm=max(p.shape[0] for p in ps)
ps=[cv2.copyMakeBorder(p,0,hm-p.shape[0],0,6,cv2.BORDER_CONSTANT,value=(255,255,255)) for p in ps]
cv2.imwrite(sys.argv[2],np.hstack(ps))
