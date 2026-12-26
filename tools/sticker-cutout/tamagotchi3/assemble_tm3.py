import pickle,json,io,base64,sys,cv2,numpy as np
from PIL import Image
sys.path.insert(0,'/tmp/tm3')
from boxes import B
import os;os.chdir('/tmp/tm3');import finish
pk=finish.pk; paperbgr=finish.paperbgr; SM=finish.SM
H,W=pk.shape[:2]
FILLK=27
FX0,FY0,FX1,FY1=415,215,965,1295
FW,FH=FX1-FX0,FY1-FY0
res=pickle.load(open('/tmp/tm3/res.pkl','rb'))
RAR={**{k:3 for k in (38,40)},**{k:2 for k in (2,5,25,27,39)},**{k:1 for k in (0,1,3,4,6,7,8,9,10,11,18,19,20,21,22,23,24,26,28,30,36,37,42)}}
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
trayv=np.zeros((H,W),np.uint8); trayv[225:1290,418:948]=1
labf=cv2.cvtColor(pk,cv2.COLOR_BGR2LAB).astype(np.float32)
p2=np.load('/tmp/tm3/lab_paper.npy')
paperbgr=cv2.cvtColor(np.clip(p2,0,255).astype(np.uint8),cv2.COLOR_LAB2BGR)
ddf=np.sqrt(((labf-p2)**2).sum(2))
cv5=cv2.dilate(cover,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(13,13)))
decor=((ddf>12)&(cv5==0)).astype(np.uint8)
decor=cv2.morphologyEx(decor,cv2.MORPH_OPEN,np.ones((2,2),np.uint8))
decor=cv2.dilate(decor,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(7,7)))
fm=cv2.dilate(cover,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(FILLK,FILLK))).astype(np.float32)
ell=np.zeros((H,W),np.uint8); pass
decor=decor*(1-ell)
fm=fm*(1-cv2.GaussianBlur(decor.astype(np.float32),(0,0),1.0))
fm=np.maximum(fm,cv2.GaussianBlur(ell.astype(np.float32),(0,0),2.0))
reg=np.zeros((H,W),np.uint8); reg[1010:1200,715:935]=1
chr_=np.hypot(labf[...,1]-p2[...,1],labf[...,2]-p2[...,2])
disc=((ddf>22)&(chr_<14)&(reg>0)).astype(np.uint8)
disc=cv2.morphologyEx(disc,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(9,9)))
disc=cv2.dilate(disc,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(9,9)))
cv2.imwrite('/tmp/tm3/disc.png',disc*255)
fm=np.maximum(fm,disc.astype(np.float32))
fm=cv2.GaussianBlur(fm,(0,0),1.5)[...,None]; fm=np.clip(fm*1.3,0,1)
# paper only inside tray; keep outside as is
tray=np.zeros((H,W,1),np.float32); tray[225:1290,418:948]=1
fm=fm*tray
back=(pk.astype(np.float32)*(1-fm)+paperbgr.astype(np.float32)*fm).astype(np.uint8)
bk=back[FY0:FY1,FX0:FX1]
cv2.imwrite('/tmp/tm3/backing_tm3.png',bk)
for q in (70,76,82):
    bio=io.BytesIO(); Image.fromarray(bk[...,::-1]).save(bio,'WEBP',quality=q,method=5); print('backing q',q,len(bio.getvalue()))
bio=io.BytesIO(); Image.fromarray(bk[...,::-1]).save(bio,'WEBP',quality=78,method=5); bb=bio.getvalue()
print('stickers',tot,'backing',len(bb))
pk0={"k":"0","name":"台紙","rar":0,"x":0,"y":0,"w":1,"h":1,"src":"data:image/webp;base64,"+base64.b64encode(bb).decode(),"deco":1}
sheet={"id":"tamagotchi3","name":"たまごっち ボンボンドロップ3","ar":round(FW/FH,4),"bg":"#ffffff"}
out=[["tamagotchi3:0",json.dumps({"s":sheet,"p":pk0},ensure_ascii=False)]]+[["tamagotchi3:"+p['k'],json.dumps({"s":sheet,"p":p},ensure_ascii=False)] for p in items]
json.dump(out,open('/tmp/tm3/items_tm3.json','w'),ensure_ascii=False)
# composite preview over backing at 1x
canvas=Image.fromarray(bk[...,::-1]).convert('RGBA'); S2=2
canvas=canvas.resize((FW*S2,FH*S2),Image.LANCZOS)
for k in range(len(B)):
    rgba,(px,py,pw,ph)=res[k]; im=Image.fromarray(rgba,'RGBA')
    canvas.alpha_composite(im.resize((int(round(pw*S2)),int(round(ph*S2))),Image.LANCZOS),(int(round((px-FX0)*S2)),int(round((py-FY0)*S2))))
canvas.convert('RGB').save('/tmp/tm3/comp_tm3.png')
