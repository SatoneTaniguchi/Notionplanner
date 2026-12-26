import pickle,json,io,base64
exec(open('lib.py').read())
from PIL import Image
res=pickle.load(open('res5.pkl','rb'))
NAMES=["スティッチ（てをふる）","スティッチ（おすわり）","エンジェル（おすわり）","スティッチ（ぎゅっ）","スティッチ（かお）","エンジェル（かお）","スティッチ（かお・わらい）","スティッチ（かお）","スクランプ（ちいさめ）","スティッチ（かお）","スティッチ（みみたれ）","スティッチ（OHANA）","スティッチ（たちあがり）","エンジェル（ポーズ）","スクランプ（おおきめ）","スティッチ（かお）","エンジェル（かお）","スティッチ（かお）","スティッチ（だっこ）","エンジェル（おすわり）","スティッチ（おすわり）","スティッチ（てをふる）","スティッチ（かお）","スティッチ（みみたれ）","スティッチ（かお）","スクランプ（リボン）","スティッチ（パンでねむる）","スクランプ（ふわふわ）","スティッチ（たっち）","エンジェル（たっち）"]
RAR=[1,0,1,1,0,2,0,0,1,0,1,1,1,1,1,0,2,0,1,1,1,1,0,1,0,2,3,2,1,1]
items=[];tot=0
cover=np.zeros((H,W),np.uint8)
for k in range(30):
    rgba,(px,py,pw,ph)=res[k]
    bio=io.BytesIO(); Image.fromarray(rgba,'RGBA').save(bio,'WEBP',quality=90,method=5); b=bio.getvalue(); tot+=len(b)
    p={"k":str(k+1),"name":NAMES[k],"rar":RAR[k],"x":round(px/W,4),"y":round(py/H,4),"w":round(pw/W,4),"h":round(ph/H,4),"src":"data:image/webp;base64,"+base64.b64encode(b).decode()}
    items.append(p)
    a=cv2.resize(rgba[...,3],(max(1,int(round(pw))),max(1,int(round(ph)))),interpolation=cv2.INTER_AREA)
    x0=int(round(px));y0=int(round(py))
    ys,xs=a.shape
    xe=min(W,x0+xs);ye=min(H,y0+ys)
    cover[y0:ye,x0:xe]|=(a[:ye-y0,:xe-x0]>6).astype(np.uint8)
allF=np.zeros((H,W),np.uint8)
for f in F: allF|=f
u=(allF|cover)
fm=cv2.dilate(u,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(7,7))).astype(np.float32)
fm=cv2.GaussianBlur(fm,(0,0),1.2)[...,None]; fm=np.clip(fm*1.3,0,1)
back=(pk.astype(np.float32)*(1-fm)+paperbgr.astype(np.float32)*fm).astype(np.uint8)
cv2.imwrite('backing2.png',back)
bio=io.BytesIO(); Image.fromarray(back[...,::-1]).save(bio,'WEBP',quality=88,method=5); bb=bio.getvalue(); print('backing',len(bb),'stickers',tot)
pk0={"k":"0","name":"台紙","rar":0,"x":0,"y":0,"w":1,"h":1,"src":"data:image/webp;base64,"+base64.b64encode(bb).decode(),"deco":1}
sheet={"id":"stitch","name":"スティッチ ボンボンドロップ","ar":round(W/H,4),"bg":"#ffffff"}
out=[["stitch:0",json.dumps({"s":sheet,"p":pk0},ensure_ascii=False)]]+[["stitch:"+p['k'],json.dumps({"s":sheet,"p":p},ensure_ascii=False)] for p in items]
json.dump(out,open('items6.json','w'),ensure_ascii=False)
# composite preview
canvas=Image.fromarray(back[...,::-1]).convert('RGBA'); S2=2
canvas=canvas.resize((W*S2,H*S2),Image.LANCZOS)
for k in range(30):
    rgba,(px,py,pw,ph)=res[k]; im=Image.fromarray(rgba,'RGBA')
    canvas.alpha_composite(im.resize((int(round(pw*S2)),int(round(ph*S2))),Image.LANCZOS),(int(round(px*S2)),int(round(py*S2))))
canvas.convert('RGB').save('comp5.png')
