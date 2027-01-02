import cv2,numpy as np,pickle
r=pickle.load(open('/tmp/shin/res3.pkl','rb'))
out={}
def gk(s):return int(s*6)|1
for k,(a,b) in sorted(r.items()):
    H,W=a.shape[:2];P=40
    A=np.pad(a,((P,P),(P,P),(0,0)))
    al=A[...,3]
    m=(al>127).astype(np.uint8)
    rgb=A[...,:3]
    hsv=cv2.cvtColor(rgb,cv2.COLOR_RGB2HSV).astype(int);L=cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY).astype(int)
    prot=((((hsv[...,1]>70)&(hsv[...,2]>60))|(L<90))&(m>0)).astype(np.uint8)
    prot=cv2.morphologyEx(prot,cv2.MORPH_OPEN,np.ones((3,3),np.uint8))
    prot=cv2.dilate(prot,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(9,9)))
    # 4x supersample smooth
    S=2
    mb=cv2.resize(m*255,None,fx=S,fy=S,interpolation=cv2.INTER_LINEAR).astype(np.float32)/255
    e=cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(13*S+1,13*S+1))
    mb=cv2.morphologyEx((mb>0.5).astype(np.uint8),cv2.MORPH_CLOSE,e)
    mb=cv2.morphologyEx(mb,cv2.MORPH_OPEN,e).astype(np.float32)
    mb=cv2.GaussianBlur(mb,(0,0),7*S)
    sm=(mb>0.47).astype(np.uint8)
    pb=cv2.resize(prot,None,fx=S,fy=S,interpolation=cv2.INTER_NEAREST)
    sm=np.maximum(sm,pb)
    sm=cv2.GaussianBlur(sm.astype(np.float32),(0,0),1.6*S)   # soft antialiased edge
    na=cv2.resize(sm,(A.shape[1],A.shape[0]),interpolation=cv2.INTER_AREA)
    # keep largest comp
    bin_=(na>0.5).astype(np.uint8);n,l,st,_=cv2.connectedComponentsWithStats(bin_)
    if n>2:
        keep=1+np.argmax(st[1:,4]);na=na*np.isin(l,[keep,0]).astype(np.float32)*(1) ; na[(l!=keep)&(l!=0)]=0
    newA=np.clip(na*255,0,255).astype(np.uint8)
    # colours: inpaint where new alpha present but old alpha weak
    need=((newA>8)&(al<140)).astype(np.uint8)
    if need.sum():
        src=cv2.cvtColor(rgb,cv2.COLOR_RGB2BGR)
        bad=cv2.dilate(need,np.ones((3,3),np.uint8))
        src2=src.copy();src2[(al<140)]=0
        ink=cv2.inpaint(src2,(al<140).astype(np.uint8)*255*((cv2.dilate(newA,np.ones((9,9),np.uint8))>8)),5,cv2.INPAINT_TELEA)
        rgb=cv2.cvtColor(ink,cv2.COLOR_BGR2RGB)*1
        rgb=np.where((al>=140)[...,None],A[...,:3],rgb)
    res=np.dstack([rgb,newA])
    ys,xs=np.where(newA>0)
    y1,y2,x1,x2=ys.min(),ys.max()+1,xs.min(),xs.max()+1
    res=res[y1:y2,x1:x2]
    x0,y0=b[0],b[1]
    nb=(x0+(x1-P)/2,y0+(y1-P)/2,(x2-x1)/2,(y2-y1)/2)
    out[k]=(res,nb)
pickle.dump(out,open('/tmp/shin/res4.pkl','wb'))
print(len(out))
