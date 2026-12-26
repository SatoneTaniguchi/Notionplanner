import cv2,numpy as np,pickle
from ultralytics import SAM
m=SAM('/tmp/sam/mobile_sam.pt')
pk=cv2.imread('/tmp/stt/pk.png'); c=pickle.load(open('cache3.pkl','rb'))
SM={}; out=[]
e=lambda r:cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*r+1,2*r+1))
for k in range(30):
    x0,y0,x1,y1=[int(v) for v in c[k]['box']]
    X0,Y0,X1,Y1=x0-14,y0-14,x1+14,y1+14
    cr=cv2.resize(pk[Y0:Y1,X0:X1],None,fx=4,fy=4,interpolation=cv2.INTER_CUBIC); h,w=cr.shape[:2]
    old=np.zeros((h,w),np.uint8)
    g=cv2.resize((c[k]['m3']>0).astype(np.uint8),((x1-x0)*4,(y1-y0)*4),interpolation=cv2.INTER_NEAREST)
    old[(y0-Y0)*4:(y0-Y0)*4+g.shape[0],(x0-X0)*4:(x0-X0)*4+g.shape[1]]=g
    oa=old.sum()
    ys,xs=np.nonzero(cv2.erode(old,e(24)))
    rng=np.random.RandomState(k); idx=rng.choice(len(xs),min(5,len(xs)),replace=False)
    pos=[[float(xs[i]),float(ys[i])] for i in idx]
    cands=[]
    for P in (0,2,5,9):
        box=[(x0-P-X0)*4,(y0-P-Y0)*4,(x1+P-X0)*4,(y1+P-Y0)*4]
        for use in (0,1):
            kw=dict(bboxes=[box],verbose=False)
            if use: kw.update(points=[pos],labels=[[1]*len(pos)])
            try: r=m(cr,**kw)[0]
            except Exception as ex: continue
            mk=(r.masks.data.cpu().numpy()[0]>0).astype(np.uint8)
            cands.append(mk)
    best=None;bs=-1
    for mk in cands:
        a=mk.sum()
        if a>1.5*oa or a<0.8*oa: continue
        iou=(mk&old).sum()/((mk|old).sum()+1)
        if iou>bs: bs=iou;best=mk
    if best is None: best=old; print(k+1,'fallback')
    lim=cv2.dilate(old,e(64))
    mk=best&lim
    n,l,_,_=cv2.connectedComponentsWithStats(mk); 
    if n>1: mk=(l==1+np.argmax([ (l==i).sum() for i in range(1,n)])).astype(np.uint8)
    SM[k]=(mk,(X0,Y0)); print(k+1,round(bs,2),flush=True)
    o=cr.copy(); cs,_=cv2.findContours(mk,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE); cv2.drawContours(o,cs,-1,(0,0,255),3)
    cv2.putText(o,str(k+1),(8,40),0,1.4,(255,0,0),3); out.append(cv2.resize(o,None,fx=0.3,fy=0.3,interpolation=cv2.INTER_AREA))
pickle.dump(SM,open('sam_masks4.pkl','wb'))
for s,(a,b) in enumerate(((0,10),(10,20),(20,30))):
    sub=out[a:b]; H=max(i.shape[0] for i in sub);W=max(i.shape[1] for i in sub)
    sub=[np.pad(i,((0,H-i.shape[0]),(0,W-i.shape[1]),(0,0)),constant_values=255) for i in sub]
    cv2.imwrite(f'so{s+1}.png',np.vstack([np.hstack(sub[:5]),np.hstack(sub[5:])]))
