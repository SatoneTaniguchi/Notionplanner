import pickle,json,io,base64,sys,cv2,numpy as np
from PIL import Image
sys.path.insert(0,'/tmp/hap')
from boxes import B
import finish
pk=finish.pk; paperbgr=finish.paperbgr; SM=finish.SM
H,W=pk.shape[:2]
FILLK=27
FX0,FY0,FX1,FY1=330,30,876,1164
FW,FH=FX1-FX0,FY1-FY0
res=pickle.load(open('/tmp/hap/res.pkl','rb'))
RAR={0: 2, 1: 2, 2: 2, 3: 1, 4: 1, 5: 0, 6: 1, 7: 1, 8: 0, 9: 1, 10: 2, 11: 2, 12: 2, 13: 2, 14: 3, 15: 3, 16: 3, 17: 3, 18: 0, 19: 1, 20: 0, 21: 0, 22: 0, 23: 0, 24: 0, 25: 1, 26: 0, 27: 1, 28: 0, 29: 2, 30: 1, 31: 2, 32: 2, 33: 2, 34: 1, 35: 2, 36: 2, 37: 2}
# 0-based keys; everything else N(0)
NAMES=[n for _,n in B]
items=[];tot=0
cover=np.zeros((H,W),np.uint8)
for k in range(len(B)):
    rgba,(px,py,pw,ph)=res[k]
    bio=io.BytesIO(); Image.fromarray(rgba,'RGBA').save(bio,'WEBP',quality=90,method=5); b=bio.getvalue(); tot+=len(b)
    p={"k":str(k+1),"name":NAMES[k],"rar":RAR.get(k,0),"x":round((px-FX0)/FW,4),"y":round((py-FY0)/FH,4),"w":round(pw/FW,4),"h":round(ph/FH,4),"src":"data:image/webp;base64,"+base64.b64encode(b).decode()}
    items.append(p)
    a=cv2.resize(rgba[...,3],(max(1,int(round(pw))),max(1,int(round(ph)))),interpolation=cv2.INTER_AREA)
    x0=int(round(px));y0=int(round(py)); ys,xs=a.shape
    xe=min(W,x0+xs);ye=min(H,y0+ys)
    cover[y0:ye,x0:xe]|=(a[:ye-y0,:xe-x0]>6).astype(np.uint8)
    # also the raw SAM mask
    mk,(X0,Y0),s,old=SM[k]; h0,w0=mk.shape; w=int(round(w0/s)); h=int(round(h0/s))
    m1=cv2.resize(mk,(w,h),interpolation=cv2.INTER_NEAREST)
    ye2=min(H,Y0+h); xe2=min(W,X0+w)
    cover[Y0:ye2,X0:xe2]|=m1[:ye2-Y0,:xe2-X0]
# --- 台紙の紙の色を、シール以外の台紙ピクセルだけから作り直す（影・飾りは除く） ---
trayv=np.zeros((H,W),np.uint8); trayv[195:1128,372:832]=1
labf=cv2.cvtColor(pk,cv2.COLOR_BGR2LAB).astype(np.float32)
p2=np.load('/tmp/hap/lab_paper.npy')
paperbgr=cv2.cvtColor(np.clip(p2,0,255).astype(np.uint8),cv2.COLOR_LAB2BGR)
ddf=np.sqrt(((labf-p2)**2).sum(2))
cv5=cv2.dilate(cover,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(13,13)))
decor=((ddf>12)&(cv5==0)).astype(np.uint8)
decor=cv2.morphologyEx(decor,cv2.MORPH_OPEN,np.ones((2,2),np.uint8))
decor=cv2.dilate(decor,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(7,7)))
fm=cv2.dilate(cover,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(FILLK,FILLK))).astype(np.float32)
ell=np.zeros((H,W),np.uint8); cv2.ellipse(ell,(708,968),(64,44),0,0,360,1,-1)
decor=decor*(1-ell)
fm=fm*(1-cv2.GaussianBlur(decor.astype(np.float32),(0,0),1.0))
fm=np.maximum(fm,cv2.GaussianBlur(ell.astype(np.float32),(0,0),2.0))
fm=cv2.GaussianBlur(fm,(0,0),1.5)[...,None]; fm=np.clip(fm*1.3,0,1)
# paper only inside tray; keep outside as is
tray=np.zeros((H,W,1),np.float32); tray[195:1128,372:832]=1
fm=fm*tray
back=(pk.astype(np.float32)*(1-fm)+paperbgr.astype(np.float32)*fm).astype(np.uint8)
bk=back[FY0:FY1,FX0:FX1]
cv2.imwrite('/tmp/hap/backing_hap.png',bk)
for q in (70,76,82):
    bio=io.BytesIO(); Image.fromarray(bk[...,::-1]).save(bio,'WEBP',quality=q,method=5); print('backing q',q,len(bio.getvalue()))
bio=io.BytesIO(); Image.fromarray(bk[...,::-1]).save(bio,'WEBP',quality=78,method=5); bb=bio.getvalue()
print('stickers',tot,'backing',len(bb))
pk0={"k":"0","name":"台紙","rar":0,"x":0,"y":0,"w":1,"h":1,"src":"data:image/webp;base64,"+base64.b64encode(bb).decode(),"deco":1}
sheet={"id":"hapi","name":"ハピダンブイ ボンボンドロップ","ar":round(FW/FH,4),"bg":"#ffffff"}
out=[["hapi:0",json.dumps({"s":sheet,"p":pk0},ensure_ascii=False)]]+[["hapi:"+p['k'],json.dumps({"s":sheet,"p":p},ensure_ascii=False)] for p in items]
json.dump(out,open('/tmp/hap/items_hapi.json','w'),ensure_ascii=False)
# composite preview over backing at 1x
canvas=Image.fromarray(bk[...,::-1]).convert('RGBA'); S2=2
canvas=canvas.resize((FW*S2,FH*S2),Image.LANCZOS)
for k in range(len(B)):
    rgba,(px,py,pw,ph)=res[k]; im=Image.fromarray(rgba,'RGBA')
    canvas.alpha_composite(im.resize((int(round(pw*S2)),int(round(ph*S2))),Image.LANCZOS),(int(round((px-FX0)*S2)),int(round((py-FY0)*S2))))
canvas.convert('RGB').save('/tmp/hap/comp_hapi.png')
