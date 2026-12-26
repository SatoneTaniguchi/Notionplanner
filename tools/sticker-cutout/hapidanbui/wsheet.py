import pickle,numpy as np,cv2,sys
from PIL import Image,ImageDraw
res=pickle.load(open('/tmp/hap/res.pkl','rb'))
FX0,FY0,FX1,FY1=330,30,876,1164
S=2; W,H=(FX1-FX0)*S,(FY1-FY0)*S
bgc=tuple(int(v) for v in (sys.argv[1].split(',') if len(sys.argv)>1 else (255,255,255)))
c=Image.new('RGBA',(W,H),bgc+(255,))
for k,(rgba,(px,py,pw,ph)) in res.items():
    im=Image.fromarray(rgba,'RGBA').resize((int(round(pw*S)),int(round(ph*S))),Image.LANCZOS)
    c.alpha_composite(im,(int(round((px-FX0)*S)),int(round((py-FY0)*S))))
d=ImageDraw.Draw(c)
for k,(rgba,(px,py,pw,ph)) in res.items(): d.text(((px-FX0)*S+3,(py-FY0)*S+3),str(k+1),fill=(255,0,0))
c=c.convert('RGB'); c.save('/tmp/hap/white_full.png'); print(c.size)
