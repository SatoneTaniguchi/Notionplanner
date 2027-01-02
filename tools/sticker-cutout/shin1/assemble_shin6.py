import pickle,json,io,base64,sys,cv2,numpy as np
from PIL import Image
sys.path.insert(0,'/tmp/shin')
from boxes import B
import finish
pk=finish.pk; paperbgr=finish.paperbgr; SM=finish.SM
H,W=pk.shape[:2]
FILLK=43
FX0,FY0,FX1,FY1=572,132,1372,1792
FW,FH=FX1-FX0,FY1-FY0
res=pickle.load(open('/tmp/shin/res3.pkl','rb')); res_o=pickle.load(open('/tmp/shin/res.pkl','rb'))
RAR={**{k:3 for k in (26,16,10,11)},**{k:2 for k in (8,12,14,13,15,9)},**{k:1 for k in (0,1,2,3,17,18,19,25,27,28,34,35,36,33)}}
# 0-based keys; everything else N(0)
NAMES=[n for _,n in B]
items=[];tot=0
cover=np.zeros((H,W),np.uint8)
for k in range(len(B)):
    rgba,(px,py,pw,ph)=res[k]; _ro,(_a,_b,_c,_d)=res_o[k]
    bio=io.BytesIO(); Image.fromarray(rgba,'RGBA').save(bio,'WEBP',quality=90,method=5); b=bio.getvalue(); tot+=len(b)
    p={"k":str(k+1),"name":NAMES[k],"rar":RAR.get(k,0),"x":round((px-FX0)/FW,4),"y":round((py-FY0)/FH,4),"w":round(pw/FW,4),"h":round(ph/FH,4),"src":"data:image/webp;base64,"+base64.b64encode(b).decode()}
    items.append(p)
    a=cv2.resize(_ro[...,3],(max(1,int(round(_c))),max(1,int(round(_d)))),interpolation=cv2.INTER_AREA)
    x0=int(round(_a));y0=int(round(_b)); ys,xs=a.shape
    xe=min(W,x0+xs);ye=min(H,y0+ys)
    cover[y0:ye,x0:xe]|=(a[:ye-y0,:xe-x0]>6).astype(np.uint8)
    # 新しい形（res3）の範囲も台紙から消す
    _a3=cv2.resize(rgba[...,3],(max(1,int(round(pw))),max(1,int(round(ph)))),interpolation=cv2.INTER_AREA)
    _x3=int(round(px));_y3=int(round(py));_h3,_w3=_a3.shape
    _xe3=min(W,_x3+_w3);_ye3=min(H,_y3+_h3)
    cover[_y3:_ye3,_x3:_xe3]|=(_a3[:_ye3-_y3,:_xe3-_x3]>6).astype(np.uint8)
    # also the raw SAM mask
    mk,(X0,Y0),s,old=SM[k]; h0,w0=mk.shape; w=int(round(w0/s)); h=int(round(h0/s))
    m1=cv2.resize(mk,(w,h),interpolation=cv2.INTER_NEAREST)
    ye2=min(H,Y0+h); xe2=min(W,X0+w)
    cover[Y0:ye2,X0:xe2]|=m1[:ye2-Y0,:xe2-X0]
# --- 台紙の紙の色を、シール以外の台紙ピクセルだけから作り直す（影・飾りは除く） ---
trayv=np.zeros((H,W),np.uint8); trayv[350:1750,625:1325]=1
labf=cv2.cvtColor(pk,cv2.COLOR_BGR2LAB).astype(np.float32)
p2=np.load('/tmp/shin/lab_loc.npy')
paperbgr=cv2.cvtColor(np.clip(p2,0,255).astype(np.uint8),cv2.COLOR_LAB2BGR)
_cv=cv2.dilate(cover,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(FILLK+14,FILLK+14)))
_ddf0=np.sqrt(((labf-p2)**2).sum(2))
_valid=((_cv==0)&(_ddf0<9)&(trayv>0)).astype(np.float32)
_acc=np.zeros_like(labf); _w=np.zeros((H,W),np.float32)
for _sg in (14,30,70):
    _n=cv2.GaussianBlur(labf*_valid[...,None],(0,0),_sg); _d=cv2.GaussianBlur(_valid,(0,0),_sg)[...,None]
    _est=_n/np.maximum(_d,1e-4); _wt=np.clip(_d[...,0]*4,0,1)*(_w<0.5)
    _acc=np.where((_wt>0.3)[...,None]&(_w[...,None]<0.5),_est,_acc); _w=np.maximum(_w,(_wt>0.3).astype(np.float32))
p2=np.where((_w>0.5)[...,None],_acc,p2)
paperbgr=cv2.cvtColor(np.clip(p2,0,255).astype(np.uint8),cv2.COLOR_LAB2BGR)
ddf=np.sqrt(((labf-p2)**2).sum(2))
cv5=cv2.dilate(cover,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(19,19)))
decor=((ddf>15)&(cv5==0)).astype(np.uint8)
decor=cv2.morphologyEx(decor,cv2.MORPH_OPEN,np.ones((2,2),np.uint8))
decor=cv2.dilate(decor,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(7,7)))
fm=cv2.dilate(cover,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(FILLK,FILLK))).astype(np.float32)
ell=np.zeros((H,W),np.uint8)
decor=decor*(1-ell)
fm=fm*(1-cv2.GaussianBlur(decor.astype(np.float32),(0,0),1.0))
reg=np.zeros((H,W),np.uint8); reg[1450:1630,1100:1345]=1
chr_=np.hypot(labf[...,1]-p2[...,1],labf[...,2]-p2[...,2])
disc=((ddf>22)&(chr_<14)&(reg>0)).astype(np.uint8)
disc=cv2.morphologyEx(disc,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(9,9)))
disc=cv2.dilate(disc,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(9,9)))
cv2.imwrite('/tmp/shin/disc.png',disc*255)
fm=np.maximum(fm,disc.astype(np.float32)); prot=np.zeros((H,W),np.float32); prot[0:1,0:1]=1; fm=fm*(1-prot*(1-cover.astype(np.float32))); fm=cv2.GaussianBlur(fm,(0,0),3.5)
# 穴埋め部分と周りの本物の紙の色のずれを、縁から内側へ広げて直す
_fb=(fm>0.5).astype(np.uint8)
_ring=(cv2.dilate(_fb,e9:=cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(25,25)))>0)&(cv2.dilate(_fb,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(9,9)))==0)&(trayv>0)&(ddf<9)
_r=_ring.astype(np.float32)
_diff=(labf-p2)*_r[...,None]
_dn=cv2.GaussianBlur(_diff,(0,0),18); _dd=cv2.GaussianBlur(_r,(0,0),18)[...,None]
_corr=_dn/np.maximum(_dd,1e-3)*np.clip(_dd*8,0,1)
p3=p2+_corr*cv2.GaussianBlur(_fb.astype(np.float32),(0,0),10)[...,None]
paperbgr=cv2.cvtColor(np.clip(p3,0,255).astype(np.uint8),cv2.COLOR_LAB2BGR)
fm=cv2.GaussianBlur(fm,(0,0),6)[...,None]; fm=np.clip(fm*1.3,0,1)
# paper only inside tray; keep outside as is
tray=np.zeros((H,W,1),np.float32); tray[350:1750,625:1325]=1
fm=fm*tray
back=(pk.astype(np.float32)*(1-fm)+paperbgr.astype(np.float32)*fm).astype(np.uint8)
bk=back[FY0:FY1,FX0:FX1]
cv2.imwrite('/tmp/shin/backing_shin.png',bk)
for q in (70,76,82):
    bio=io.BytesIO(); Image.fromarray(bk[...,::-1]).save(bio,'WEBP',quality=q,method=5); print('backing q',q,len(bio.getvalue()))
bio=io.BytesIO(); Image.fromarray(bk[...,::-1]).save(bio,'WEBP',quality=78,method=5); bb=bio.getvalue()
print('stickers',tot,'backing',len(bb))
pk0={"k":"0","name":"台紙","rar":0,"x":0,"y":0,"w":1,"h":1,"src":"data:image/webp;base64,"+base64.b64encode(bb).decode(),"deco":1}
sheet={"id":"shin1","name":"クレヨンしんちゃん ボンボンドロップ","ar":round(FW/FH,4),"bg":"#ffffff"}
out=[["shin1:0",json.dumps({"s":sheet,"p":pk0},ensure_ascii=False)]]+[["shin1:"+p['k'],json.dumps({"s":sheet,"p":p},ensure_ascii=False)] for p in items]
json.dump(out,open('/tmp/shin/items_shin.json','w'),ensure_ascii=False)
# composite preview over backing at 1x
canvas=Image.fromarray(bk[...,::-1]).convert('RGBA'); S2=2
canvas=canvas.resize((FW*S2,FH*S2),Image.LANCZOS)
for k in range(len(B)):
    rgba,(px,py,pw,ph)=res[k]; im=Image.fromarray(rgba,'RGBA')
    canvas.alpha_composite(im.resize((int(round(pw*S2)),int(round(ph*S2))),Image.LANCZOS),(int(round((px-FX0)*S2)),int(round((py-FY0)*S2))))
canvas.convert('RGB').save('/tmp/shin/comp_shin.png')
