import pickle,json,io,base64,sys,cv2,numpy as np
from PIL import Image
sys.path.insert(0,'/tmp/cin')
from boxes import B
import finish
pk=finish.pk; paperbgr=finish.paperbgr; SM=finish.SM
H,W=pk.shape[:2]
FILLK=33
FX0,FY0,FX1,FY1=342,12,854,1086
FW,FH=FX1-FX0,FY1-FY0
res=pickle.load(open('/tmp/cin/res.pkl','rb'))
RAR={3:3,6:3,22:3,23:3, 0:2,1:2,2:2,5:2,8:2,12:2,14:2,16:2,18:2,28:2,30:2,11:2, 4:1,10:1,13:1,15:1,17:1,19:1,20:1,21:1,27:1,29:1,31:1}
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
trayv=np.zeros((H,W),np.uint8); trayv[160:1045,382:828]=1
cvd=cv2.dilate(cover,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(17,17)))
labf=cv2.cvtColor(pk,cv2.COLOR_BGR2LAB).astype(np.float32)
valid=(trayv&(1-cvd)).astype(np.float32)
def nconv(v,s):
    num=cv2.GaussianBlur(labf*v[...,None],(0,0),s); den=cv2.GaussianBlur(v,(0,0),s)[...,None]
    return num/(den+1e-4),den
p1,_=nconv(valid,14)
dd=np.sqrt(((labf-p1)**2).sum(2))
valid2=valid*(dd<7).astype(np.float32)
valid2=1-cv2.dilate((1-valid2).astype(np.uint8),np.ones((5,5),np.uint8)).astype(np.float32)
valid2=np.clip(valid2,0,1)*trayv
p2=None
for sg in (6,12,24,48):
    pp,dn=nconv(valid2,sg); ok=(dn[...,0]>0.08)
    if p2 is None: p2=np.where(ok[...,None],pp,0).astype(np.float32); got=ok.copy()
    else:
        use=ok&(~got); p2[use]=pp[use]; got=got|ok
p2[~got]=np.array([238,124,125],np.float32)
paperbgr=cv2.cvtColor(np.clip(p2,0,255).astype(np.uint8),cv2.COLOR_LAB2BGR)
ddf=np.sqrt(((labf-p2)**2).sum(2))
cv5=cv2.dilate(cover,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(13,13)))
decor=((ddf>12)&(cv5==0)).astype(np.uint8)
decor=cv2.morphologyEx(decor,cv2.MORPH_OPEN,np.ones((2,2),np.uint8))
decor=cv2.dilate(decor,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(7,7)))
fm=cv2.dilate(cover,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(FILLK,FILLK))).astype(np.float32)
ell=np.zeros((H,W),np.uint8); cv2.ellipse(ell,(726,938),(88,86),0,0,360,1,-1)
decor=decor*(1-ell)
fm=fm*(1-cv2.GaussianBlur(decor.astype(np.float32),(0,0),1.0))
fm=np.maximum(fm,cv2.GaussianBlur(ell.astype(np.float32),(0,0),2.0))
fm=cv2.GaussianBlur(fm,(0,0),1.5)[...,None]; fm=np.clip(fm*1.3,0,1)
# paper only inside tray; keep outside as is
tray=np.zeros((H,W,1),np.float32); tray[155:1050,378:832]=1
fm=fm*tray
back=(pk.astype(np.float32)*(1-fm)+paperbgr.astype(np.float32)*fm).astype(np.uint8)
bk=back[FY0:FY1,FX0:FX1]
cv2.imwrite('/tmp/cin/backing_cin.png',bk)
for q in (70,76,82):
    bio=io.BytesIO(); Image.fromarray(bk[...,::-1]).save(bio,'WEBP',quality=q,method=5); print('backing q',q,len(bio.getvalue()))
bio=io.BytesIO(); Image.fromarray(bk[...,::-1]).save(bio,'WEBP',quality=78,method=5); bb=bio.getvalue()
print('stickers',tot,'backing',len(bb))
pk0={"k":"0","name":"台紙","rar":0,"x":0,"y":0,"w":1,"h":1,"src":"data:image/webp;base64,"+base64.b64encode(bb).decode(),"deco":1}
sheet={"id":"cinna","name":"シナモロール ボンボンドロップ","ar":round(FW/FH,4),"bg":"#ffffff"}
out=[["cinna:0",json.dumps({"s":sheet,"p":pk0},ensure_ascii=False)]]+[["cinna:"+p['k'],json.dumps({"s":sheet,"p":p},ensure_ascii=False)] for p in items]
json.dump(out,open('/tmp/cin/items_cinna.json','w'),ensure_ascii=False)
# composite preview over backing at 1x
canvas=Image.fromarray(bk[...,::-1]).convert('RGBA'); S2=2
canvas=canvas.resize((FW*S2,FH*S2),Image.LANCZOS)
for k in range(len(B)):
    rgba,(px,py,pw,ph)=res[k]; im=Image.fromarray(rgba,'RGBA')
    canvas.alpha_composite(im.resize((int(round(pw*S2)),int(round(ph*S2))),Image.LANCZOS),(int(round((px-FX0)*S2)),int(round((py-FY0)*S2))))
canvas.convert('RGB').save('/tmp/cin/comp_cinna.png')
