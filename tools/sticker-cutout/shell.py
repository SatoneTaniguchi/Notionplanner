import cv2,numpy as np,pickle
exec(open('flag.py').read().split("if __name__")[0])
def content(k,t=16):
    m1,_,(X0,Y0)=flag(k)
    sl=(slice(Y0,Y0+m1.shape[0]),slice(X0,X0+m1.shape[1]))
    ct=((dfull[sl]>t)&(m1>0)).astype(np.uint8)
    ct=cv2.morphologyEx(ct,cv2.MORPH_OPEN,e(1))
    return m1,ct,(X0,Y0)
if __name__=='__main__':
    for k in range(30):
        m1,ct,_=content(k)
        dist=cv2.distanceTransform(1-ct,cv2.DIST_L2,3)
        bd=m1-cv2.erode(m1,e(1)); v=dist[bd>0]
        print(k+1,'p50 %.1f p90 %.1f p99 %.1f max %.1f'%(np.percentile(v,50),np.percentile(v,90),np.percentile(v,99),v.max()), 'CLEAN' if k+1 in (14,20,26) else '')
