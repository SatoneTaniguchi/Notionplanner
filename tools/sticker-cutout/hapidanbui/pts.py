import cv2,numpy as np,pickle,sys
sys.path.insert(0,'/tmp/hap')
from boxes import B
from ultralytics import SAM
m=SAM('/tmp/stt2/mobile_sam.pt')
pk=cv2.imread('/tmp/hap/pk.png'); H,W=pk.shape[:2]
paper=np.load('/tmp/hap/lab_paper.npy'); lab=cv2.cvtColor(pk,cv2.COLOR_BGR2LAB).astype(np.float32)
d=np.sqrt(((lab-paper)**2).sum(2))
e=lambda r:cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*int(r)+1,2*int(r)+1))
R={}; tiles=[]
for a in sys.argv[1:]:
    k=int(a)-1; (x0,y0,x1,y1),_=B[k]
    PADC=14; X0,Y0,X1,Y1=x0-PADC,y0-PADC,x1+PADC,y1+PADC
    s=4.0
    cr=cv2.resize(pk[Y0:Y1,X0:X1],None,fx=s,fy=s,interpolation=cv2.INTER_CUBIC); h,w=cr.shape[:2]
    sub=d[Y0:Y1,X0:X1]; L=lab[Y0:Y1,X0:X1,0]
    inb=np.zeros(sub.shape,np.uint8); inb[PADC:PADC+(y1-y0),PADC:PADC+(x1-x0)]=1
    fg=(((sub>30)|(L>222))&(inb>0)).astype(np.uint8); fg=cv2.morphologyEx(fg,cv2.MORPH_OPEN,e(1)); fg=cv2.erode(fg,e(4))
    n,l,st,_=cv2.connectedComponentsWithStats(fg)
    keep=np.zeros_like(fg)
    for i in range(1,n):
        if st[i,4]>=25: keep[l==i]=1
    ys,xs=np.nonzero(keep); rng=np.random.RandomState(k)
    P=np.stack([xs,ys],1).astype(np.float32); sel=[int(rng.randint(len(P)))]
    dm=np.linalg.norm(P-P[sel[0]],axis=1)
    for _ in range(17):
        j=int(dm.argmax()); sel.append(j); dm=np.minimum(dm,np.linalg.norm(P-P[j],axis=1))
    pos=[[P[i][0]*s,P[i][1]*s] for i in sel]
    # negatives: tray pixels (d<3), eroded, inside padded box but outside the sticker area dilated
    bgm=((sub<3.5)).astype(np.uint8); bgm=cv2.erode(bgm,e(2))
    near=cv2.dilate(keep,e(7)); bgm[near>0]=0
    ys,xs=np.nonzero(bgm); ii=rng.choice(len(xs),min(14,len(xs)),replace=False); neg=[[xs[i]*s,ys[i]*s] for i in ii]
    box=[(x0-X0)*s,(y0-Y0)*s,(x1-X0)*s,(y1-Y0)*s]
    r=m(cr,bboxes=[box],points=[pos+neg],labels=[[1]*len(pos)+[0]*len(neg)],verbose=False)[0]
    mk=(r.masks.data.cpu().numpy()[0]>0).astype(np.uint8); R[k]=(mk,(X0,Y0),s)
    t=cr.copy(); cs,_=cv2.findContours(mk,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE)
    for c in cs: cv2.polylines(t,[c],True,(0,0,255),2)
    for p in pos: cv2.circle(t,(int(p[0]),int(p[1])),4,(0,255,0),-1)
    for p in neg: cv2.circle(t,(int(p[0]),int(p[1])),4,(255,0,0),-1)
    tiles.append(cv2.resize(t,(300,int(300*h/w))))
hh=max(t.shape[0] for t in tiles); tiles=[np.pad(t,((0,hh-t.shape[0]),(0,0),(0,0))) for t in tiles]
rows=[np.hstack(tiles[i:i+4]+[np.zeros_like(tiles[0])]*(4-len(tiles[i:i+4]))) for i in range(0,len(tiles),4)]
cv2.imwrite('/tmp/hap/pts.png',np.vstack(rows)); pickle.dump(R,open('/tmp/hap/pts.pkl','wb'))
