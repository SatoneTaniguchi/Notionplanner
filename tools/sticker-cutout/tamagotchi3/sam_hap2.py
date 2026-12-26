import cv2,numpy as np,pickle,sys
sys.path.insert(0,'/tmp/tm3')
from boxes import B
from ultralytics import SAM
from scipy.ndimage import binary_fill_holes
m=SAM('/tmp/stt2/mobile_sam.pt')
pk=cv2.imread('/tmp/tm3/pk.png'); H,W=pk.shape[:2]
paper=np.load('/tmp/tm3/lab_paper.npy')
lab=cv2.cvtColor(pk,cv2.COLOR_BGR2LAB).astype(np.float32)
d=np.sqrt(((lab-paper)**2).sum(2))
dm=(d>14).astype(np.uint8)
dm=cv2.morphologyEx(dm,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(7,7)))
e=lambda r:cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*r+1,2*r+1))
cent=[((b[0]+b[2])/2,(b[1]+b[3])/2) for b,_ in B]
from params import BOX,NEG

SM={}; out=[]
ks=[int(a)-1 for a in sys.argv[1:]] or range(len(B))
if sys.argv[1:] and __import__('os').path.exists('sam_hap.pkl'): SM=pickle.load(open('sam_hap.pkl','rb'))
for k in ks:
    (x0,y0,x1,y1),_n=B[k]
    if k in BOX: x0,y0,x1,y1=BOX[k]
    PADC=14
    X0,Y0,X1,Y1=x0-PADC,y0-PADC,x1+PADC,y1+PADC
    s=float(np.clip(800/max(X1-X0,Y1-Y0),3,5))
    cr=cv2.resize(pk[Y0:Y1,X0:X1],None,fx=s,fy=s,interpolation=cv2.INTER_CUBIC); h,w=cr.shape[:2]
    # reference mask: diff inside own box, filled
    ref=np.zeros(pk.shape[:2],np.uint8); ref[y0:y1,x0:x1]=dm[y0:y1,x0:x1]
    n,l,st,_=cv2.connectedComponentsWithStats(ref)
    if n>1:
        cx,cy=int(cent[k][0]),int(cent[k][1])
        lab_c=l[cy,cx]
        if lab_c==0: lab_c=1+np.argmax(st[1:,4])
        ref=(l==lab_c).astype(np.uint8)
    ref=binary_fill_holes(ref).astype(np.uint8)
    old=cv2.resize(ref[Y0:Y1,X0:X1],(w,h),interpolation=cv2.INTER_NEAREST)
    oa=old.sum()
    ys,xs=np.nonzero(cv2.erode(old,e(int(6*s))))
    rng=np.random.RandomState(k)
    if len(xs)==0: ys,xs=np.nonzero(old)
    idx=rng.choice(len(xs),min(5,len(xs)),replace=False)
    pos=[[float(xs[i]),float(ys[i])] for i in idx]
    neg=[]
    for j,(cx,cy) in enumerate(cent):
        if j==k: continue
        if x0-9<=cx<=x1+9 and y0-9<=cy<=y1+9:
            neg.append([(cx-X0)*s,(cy-Y0)*s])
    neg=neg+[[(px-X0)*s,(py-Y0)*s] for px,py in NEG.get(k,[])]
    cands=[]
    for P in (0,2,5):
        box=[(x0-P-X0)*s,(y0-P-Y0)*s,(x1+P-X0)*s,(y1+P-Y0)*s]
        for use in (0,1,2):
            kw=dict(bboxes=[box],verbose=False)
            if use==1: kw.update(points=[pos],labels=[[1]*len(pos)])
            if use==2 and neg: kw.update(points=[pos+neg],labels=[[1]*len(pos)+[0]*len(neg)])
            elif use==2: continue
            try: r=m(cr,**kw)[0]
            except Exception as ex: print('err',ex); continue
            mk=(r.masks.data.cpu().numpy()[0]>0).astype(np.uint8)
            cands.append((use,P,mk))
    best=None;bs=-1
    for use,P,mk in cands:
        a=mk.sum()
        if a>1.4*oa or a<0.7*oa: continue
        iou=(mk&old).sum()/((mk|old).sum()+1)
        if iou>bs: bs=iou;best=mk
    if best is None: best=old; print(k+1,'fallback',flush=True)
    lim=cv2.dilate(old,e(int(10*s)))
    mk=best&lim
    n,l,_,_=cv2.connectedComponentsWithStats(mk)
    if n>2: mk=(l==1+np.argmax([(l==i).sum() for i in range(1,n)])).astype(np.uint8)
    SM[k]=(mk,(X0,Y0),s,old); print(k+1,round(bs,2),len(neg),flush=True)
    pickle.dump(SM,open('sam_hap.pkl','wb'))
