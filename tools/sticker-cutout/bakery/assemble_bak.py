import pickle,json,io,base64,sys,cv2,numpy as np
from PIL import Image
sys.path.insert(0,'/tmp/bak')
from boxes import B
import finish
pk=finish.pk; paperbgr=finish.paperbgr; SM=finish.SM
H,W=pk.shape[:2]
FX0,FY0,FX1,FY1=192,54,724,1174
FW,FH=FX1-FX0,FY1-FY0
res=pickle.load(open('/tmp/bak/res.pkl','rb'))
RAR={4:3,7:3,13:3,35:3,36:3,39:3,  0:2,2:2,6:2,18:2,19:2,20:2,30:2,31:2,34:2,36:2,5:2,14:2,23:2,26:2,  3:1,8:1,9:1,11:1,12:1,15:1,16:1,21:1,22:1,24:1,25:1,27:1,28:1,29:1,32:1,33:1,37:1,38:1}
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
fm=cv2.dilate(cover,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(11,11))).astype(np.float32)
fm=cv2.GaussianBlur(fm,(0,0),1.5)[...,None]; fm=np.clip(fm*1.3,0,1)
# paper only inside tray; keep outside as is
tray=np.zeros((H,W,1),np.float32); tray[205:1140,222:695]=1
fm=fm*tray
back=(pk.astype(np.float32)*(1-fm)+paperbgr.astype(np.float32)*fm).astype(np.uint8)
bk=back[FY0:FY1,FX0:FX1]
cv2.imwrite('/tmp/bak/backing_bak.png',bk)
for q in (70,76,82):
    bio=io.BytesIO(); Image.fromarray(bk[...,::-1]).save(bio,'WEBP',quality=q,method=5); print('backing q',q,len(bio.getvalue()))
bio=io.BytesIO(); Image.fromarray(bk[...,::-1]).save(bio,'WEBP',quality=78,method=5); bb=bio.getvalue()
print('stickers',tot,'backing',len(bb))
pk0={"k":"0","name":"台紙","rar":0,"x":0,"y":0,"w":1,"h":1,"src":"data:image/webp;base64,"+base64.b64encode(bb).decode(),"deco":1}
sheet={"id":"bakery","name":"ちいかわベーカリー ボンボンドロップ","ar":round(FW/FH,4),"bg":"#ffffff"}
out=[["bakery:0",json.dumps({"s":sheet,"p":pk0},ensure_ascii=False)]]+[["bakery:"+p['k'],json.dumps({"s":sheet,"p":p},ensure_ascii=False)] for p in items]
json.dump(out,open('/tmp/bak/items_bakery.json','w'),ensure_ascii=False)
# composite preview over backing at 1x
canvas=Image.fromarray(bk[...,::-1]).convert('RGBA'); S2=2
canvas=canvas.resize((FW*S2,FH*S2),Image.LANCZOS)
for k in range(len(B)):
    rgba,(px,py,pw,ph)=res[k]; im=Image.fromarray(rgba,'RGBA')
    canvas.alpha_composite(im.resize((int(round(pw*S2)),int(round(ph*S2))),Image.LANCZOS),(int(round((px-FX0)*S2)),int(round((py-FY0)*S2))))
canvas.convert('RGB').save('/tmp/bak/comp_bakery.png')
