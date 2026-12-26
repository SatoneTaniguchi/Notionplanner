import pickle,numpy as np,cv2
from PIL import Image
res=pickle.load(open('/tmp/tm4/res.pkl','rb'))
for k in (34,35):
    rgba,box=res[k]
    if rgba.shape[2]==4 and not getattr(post,'x',None) if False else True: pass
    rgb=rgba[...,:3].astype(np.float32); A=rgba[...,3]
    lab=cv2.cvtColor(rgba[...,:3][...,::-1].copy(),cv2.COLOR_BGR2LAB).astype(np.float32)  # rgba is RGB -> make BGR
    ch=np.hypot(lab[...,1]-128,lab[...,2]-128)
    core=((ch>12)|(lab[...,0]<120)).astype(np.uint8)
    core=cv2.morphologyEx(core,cv2.MORPH_OPEN,np.ones((3,3),np.uint8))
    near=cv2.dilate(core,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(17,17)))
    grey=((ch<9)&(near==0)).astype(np.float32)
    grey=cv2.GaussianBlur(grey,(0,0),1.5)[...,None]
    new=rgb*(1-grey)+np.array([238,238,243],np.float32)*grey
    A2=(A.astype(np.float32)*(1-0.45*grey[...,0])).astype(np.uint8)
    res[k]=(np.dstack([np.clip(new,0,255).astype(np.uint8),A2]),box)
    Image.fromarray(res[k][0],'RGBA').save(f'/tmp/tm4/p_{k+1}.png')
pickle.dump(res,open('/tmp/tm4/res.pkl','wb'))
