import cv2,numpy as np,pickle,sys
exec(open('lib.py').read().split("F=np.load")[0])
SM=pickle.load(open('sam_masks4.pkl','rb'))
e=lambda r:cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*r+1,2*r+1))
gray=cv2.cvtColor(pk,cv2.COLOR_BGR2GRAY).astype(np.float32)
mu=cv2.blur(gray,(7,7)); sd=np.sqrt(np.maximum(cv2.blur(gray*gray,(7,7))-mu*mu,0))
hsvS=hsv[...,1].astype(np.float32)
def flag(k,dth=9,sth=2.5,sat=40):
    mk,(X0,Y0)=SM[k]; h,w=mk.shape
    m1=(cv2.resize(mk,(w//4,h//4),interpolation=cv2.INTER_AREA)>0.5).astype(np.uint8)
    sl=(slice(Y0,Y0+m1.shape[0]),slice(X0,X0+m1.shape[1]))
    f=((dfull[sl]<dth)&(sd[sl]<sth)&(hsvS[sl]<sat)&(m1>0)).astype(np.uint8)
    f=cv2.morphologyEx(f,cv2.MORPH_OPEN,e(3))
    n,l,st,_=cv2.connectedComponentsWithStats(f)
    out=np.zeros_like(f)
    for i in range(1,n):
        if st[i,4]>=80: out[l==i]=1
    return m1,out,(X0,Y0)
if __name__=='__main__':
    outs=[]
    for k in [int(a)-1 for a in sys.argv[1:]]:
        m1,f,(X0,Y0)=flag(k)
        cr=pk[Y0:Y0+m1.shape[0],X0:X0+m1.shape[1]].copy()
        cr=cv2.resize(cr,None,fx=3,fy=3,interpolation=cv2.INTER_CUBIC)
        fb=cv2.resize(f,(cr.shape[1],cr.shape[0]),interpolation=cv2.INTER_NEAREST)>0
        cr[fb]=(0.4*cr[fb]+0.6*np.array([0,255,255])).astype(np.uint8)
        cs,_=cv2.findContours(cv2.resize(m1,(cr.shape[1],cr.shape[0]),interpolation=cv2.INTER_NEAREST),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE); cv2.drawContours(cr,cs,-1,(0,0,255),2)
        outs.append(cv2.resize(cr,None,fx=0.55,fy=0.55,interpolation=cv2.INTER_AREA))
    H=max(o.shape[0] for o in outs); outs=[np.pad(o,((0,H-o.shape[0]),(0,0),(0,0)),constant_values=255) for o in outs]
    cv2.imwrite('flag.png',np.hstack(outs))
