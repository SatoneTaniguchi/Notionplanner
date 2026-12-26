import sys,json,io,base64,pickle
exec(open('lib.py').read())
sys.path.insert(0,'/tmp/stt')
from PIL import Image
from esr import up4
S=3
import importlib.util
src=open('/tmp/stt2/exp1.py').read().split("if __name__")[0].replace("exec(open('lib.py').read())","")
exec(src)
CUT={ # 0-based k : [polygons in pk coords] removed from mask
1:[[(265,172),(290,172),(290,205),(272,210),(266,200)]],
17:[[(472,622),(492,622),(492,664),(466,664),(470,655),(472,640)]],
19:[[(238,715),(255,715),(255,748),(246,748),(238,736)]],
21:[[(474,722),(492,722),(492,752),(470,752),(474,740)]],
24:[[(295,898.5),(309,898.5),(309,915),(295,915)],[(384,850),(410,850),(410,895),(365,895),(372,888),(381,882),(384,868)]],
26:[[(174,958),(200,958),(200,1030),(158,1030),(165,1018),(172,1006),(175,990),(175,972)]],
28:[[(324,1024),(352,1024),(352,1048),(320,1048)],[(298,917),(317,917),(317,936),(298,936)]],
29:[[(449,1024),(484,1024),(484,1048),(449,1048)]],
}
def clean(fg,k):
    fg=fg.astype(np.uint8)
    n,lab_,st,_=cv2.connectedComponentsWithStats(fg,8)
    if n>1:
        big=st[1:,4].max(); keep=np.zeros_like(fg)
        for i in range(1,n):
            if st[i,4]>=max(0.04*big,60): keep[lab_==i]=1
        fg=keep
    inv=1-fg; n,lab_,st,_=cv2.connectedComponentsWithStats(inv,4)
    for i in range(1,n):
        x,y,w,h,a=st[i]
        if a<250*S*S/9 and not(x==0 or y==0 or x+w>=fg.shape[1] or y+h>=fg.shape[0]): fg[lab_==i]=1
    f=cv2.GaussianBlur(fg.astype(np.float32),(0,0),S*0.55)
    m=(f>0.5).astype(np.uint8)
    m=cv2.morphologyEx(m,cv2.MORPH_OPEN,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(13,13)))
    return m
def one(k):
    big,fg,d,(x0,y0,x1,y1)=gc(k)
    for P in CUT.get(k,[]):
        pts=np.array([[(x-x0)*S,(y-y0)*S] for x,y in P],np.int32); cv2.fillPoly(fg,[pts],0)
    m3=clean(fg,k)
    h,w=(y1-y0),(x1-x0)
    crop=pk[y0:y1,x0:x1]
    cu=cv2.resize(crop,(w*2,h*2),interpolation=cv2.INTER_CUBIC)
    ai=up4(crop); ai=cv2.resize(ai,(w*2,h*2),interpolation=cv2.INTER_AREA)
    m2=cv2.resize(m3.astype(np.float32),(w*2,h*2),interpolation=cv2.INTER_AREA)
    mb=(m2>0.5).astype(np.uint8)
    core=cv2.erode(mb,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(25,25)))
    wint=cv2.GaussianBlur(core.astype(np.float32),(0,0),3.0)[...,None]
    Lai=cv2.cvtColor(ai,cv2.COLOR_BGR2GRAY).astype(np.float32); Lcu=cv2.cvtColor(cu,cv2.COLOR_BGR2GRAY).astype(np.float32)
    stain=((Lcu-Lai>20)&(Lcu>185)).astype(np.float32); stain=cv2.GaussianBlur(cv2.dilate(stain,np.ones((5,5))),(0,0),2.0)[...,None]
    wint=wint*(1-np.clip(stain,0,1))
    out=cu.astype(np.float32)*(1-wint)+ai.astype(np.float32)*wint
    # decontaminate edge: extend interior colour outwards
    inner=cv2.erode(mb,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(5,5))).astype(np.float32)
    num=cv2.GaussianBlur(out*inner[...,None],(0,0),3); den=cv2.GaussianBlur(inner,(0,0),3)[...,None]
    ext=num/(den+1e-4)
    out2=np.where(inner[...,None]>0,out,np.where(den>0.02,ext,out))
    # alpha
    a=cv2.GaussianBlur(mb.astype(np.float32),(0,0),0.9)
    dist=cv2.distanceTransform(1-mb,cv2.DIST_L2,5)
    d2=cv2.resize(dfull[y0:y1,x0:x1],(w*2,h*2),interpolation=cv2.INTER_CUBIC)
    rim=np.clip(1-dist/9,0,1)**2*0.30*np.clip((cv2.GaussianBlur(d2,(0,0),2)-5)/10,0,1)
    alpha=np.maximum(a,rim*(mb==0))
    rimcol=out2*0.45+255*0.55
    outf=np.where((mb==0)[...,None],np.where(a[...,None]>0.02,out2,rimcol),out2)
    A=(np.clip(alpha,0,1)*255).astype(np.uint8)
    ys2,xs2=np.where(A>6); bx0,bx1,by0,by1=xs2.min(),xs2.max()+1,ys2.min(),ys2.max()+1
    rgba=np.dstack([np.clip(outf,0,255).astype(np.uint8)[...,::-1],A])[by0:by1,bx0:bx1]
    return rgba,(x0+bx0/2,y0+by0/2,(bx1-bx0)/2,(by1-by0)/2)
if __name__=='__main__':
    ks=[int(a)-1 for a in sys.argv[1:]] or range(30)
    res=pickle.load(open('/tmp/stt2/res.pkl','rb')) if __import__('os').path.exists('/tmp/stt2/res.pkl') else {}
    for k in ks:
        res[k]=one(k); Image.fromarray(res[k][0],'RGBA').save(f'/tmp/stt2/n_{k+1:02d}.png'); print(k+1,flush=True)
    pickle.dump(res,open('/tmp/stt2/res.pkl','wb'))
