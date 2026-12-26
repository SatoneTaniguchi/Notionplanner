import pickle,cv2,numpy as np,sys
def build(d,frame,out,sc):
    res=pickle.load(open(f'/tmp/{d}/res.pkl','rb'))
    FX0,FY0,FX1,FY1=frame
    cv=np.full((FY1-FY0,FX1-FX0,3),255,np.float32); cen={}
    for k,(rgba,(px,py,pw,ph)) in res.items():
        a=cv2.resize(rgba[...,3],(int(round(pw)),int(round(ph))),interpolation=cv2.INTER_AREA).astype(np.float32)/255
        c=cv2.resize(rgba[...,:3],(a.shape[1],a.shape[0]),interpolation=cv2.INTER_AREA)[...,::-1].astype(np.float32)
        x=int(round(px))-FX0;y=int(round(py))-FY0
        h,w=a.shape; ye=min(cv.shape[0],y+h); xe=min(cv.shape[1],x+w)
        aa=a[:ye-y,:xe-x,None]; cv[y:ye,x:xe]=cv[y:ye,x:xe]*(1-aa)+c[:ye-y,:xe-x]*aa
        ys,xs=np.where(a>0.6); cen[k]=(x+xs.mean(),y+ys.mean())
    im=cv2.resize(cv.astype(np.uint8),None,fx=sc,fy=sc,interpolation=cv2.INTER_AREA)
    for k,(x,y) in cen.items():
        p=(int(x*sc),int(y*sc)); t=str(k+1)
        cv2.circle(im,p,15,(255,255,255),-1); cv2.circle(im,p,15,(0,0,255),2)
        (tw,th),_=cv2.getTextSize(t,0,0.55,2); cv2.putText(im,t,(p[0]-tw//2,p[1]+th//2),0,0.55,(0,0,255),2)
    cv2.imwrite(out,im)
build('kit',(326,26,874,1162),'/tmp/kit/kitty-numbered.png',1.6)
build('pur',(398,12,1096,1486),'/tmp/pur/purin-numbered.png',1.3)
