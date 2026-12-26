import cv2,numpy as np,pickle,sys
pk=cv2.imread('/tmp/stt/pk.png'); SM=pickle.load(open('sam_masks4.pkl','rb'))
for k in [int(a) for a in sys.argv[1:]]:
    mk,(X0,Y0)=SM[k]; h,w=mk.shape
    cr=cv2.resize(pk[Y0:Y0+h//4,X0:X0+w//4],None,fx=6,fy=6,interpolation=cv2.INTER_CUBIC)
    m6=cv2.resize(mk,(cr.shape[1],cr.shape[0]),interpolation=cv2.INTER_NEAREST)
    cs,_=cv2.findContours(m6,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE); cv2.drawContours(cr,cs,-1,(0,0,255),2)
    for x in range((X0//10+1)*10,X0+w//4,10):
        px=(x-X0)*6; cv2.line(cr,(px,0),(px,cr.shape[0]),(0,160,0) if x%50 else (255,0,255),1); cv2.putText(cr,str(x),(px+2,12),0,0.4,(0,0,200),1)
    for y in range((Y0//10+1)*10,Y0+h//4,10):
        py=(y-Y0)*6; cv2.line(cr,(0,py),(cr.shape[1],py),(0,160,0) if y%50 else (255,0,255),1); cv2.putText(cr,str(y),(2,py-2),0,0.4,(0,0,200),1)
    cv2.imwrite(f'og_{k}.png',cr); print(k,cr.shape)
