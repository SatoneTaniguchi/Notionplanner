import pickle,cv2,numpy as np,sys
src=open('build3.py').read().split("if __name__=='__main__'")[0]
exec(src)
print(pk.shape)
c=pickle.load(open('cache3.pkl','rb'))
def reg(img,k,out):
    x0,y0,x1,y1=[int(v) for v in c[k]['box']]
    cx,cy=(x0+x1)//2,(y0+y1)//2
    R=330
    ax0,ay0=max(0,cx-R),max(0,cy-R)
    ref=pk[ay0:cy+R,ax0:cx+R]
    im=cv2.imread(img)
    print(k,im.shape,ref.shape)
    sift=cv2.SIFT_create(4000)
    g1=cv2.cvtColor(im,cv2.COLOR_BGR2GRAY);g2=cv2.cvtColor(ref,cv2.COLOR_BGR2GRAY)
    # red mask removal
    hsv=cv2.cvtColor(im,cv2.COLOR_BGR2HSV)
    red=((hsv[...,0]<8)|(hsv[...,0]>170))&(hsv[...,1]>150)&(hsv[...,2]>80)
    red=cv2.dilate(red.astype(np.uint8),np.ones((9,9),np.uint8))
    k1,d1=sift.detectAndCompute(g1,(1-red).astype(np.uint8)*255)
    k2,d2=sift.detectAndCompute(g2,None)
    m=cv2.BFMatcher().knnMatch(d1,d2,k=2)
    good=[a for a,b in m if a.distance<0.75*b.distance]
    print('good',len(good))
    A=np.float32([k1[a.queryIdx].pt for a in good]);B=np.float32([k2[a.trainIdx].pt for a in good])
    H,inl=cv2.estimateAffinePartial2D(A,B,ransacReprojThreshold=4)
    print('inl',int(inl.sum()),H)
    # red curve pixels -> ref coords -> pk coords
    ys,xs=np.nonzero(red_raw(im))
    P=np.stack([xs,ys],1).astype(np.float32)
    Q=cv2.transform(P[None],H)[0]+np.float32([ax0,ay0])
    pickle.dump(Q,open(out,'wb'))
    # warp preview
    w=cv2.warpAffine(im,H,(ref.shape[1],ref.shape[0]))
    ov=ref.copy(); r=cv2.warpAffine(red_raw(im).astype(np.uint8),H,(ref.shape[1],ref.shape[0]),flags=cv2.INTER_NEAREST)
    ov[r>0]=(0,0,255)
    cv2.imwrite(out.replace('.pkl','.png'),ov)
def red_raw(im):
    hsv=cv2.cvtColor(im,cv2.COLOR_BGR2HSV)
    return ((hsv[...,0]<8)|(hsv[...,0]>170))&(hsv[...,1]>150)&(hsv[...,2]>80)
reg('/mnt/user-data/uploads/920781cb-image.jpg',8,'red9.pkl')
reg('/mnt/user-data/uploads/5dcaf5cf-image.jpg',25,'red26.pkl')
