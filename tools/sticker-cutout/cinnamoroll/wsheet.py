import pickle,numpy as np,cv2,sys
from PIL import Image,ImageDraw
res=pickle.load(open('/tmp/cin/res.pkl','rb'))
FX0,FY0,FX1,FY1=342,12,854,1086
S=2; W,H=(FX1-FX0)*S,(FY1-FY0)*S
bgc=tuple(int(v) for v in (sys.argv[1].split(',') if len(sys.argv)>1 else (255,255,255)))
c=Image.new('RGBA',(W,H),bgc+(255,))
for k,(rgba,(px,py,pw,ph)) in res.items():
    im=Image.fromarray(rgba,'RGBA').resize((int(round(pw*S)),int(round(ph*S))),Image.LANCZOS)
    c.alpha_composite(im,(int(round((px-FX0)*S)),int(round((py-FY0)*S))))
d=ImageDraw.Draw(c)
for k,(rgba,(px,py,pw,ph)) in res.items(): d.text(((px-FX0)*S+3,(py-FY0)*S+3),str(k+1),fill=(255,0,0))
c=c.convert('RGB'); c.crop((60,300,1000,1260)).save('/tmp/cin/wA.png'); c.crop((60,1240,1000,2148)).save('/tmp/cin/wB.png')
