import pickle,cv2,numpy as np,sys,os
from PIL import Image
src=open('build3.py').read().split("if __name__=='__main__'")[0]
exec(src)
c=pickle.load(open('cache3.pkl','rb'))
SM=pickle.load(open('sam_masks4.pkl','rb'))
sys.argv_=sys.argv
from shell import content,e
CUTS={6:[[(340,255),(500,255),(500,287),(466,287),(460,282),(445,282),(437,287),(425,295),(410,295),(395,295),(382,283),(372,280),(362,284),(352,298),(340,298)],[(464,285),(490,285),(490,340),(464,340)]],
3:[[(464,176),(490,176),(490,215),(464,215)],[(471,215),(490,215),(490,280),(471,280)],[(466,271),(490,271),(490,280),(466,280)]],
15:[[(81,590),(127,590),(127,631),(81,631)]],
21:[[(398,675),(480,675),(480,697),(452,697),(452,716),(440,718),(428,716),(415,712),(408,704),(405,697)],[(472,695),(490,695),(490,770),(466,770),(466,812),(490,812)],[(441,763),(458,759),(475,761),(475,780),(462,781),(452,779),(441,777)]],
24:[[(388,830),(420,830),(420,880),(388,880)],[(347,840),(366,828),(366,862),(358,856),(350,852)]],
25:[[(390,836),(409,836),(409,868),(398,868)],[(463,850),(480,850),(480,905),(463,905)]],
29:[[(370,900),(480,900),(480,944),(470,943),(463,934),(437,930),(430,933),(413,923),(405,926),(390,926),(379,944),(370,944)],[(350,930),(379,930),(379,950),(380,975),(382,990),(388,998),(385,1010),(350,1010)],[(462,990),(490,990),(490,1040),(462,1040)],[(474,965),(490,965),(490,990),(466,990)]],
11:[[(40,455),(97,455),(97,490),(82,491),(70,491),(60,493),(45,493),(40,493)],[(44,535),(58,535),(63,545),(60,552),(44,552)]],
23:[[(197,879),(228,879),(228,896),(197,896)]],
22:[[(30,838),(43,838),(45,850),(44,870),(48,885),(56,897),(60,905),(30,905)],[(40,897),(72,897),(72,912),(40,912)]]}
SIG={11:10,22:10,21:9,23:11,29:9}; SIG.update({2:12,8:4,25:4})
ERODE={11:1.5,18:1.5,24:1.5,25:2.5,21:2.0,22:1.5,29:2.5}; ERODE.update({2:1.5,8:0,25:0}); ERODE.pop(25,None); ERODE[25]=0; PROT=set(); USER={8,25}
def m3_of(k):
    mk,(X0,Y0)=SM[k]; x0,y0,x1,y1=[int(v) for v in c[k]['box']]
    # sam mask is 4x of crop starting X0,Y0 ; take box region, resample to 3x
    mk=mk.copy()
    for poly in ([] if (os.environ.get('NOCUT') or k in USER) else CUTS.get(k,[])):
        pp=np.array([[(x-X0)*4,(y-Y0)*4] for x,y in poly],np.int32); cv2.fillPoly(mk,[pp],0)
    try:
        m1_,ct_,_o=content(k)
        lim_=cv2.dilate(ct_,e(10)); lim4=cv2.resize(lim_,(mk.shape[1],mk.shape[0]),interpolation=cv2.INTER_NEAREST)
        mk=(mk&lim4).astype(np.uint8)
    except Exception as ex: print('limit skip',k,ex)
    mk0=mk.copy()
    r=0 if os.environ.get('NOCUT') else ERODE.get(k,0)
    if r: mk=cv2.erode(mk,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*int(r*4)+1,)*2))
    n,l,st,_=cv2.connectedComponentsWithStats(mk)
    if n>2: mk=(l==1+np.argmax(st[1:,4])).astype(np.uint8)
    full=cv2.GaussianBlur(mk.astype(np.float32),(0,0),SIG.get(k,6))   # smooth at 4x
    if k in PROT:
        try:
            _m1,_ct,_o=content(k)
            pr=cv2.dilate(_ct,e(3)); pr4=cv2.resize(pr,(mk.shape[1],mk.shape[0]),interpolation=cv2.INTER_NEAREST)
            full=np.maximum(full,cv2.GaussianBlur((pr4&mk0).astype(np.float32),(0,0),3))
        except Exception as ex: print('prot skip',k,ex)
    ys,xs=np.nonzero(full>0.5)
    ext=(x0-(X0+xs.min()/4),(X0+xs.max()/4)-x1,y0-(Y0+ys.min()/4),(Y0+ys.max()/4)-y1)
    M=np.float32([[3/4,0,-(x0-X0)*3],[0,3/4,-(y0-Y0)*3]])
    m=cv2.warpAffine(full,M,((x1-x0)*3,(y1-y0)*3),flags=cv2.INTER_AREA)
    return (m>0.5).astype(np.uint8),ext
if __name__=='__main__':
    ks=[int(a) for a in sys.argv[1:]] or list(range(30))
    res=pickle.load(open('res5.pkl','rb')) if os.path.exists('res5.pkl') and sys.argv[1:] else {}
    for k in ks:
        mk,ext=m3_of(k)
        if max(ext)>0.5: print('beyond box',k+1,[round(v,1) for v in ext])
        cc=dict(c[k]); cc['m3']=mk; MAN.pop(k,None)
        res[k]=stage2(k,cc,sig=1.5)
        Image.fromarray(res[k][0],'RGBA').save((f'a5_{k+1:02d}.png' if os.environ.get('NOCUT') else f'n5_{k+1:02d}.png'))
    pickle.dump(res,open('res5auto.pkl' if os.environ.get('NOCUT') else 'res5.pkl','wb')); print('done')
