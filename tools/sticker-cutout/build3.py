import sys,pickle,os
exec(open('build2.py').read().rsplit("if __name__==",1)[0])
CACHE='/tmp/stt2/cache3.pkl'
def stage1(k):
    big,fg,d,(x0,y0,x1,y1)=gc(k)
    for P in CUT.get(k,[]):
        pts=np.array([[(x-x0)*S,(y-y0)*S] for x,y in P],np.int32); cv2.fillPoly(fg,[pts],0)
    m3=clean(fg,k)
    h,w=(y1-y0),(x1-x0)
    crop=pk[y0:y1,x0:x1]
    ai=up4(crop); ai=cv2.resize(ai,(w*2,h*2),interpolation=cv2.INTER_AREA)
    return dict(m3=m3,ai=ai,box=(x0,y0,x1,y1))
def smooth_mask(m3,sig=5.0,ss=4,out_scale=2.0/3.0):
    """m3: uint8 mask at S=3 scale -> smoothed antialiased float mask at 2x scale"""
    H3,W3=m3.shape
    cs,hier=cv2.findContours(m3,cv2.RETR_CCOMP,cv2.CHAIN_APPROX_NONE)
    Ho,Wo=int(round(H3*out_scale)),int(round(W3*out_scale))
    canvas=np.zeros((Ho*ss,Wo*ss),np.uint8)
    from scipy.ndimage import gaussian_filter1d
    def sm(c):
        p=c[:,0,:].astype(np.float32)
        if len(p)<12: return None
        # resample by arclength at 1px
        d=np.r_[0,np.cumsum(np.hypot(*np.diff(np.r_[p,p[:1]],axis=0).T))]
        L=d[-1]; n=max(16,int(L))
        t=np.linspace(0,L,n,endpoint=False)
        pp=np.r_[p,p[:1]]
        x=np.interp(t,d,pp[:,0]); y=np.interp(t,d,pp[:,1])
        x=gaussian_filter1d(x,sig,mode='wrap'); y=gaussian_filter1d(y,sig,mode='wrap')
        return np.stack([x,y],1)
    order=sorted(range(len(cs)),key=lambda i:(0 if hier[0][i][3]<0 else 1))
    for i in order:
        s=sm(cs[i])
        if s is None: continue
        pts=np.round((s+0.5)*out_scale*ss-0.5).astype(np.int32)
        cv2.fillPoly(canvas,[pts],255 if hier[0][i][3]<0 else 0)
    return cv2.resize(canvas,(Wo,Ho),interpolation=cv2.INTER_AREA).astype(np.float32)/255.0
MAN={8:[(196,369),(206,371),(213,377),(217,386),(220,396),(224,404),(225,414),(231,422),(232,432),(231,444),(228,454),(221,461),(210,465),(198,466),(186,464),(176,458),(169,450),(167,438),(168,428),(172,420),(177,413),(176,402),(180,393),(184,383),(189,375)],
14:[(430,476),(440,476),(447,481),(450,490),(453,500),(456,512),(458,522),(463,532),(465,542),(463,552),(458,558),(457,568),(458,578),(458,587),(450,593),(438,595),(425,594),(417,591),(415,582),(415,570),(412,560),(407,552),(405,542),(407,532),(412,522),(415,512),(418,500),(420,488),(424,480)],
25:[(432,822),(445,826),(450,836),(455,850),(460,862),(465,872),(466,885),(468,895),(465,905),(460,915),(452,924),(442,929),(430,931),(418,930),(408,925),(402,915),(399,903),(398,892),(402,882),(408,874),(412,862),(414,850),(418,838),(424,826)],
27:[(198,907),(210,906),(222,907),(228,915),(232,925),(238,935),(240,948),(243,958),(246,970),(246,985),(243,995),(240,1005),(236,1013),(228,1018),(215,1021),(200,1021),(190,1018),(184,1010),(182,998),(180,990),(176,982),(172,972),(171,960),(174,948),(180,940),(185,930),(190,918)]}
def manual(k,c):
    x0,y0,x1,y1=c['box']; m3=c['m3']; H3,W3=m3.shape
    pg=np.zeros((H3,W3),np.uint8)
    pts=np.array([[(px-x0)*3,(py-y0)*3] for px,py in MAN[k]],np.int32)
    cv2.fillPoly(pg,[pts],1)
    near=cv2.dilate(pg,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(9,9)))
    return np.maximum(pg,(m3>0).astype(np.uint8)&near)*255 if m3.max()>1 else np.maximum(pg,m3&near)
def stage2(k,c,rimw=7,rimA=0.26,sig=5.0):
    x0,y0,x1,y1=c['box']; h,w=y1-y0,x1-x0
    a=smooth_mask(manual(k,c) if k in MAN else c['m3'],sig)
    a=a[:h*2,:w*2]
    if a.shape!=(h*2,w*2):
        a=cv2.resize(a,(w*2,h*2))
    mb=(a>0.5).astype(np.uint8)
    crop=pk[y0:y1,x0:x1]
    cu=cv2.resize(crop,(w*2,h*2),interpolation=cv2.INTER_CUBIC); ai=c['ai']
    core=cv2.erode(mb,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(25,25)))
    wint=cv2.GaussianBlur(core.astype(np.float32),(0,0),3.0)[...,None]
    Lai=cv2.cvtColor(ai,cv2.COLOR_BGR2GRAY).astype(np.float32); Lcu=cv2.cvtColor(cu,cv2.COLOR_BGR2GRAY).astype(np.float32)
    stain=((Lcu-Lai>20)&(Lcu>185)).astype(np.float32); stain=cv2.GaussianBlur(cv2.dilate(stain,np.ones((5,5))),(0,0),2.0)[...,None]
    wint=wint*(1-np.clip(stain,0,1))
    out=cu.astype(np.float32)*(1-wint)+ai.astype(np.float32)*wint
    inner=cv2.erode(mb,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(5,5))).astype(np.float32)
    num=cv2.GaussianBlur(out*inner[...,None],(0,0),3); den=cv2.GaussianBlur(inner,(0,0),3)[...,None]
    ext=num/(den+1e-4)
    out2=np.where(inner[...,None]>0,out,np.where(den>0.02,ext,out))
    # uniform soft rim from the smooth mask itself
    dist=cv2.distanceTransform((a<0.5).astype(np.uint8),cv2.DIST_L2,5)
    rim=np.clip(1-dist/(rimw*2),0,1)**2*rimA
    alpha=np.maximum(a,rim*(a<0.5))
    rimcol=out2*0.4+255*0.6
    outf=np.where((a<0.5)[...,None],rimcol,out2)
    A=(np.clip(alpha,0,1)*255).astype(np.uint8)
    ys2,xs2=np.where(A>6); bx0,bx1,by0,by1=xs2.min(),xs2.max()+1,ys2.min(),ys2.max()+1
    rgba=np.dstack([np.clip(outf,0,255).astype(np.uint8)[...,::-1],A])[by0:by1,bx0:bx1]
    return rgba,(x0+bx0/2,y0+by0/2,(bx1-bx0)/2,(by1-by0)/2)
if __name__=='__main__':
    cmd=sys.argv[1]
    if cmd=='s1':
        cache=pickle.load(open(CACHE,'rb')) if os.path.exists(CACHE) else {}
        for k in range(30):
            if k in cache: continue
            cache[k]=stage1(k); pickle.dump(cache,open(CACHE,'wb')); print(k+1,flush=True)
    else:
        cache=pickle.load(open(CACHE,'rb')); res={}
        sig=float(sys.argv[2]) if len(sys.argv)>2 else 5.0
        for k in range(30):
            res[k]=stage2(k,cache[k],sig=sig)
            Image.fromarray(res[k][0],'RGBA').save(f'/tmp/stt2/m_{k+1:02d}.png')
        pickle.dump(res,open('/tmp/stt2/res3.pkl','wb')); print('ok')
