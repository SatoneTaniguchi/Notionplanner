import pickle,numpy as np,cv2
r=pickle.load(open('/tmp/cin/res_b.pkl','rb'))
def clean(rgba,iters=14,Lt=206,Ct=7):
    a=rgba.copy(); al=a[...,3]>128
    lab=cv2.cvtColor(a[...,:3][...,::-1].copy(),cv2.COLOR_BGR2LAB).astype(np.float32)
    L=lab[...,0]*100/255; C=np.hypot(lab[...,1]-128,lab[...,2]-128)
    gray=(C<Ct)&(L*255/100<Lt)
    cur=al.copy(); k=np.ones((3,3),np.uint8)
    for _ in range(iters):
        edge=cur&~(cv2.erode(cur.astype(np.uint8),k)>0)
        rm=edge&gray
        if rm.sum()==0: break
        cur&=~rm
    cur=cv2.morphologyEx(cur.astype(np.uint8),cv2.MORPH_OPEN,k)>0
    # keep largest comp
    n,l,st,_=cv2.connectedComponentsWithStats(cur.astype(np.uint8))
    if n>2: cur=l==(1+np.argmax(st[1:,4]))
    f=cv2.GaussianBlur(cur.astype(np.float32),(0,0),1.0)
    a[...,3]=np.minimum(a[...,3],(f*255).astype(np.uint8)); return a
out={}
for k,(a,box) in r.items():
    b=clean(a); out[k]=(b,box); print(k+1,int((a[...,3]>128).sum()),int((b[...,3]>128).sum()))
pickle.dump(out,open('/tmp/cin/res_c.pkl','wb'))
