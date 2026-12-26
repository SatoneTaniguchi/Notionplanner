exec(open('lib.py').read())
from PIL import Image
S=3
def gc(k,pad=14):
    f=F[k]; ys,xs=np.where(f>0)
    x0=max(0,xs.min()-pad);x1=min(W,xs.max()+1+pad);y0=max(0,ys.min()-pad);y1=min(H,ys.max()+1+pad)
    crop=pk[y0:y1,x0:x1]; h,w=crop.shape[:2]
    big=cv2.resize(crop,(w*S,h*S),interpolation=cv2.INTER_CUBIC)
    d=cv2.resize(dfull[y0:y1,x0:x1],(w*S,h*S),interpolation=cv2.INTER_CUBIC)
    d=cv2.GaussianBlur(d,(0,0),S*0.6)
    own=cv2.resize(F[k][y0:y1,x0:x1].astype(np.uint8),(w*S,h*S),interpolation=cv2.INTER_NEAREST)
    oth=np.zeros_like(own)
    for j in range(30):
        if j!=k: oth|=cv2.resize(F[j][y0:y1,x0:x1].astype(np.uint8),(w*S,h*S),interpolation=cv2.INTER_NEAREST)
    oth=oth&(~own.astype(bool)).astype(np.uint8)
    ownd=cv2.dilate(own,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*S*3+1,)*2))
    m=np.full(d.shape,cv2.GC_PR_BGD,np.uint8)
    m[ownd==0]=cv2.GC_BGD
    m[(own>0)&(d>8)]=cv2.GC_PR_FGD
    m[(own>0)&(d>30)]=cv2.GC_FGD
    m[(d<3)]=cv2.GC_BGD
    m[oth>0]=cv2.GC_BGD
    bgd=np.zeros((1,65));fgd=np.zeros((1,65))
    cv2.grabCut(big,m,None,bgd,fgd,6,cv2.GC_INIT_WITH_MASK)
    fg=((m==cv2.GC_FGD)|(m==cv2.GC_PR_FGD)).astype(np.uint8)
    return big,fg,d,(x0,y0,x1,y1)
if __name__=='__main__':
    ks=[1,3,4,2]
    tiles=[]
    for k in ks:
        big,fg,d,_=gc(k)
        a=cv2.GaussianBlur(fg.astype(np.float32),(0,0),S*0.5)
        rgba=np.dstack([big[...,::-1],(a*255).astype(np.uint8)])
        im=Image.fromarray(rgba,'RGBA'); bg=Image.new('RGBA',im.size,(255,255,255,255)); bg.alpha_composite(im)
        old=Image.open(f'/tmp/stt/st_{k+1:02d}.png').convert('RGBA'); 
        ob=Image.new('RGBA',old.size,(255,255,255,255)); ob.alpha_composite(old); ob=ob.resize((int(old.width*1.5),int(old.height*1.5)))
        nb=bg.resize((int(bg.width*1.0),int(bg.height*1.0)))
        tiles.append((ob,nb))
    Wt=sum(max(a.width,b.width)*2 for a,b in tiles); Ht=max(max(a.height,b.height) for a,b in tiles)
    sheet=Image.new('RGB',(sum(a.width+b.width+20 for a,b in tiles),Ht),(255,255,255))
    x=0
    for a,b in tiles:
        sheet.paste(a.convert('RGB'),(x,0));x+=a.width;sheet.paste(b.convert('RGB'),(x,0));x+=b.width+20
    sheet.save('exp1.png');print(sheet.size)
