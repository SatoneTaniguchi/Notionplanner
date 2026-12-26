import pickle,cv2,numpy as np,sys
d=sys.argv[1]; res=pickle.load(open(f'/tmp/{d}/res.pkl','rb'))
tiles=[]
for a_ in sys.argv[3:]:
    k=int(a_)-1; rgba,_=res[k]; sc=float(sys.argv[2])
    a=rgba[...,3].astype(np.float32)/255; c=rgba[...,:3][...,::-1].astype(np.float32)
    g=(c*a[...,None]+(1-a[...,None])*np.array([60,60,200],np.float32)).astype(np.uint8)
    g=cv2.resize(g,None,fx=sc,fy=sc,interpolation=cv2.INTER_CUBIC)
    cv2.putText(g,a_,(5,20),0,0.7,(255,255,255),2); tiles.append(g)
h=max(t.shape[0] for t in tiles); tiles=[cv2.copyMakeBorder(t,0,h-t.shape[0],0,6,cv2.BORDER_CONSTANT,value=(255,255,255)) for t in tiles]
cv2.imwrite(f'/tmp/{d}/dark.png',np.hstack(tiles))
