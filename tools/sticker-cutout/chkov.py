import cv2,numpy as np,pickle,sys
res=pickle.load(open('res5.pkl','rb')); pk=cv2.imread('/tmp/stt/pk.png')
outs=[]
for k in [int(a)-1 for a in sys.argv[2:]]:
    rgba,(x,y,w,h)=res[k]; H2,W2=rgba.shape[:2]
    cr=cv2.warpAffine(pk,np.float32([[2,0,-2*x],[0,2,-2*y]]),(W2,H2),flags=cv2.INTER_CUBIC)
    for thr,col in ((20,(0,0,255)),(128,(0,160,0))):
        cs,_=cv2.findContours((rgba[...,3]>thr).astype(np.uint8),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE); cv2.drawContours(cr,cs,-1,col,1)
    outs.append(cv2.resize(cr,None,fx=1.6,fy=1.6))
H=max(o.shape[0] for o in outs);outs=[np.pad(o,((0,H-o.shape[0]),(0,0),(0,0)),constant_values=255) for o in outs]
cv2.imwrite(sys.argv[1],np.hstack(outs))
