import cv2,numpy as np,sys,os
sys.path.insert(0,'/tmp/hap'); os.chdir('/tmp/hap')
import finish
pk=finish.pk; S=4
def one(ks,out,pad=16):
    xs0=min(finish.B[k][0][0] for k in ks)-pad; ys0=min(finish.B[k][0][1] for k in ks)-pad
    xs1=max(finish.B[k][0][2] for k in ks)+pad; ys1=max(finish.B[k][0][3] for k in ks)+pad
    crop=pk[ys0:ys1,xs0:xs1]; big=cv2.resize(crop,None,fx=S,fy=S,interpolation=cv2.INTER_CUBIC)
    for k in ks:
        mk,(X0,Y0),s=finish.mask_of(k); h,w=mk.shape
        m=cv2.resize(mk,(int(round(w/s*S)),int(round(h/s*S))),interpolation=cv2.INTER_NEAREST)
        cs,_=cv2.findContours(m,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE)
        for c in cs: cv2.polylines(big,[c+np.array([[(X0-xs0)*S,(Y0-ys0)*S]])],True,(0,0,255),1)
    # grid ticks every 20 px
    for x in range((xs0//20+1)*20,xs1,20):
        cv2.line(big,((x-xs0)*S,0),((x-xs0)*S,12),(0,128,0),1); cv2.putText(big,str(x),((x-xs0)*S+2,24),cv2.FONT_HERSHEY_SIMPLEX,0.4,(0,128,0),1)
    for y in range((ys0//20+1)*20,ys1,20):
        cv2.line(big,(0,(y-ys0)*S),(12,(y-ys0)*S),(0,128,0),1); cv2.putText(big,str(y),(14,(y-ys0)*S+4),cv2.FONT_HERSHEY_SIMPLEX,0.4,(0,128,0),1)
    cv2.imwrite(out,big)
if __name__=='__main__':
    ks=[int(a)-1 for a in sys.argv[2:]]
    one(ks,sys.argv[1])
