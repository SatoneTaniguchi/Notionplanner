import cv2,numpy as np,pickle,sys,os,io,base64,json
from PIL import Image
from scipy.ndimage import binary_fill_holes
sys.path.insert(0,'/tmp/cin')
from boxes import B
import importlib, params; importlib.reload(params)
from params import *
_cwd=os.getcwd(); os.chdir('/tmp/stt'); sys.path.insert(0,'/tmp/stt')
from esr import up4
os.chdir(_cwd)
pk=cv2.imread('/tmp/cin/pk.png'); H,W=pk.shape[:2]
paper=np.load('/tmp/cin/lab_paper.npy')
lab=cv2.cvtColor(pk,cv2.COLOR_BGR2LAB).astype(np.float32)
dfull=np.sqrt(((lab-paper)**2).sum(2))
paperbgr=cv2.cvtColor(np.clip(paper,0,255).astype(np.uint8),cv2.COLOR_LAB2BGR)
e=lambda r:cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*int(r)+1,2*int(r)+1))
TRIMW=8; TRIMT=0
STK=pickle.load(open('/tmp/cin/stk.pkl','rb')); STK_R=8
SM=pickle.load(open('/tmp/cin/sam_cin.pkl','rb'))
def mask_of(k):
    mk,(X0,Y0),s,old=SM[k]; h,w=mk.shape
    mk=mk.copy()
    if k in MAN:
        mk[:]=0; cv2.fillPoly(mk,[np.array([[(x-X0)*s,(y-Y0)*s] for x,y in MAN[k]],np.int32)],1)
    for poly in CUTS.get(k,[]):
        pp=np.array([[(x-X0)*s,(y-Y0)*s] for x,y in poly],np.int32); cv2.fillPoly(mk,[pp],0)
    # STK_APPLY: ユーザーが赤線で示した「不要な影」の外側を削る（線ごとに法線方向で）
    if k in STK:
        ys_,xs_=np.nonzero(mk)
        if len(ys_):
            cx,cy=xs_.mean(),ys_.mean()
            gy,gx=np.mgrid[0:h,0:w].astype(np.float32)
            for arr in STK[k]:
                P=np.array([[(x_-X0)*s,(y_-Y0)*s] for x_,y_ in arr],np.float32)
                mu=P.mean(0); u,sv,vt=np.linalg.svd(P-mu,full_matrices=False)
                nrm=vt[1]
                if np.dot(mu-np.array([cx,cy]),nrm)<0: nrm=-nrm
                ras=np.zeros(mk.shape,np.uint8)
                for xx,yy in P.astype(int):
                    if 0<=xx<w and 0<=yy<h: ras[yy,xx]=1
                ras=cv2.dilate(ras,e(1.0*s))
                dist,lab_=cv2.distanceTransformWithLabels((1-ras).astype(np.uint8),cv2.DIST_L2,5,labelType=cv2.DIST_LABEL_PIXEL)
                idx=np.nonzero(ras); lbl2pt={}
                for yy,xx,lv in zip(idx[0],idx[1],lab_[idx]): lbl2pt[lv]=(xx,yy)
                LUT=np.array([lbl2pt.get(i,(0,0)) for i in range(int(lab_.max())+1)],np.float32)
                sx=LUT[lab_][...,0]; sy=LUT[lab_][...,1]
                proj=(gx-sx)*nrm[0]+(gy-sy)*nrm[1]
                rem=((dist<STK_R*s)&(proj>0.5*s))|(ras>0)
                mk=(mk&(~rem)).astype(np.uint8)
    if k not in NOCAP:
        sub=dfull[Y0:Y0+int(round(h/s)),X0:X0+int(round(w/s))]
        ct=((sub>CT.get(k,16))).astype(np.uint8)
        ct=cv2.resize(ct,(w,h),interpolation=cv2.INTER_NEAREST)&mk
        ct=cv2.morphologyEx(ct,cv2.MORPH_OPEN,e(1))
        if k in CLOSE:
            ct=cv2.morphologyEx(ct,cv2.MORPH_CLOSE,e(CLOSE[k]*s)); ct=binary_fill_holes(ct).astype(np.uint8)
        mk=(mk&cv2.dilate(ct,e(CAP.get(k,10)*s))).astype(np.uint8)
    if k not in NOSHADOW:
        sub=lab[Y0:Y0+int(round(h/s)),X0:X0+int(round(w/s))]; pp=paper[Y0:Y0+int(round(h/s)),X0:X0+int(round(w/s))]
        dl=sub[...,0]-pp[...,0]; ch=np.hypot(sub[...,1]-pp[...,1],sub[...,2]-pp[...,2])
        sh=((dl<-SHT.get(k,6))&(ch<SHC.get(k,8))).astype(np.uint8)
        sh=cv2.morphologyEx(sh,cv2.MORPH_OPEN,e(1))
        sh=cv2.resize(sh,(w,h),interpolation=cv2.INTER_NEAREST)
        n_,l_,st_,_=cv2.connectedComponentsWithStats(sh)
        big=np.zeros_like(sh)
        for i in range(1,n_):
            if st_[i,4]>=40*s*s: big[l_==i]=1
        if os.environ.get('SHDBG'): print(k+1,'shadow px',int(big.sum()/(s*s)))
        mk=(mk&(1-cv2.dilate(big,e(1*s)))).astype(np.uint8)
    for poly in ADD.get(k,[]):
        pp=np.array([[(x-X0)*s,(y-Y0)*s] for x,y in poly],np.int32); cv2.fillPoly(mk,[pp],1)
    ro=OPENR.get(k,2.5)
    if ro: mk=cv2.morphologyEx(mk,cv2.MORPH_OPEN,e(ro*s))
    r=ERODE.get(k,0)
    if r: mk=cv2.erode(mk,e(r*s))
    n,l,st,_=cv2.connectedComponentsWithStats(mk)
    if n>2: mk=(l==1+np.argmax(st[1:,4])).astype(np.uint8)
    mk=binary_fill_holes(mk).astype(np.uint8)
    full=cv2.GaussianBlur(mk.astype(np.float32),(0,0),SIG.get(k,1.5)*s)
    return (full>0.5).astype(np.uint8),(X0,Y0),s
def stage2(k,rimw=7,rimA=0.26,ai=None):
    mb0,(X0,Y0),s=mask_of(k)
    h0,w0=mb0.shape
    w=int(round(w0/s)); h=int(round(h0/s))
    crop=pk[Y0:Y0+h,X0:X0+w]
    a=cv2.resize(mb0.astype(np.float32),(w*2,h*2),interpolation=cv2.INTER_AREA)
    mb=(a>0.5).astype(np.uint8)
    # 外周の帯にある「台紙と同じ色」の画素を外す（白い縁の外にはみ出した台紙色を取る）
    dsub=cv2.resize(dfull[Y0:Y0+h,X0:X0+w],(w*2,h*2),interpolation=cv2.INTER_LINEAR)
    dsub=cv2.GaussianBlur(dsub,(0,0),1.5)
    band=mb&(1-cv2.erode(mb,e(TRIMW*2)))
    trayish=(dsub<TRIMT).astype(np.uint8)
    mb=(mb&(1-(band&trayish))).astype(np.uint8)
    mb=cv2.morphologyEx(mb,cv2.MORPH_OPEN,e(3))
    _n,_l,_st,_=cv2.connectedComponentsWithStats(mb)
    if _n>2: mb=(_l==1+np.argmax(_st[1:,4])).astype(np.uint8)
    mb=binary_fill_holes(mb).astype(np.uint8)
    a=cv2.GaussianBlur(mb.astype(np.float32),(0,0),2.0)
    mb=(a>0.5).astype(np.uint8)
    cu=cv2.resize(crop,(w*2,h*2),interpolation=cv2.INTER_CUBIC)
    if ai is None:
        ai=up4(crop); ai=cv2.resize(ai,(w*2,h*2),interpolation=cv2.INTER_AREA)
    if k in (13,14,15,16,17): ai=cu.copy()
    core=cv2.erode(mb,e(12))
    wint=cv2.GaussianBlur(core.astype(np.float32),(0,0),3.0)[...,None]
    Lai=cv2.cvtColor(ai,cv2.COLOR_BGR2GRAY).astype(np.float32); Lcu=cv2.cvtColor(cu,cv2.COLOR_BGR2GRAY).astype(np.float32)
    stain=((Lcu-Lai>20)&(Lcu>185)).astype(np.float32); stain=cv2.GaussianBlur(cv2.dilate(stain,np.ones((5,5))),(0,0),2.0)[...,None]
    wint=wint*(1-np.clip(stain,0,1))
    out=cu.astype(np.float32)*(1-wint)+ai.astype(np.float32)*wint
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
    return rgba,(X0+bx0/2,Y0+by0/2,(bx1-bx0)/2,(by1-by0)/2),ai
if __name__=='__main__':
    ks=[int(a)-1 for a in sys.argv[1:]] or range(len(B))
    P='/tmp/cin/res.pkl'; AIP='/tmp/cin/ai.pkl'
    res=pickle.load(open(P,'rb')) if os.path.exists(P) else {}
    AI=pickle.load(open(AIP,'rb')) if os.path.exists(AIP) else {}
    for k in ks:
        rgba,box,ai=stage2(k,ai=AI.get(k) if k in AI and AI[k].shape[:2]==(int(round(SM[k][0].shape[0]/SM[k][2]))*2,int(round(SM[k][0].shape[1]/SM[k][2]))*2) else None)
        AI[k]=ai; res[k]=(rgba,box)
        Image.fromarray(rgba,'RGBA').save(f'/tmp/cin/n_{k+1:02d}.png'); print(k+1,flush=True)
        pickle.dump(res,open(P,'wb')); pickle.dump(AI,open(AIP,'wb'))
