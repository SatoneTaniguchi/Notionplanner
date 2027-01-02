import sys,cv2,numpy as np,pickle
sys.path.insert(0,'/tmp/shin')
import importlib,boxes; importlib.reload(boxes)
import dmask; dmask.B=boxes.B
from scipy.ndimage import binary_fill_holes
B=boxes.B
d=np.load('/tmp/shin/d_loc3.npy'); H,W=d.shape
ds=cv2.GaussianBlur(d,(0,0),1.5)
e=lambda r:cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*int(r)+1,2*int(r)+1))
CRF={6:30,24:30,30:30,36:30,16:30,13:8,14:10,25:12,21:12}
ADDP={26:[[(682,1415),(758,1415),(762,1435),(758,1452),(745,1462),(720,1466),(700,1465),(686,1455),(679,1437)]]}
MANP={24:[(1148,1121),(1165,1124),(1180,1135),(1190,1152),(1196,1172),(1197,1192),(1190,1208),(1178,1220),(1160,1227),(1140,1227),(1122,1220),(1108,1206),(1101,1188),(1101,1165),(1108,1145),(1120,1132),(1134,1124)],
30:[(715,1484),(735,1487),(752,1497),(766,1512),(776,1530),(779,1550),(775,1570),(762,1588),(745,1599),(720,1604),(695,1600),(678,1588),(667,1568),(664,1545),(668,1520),(680,1503),(697,1491)],
36:[(1100,1585),(1125,1592),(1145,1610),(1153,1635),(1152,1660),(1150,1680),(1155,1700),(1152,1725),(1145,1750),(1135,1768),(1120,1780),(1100,1788),(1082,1785),(1065,1772),(1046,1765),(1038,1750),(1036,1730),(1040,1705),(1045,1685),(1048,1660),(1050,1635),(1058,1612),(1072,1597),(1088,1588)]}
P={}  # k(1-based):(TC,T,R,CR)
for k in (1,4,26): P[k]=(30,13,20,4)
P[6]=(35,16,12,14); P[13]=(18,11,10,4); P[16]=(20,12,12,12); P[14]=(25,14,12,8)
for k in (24,30): P[k]=(20,12,14,20)
P[36]=(20,12,18,20)
P[25]=(35,16,12,10); P[21]=(35,16,12,10); P[22]=(35,16,12,10); P[33]=(35,16,12,10); P[8]=(35,16,12,10)
CUTP={}   # k(1-based):[polys]
try:
    exec(open('/tmp/shin/cutp.py').read())
except FileNotFoundError: pass
def core_of(k,TC=35,CR=4,pad=10):
    (x0,y0,x1,y1),_=B[k]
    box=np.zeros((H,W),np.uint8); box[y0-pad:y1+pad,x0-pad:x1+pad]=1
    core=((ds>TC).astype(np.uint8))*box
    core=cv2.morphologyEx(core,cv2.MORPH_CLOSE,e(CR))
    n,l,st,_=cv2.connectedComponentsWithStats(core)
    out=np.zeros_like(core)
    for i in range(1,n):
        if st[i,4]<25: continue
        cx,cy=st[i,0]+st[i,2]/2,st[i,1]+st[i,3]/2
        if st[i,0]<=x0-pad or st[i,1]<=y0-pad or st[i,0]+st[i,2]>=x1+pad or st[i,1]+st[i,3]>=y1+pad: continue
        if x0<=cx<=x1 and y0<=cy<=y1: out[l==i]=1
    return binary_fill_holes(out).astype(np.uint8)
def build():
    cores={k:core_of(k,*(P.get(k+1,(35,16,12,4))[0:1]),P.get(k+1,(35,16,12,4))[3]) for k in range(len(B))}
    M={}
    for k in range(len(B)):
        TC,T,R,CR=P.get(k+1,(35,16,12,4))
        (x0,y0,x1,y1),_=B[k]; pad=10
        box=np.zeros((H,W),np.uint8); box[y0-pad:y1+pad,x0-pad:x1+pad]=1
        core=cores[k]
        lim=cv2.dilate(core,e(R))
        m=(((ds>T).astype(np.uint8))&lim&box)|core
        m=cv2.morphologyEx(m,cv2.MORPH_CLOSE,e(CRF.get(k+1,6))); m=binary_fill_holes(m).astype(np.uint8)
        for poly in ADDP.get(k+1,[]): cv2.fillPoly(m,[np.array(poly,np.int32)],1)
        oth=np.zeros((H,W),np.uint8)
        for j in range(len(B)):
            if j==k: continue
            (a0,b0,a1,b1),_=B[j]
            if a1<x0-30 or a0>x1+30 or b1<y0-30 or b0>y1+30: continue
            oth|=cores[j]
        m=(m&(1-cv2.dilate(oth,e(3)))).astype(np.uint8)
        for poly in CUTP.get(k+1,[]):
            cv2.fillPoly(m,[np.array(poly,np.int32)],0)
        if (k+1) in MANP:
            m=np.zeros((H,W),np.uint8); cv2.fillPoly(m,[np.array(MANP[k+1],np.int32)],1)
        m=cv2.morphologyEx(m,cv2.MORPH_OPEN,e(3))
        n,l,st,_=cv2.connectedComponentsWithStats(m)
        if n>2: m=(l==1+np.argmax(st[1:,4])).astype(np.uint8)
        M[k]=m
    return M
def tile(M,ids,out,S=3,cell=(420,420)):
    pk=cv2.imread('/tmp/shin/pk.png')
    cols=3; rows=(len(ids)+cols-1)//cols
    canvas=np.full((rows*cell[1],cols*cell[0],3),255,np.uint8)
    for i,n in enumerate(ids):
        (x0,y0,x1,y1),_=B[n-1]; m=12; X0,Y0,X1,Y1=x0-m,y0-m,x1+m,y1+m
        c=cv2.resize(pk[Y0:Y1,X0:X1],None,fx=S,fy=S,interpolation=cv2.INTER_CUBIC)
        mk=cv2.resize(M[n-1][Y0:Y1,X0:X1],None,fx=S,fy=S,interpolation=cv2.INTER_NEAREST)
        cs,_=cv2.findContours(mk,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE)
        cv2.drawContours(c,cs,-1,(0,0,255),2)
        for x in range((X0//20+1)*20,X1,20):
            cv2.putText(c,str(x),((x-X0)*S,10),cv2.FONT_HERSHEY_SIMPLEX,0.3,(255,0,0),1); cv2.line(c,((x-X0)*S,0),((x-X0)*S,6),(255,0,0),1)
        for y in range((Y0//20+1)*20,Y1,20):
            cv2.putText(c,str(y),(0,(y-Y0)*S),cv2.FONT_HERSHEY_SIMPLEX,0.3,(255,0,0),1); cv2.line(c,(0,(y-Y0)*S),(6,(y-Y0)*S),(255,0,0),1)
        sc=min(cell[0]/c.shape[1],cell[1]/c.shape[0]); c=cv2.resize(c,None,fx=sc,fy=sc)
        cv2.putText(c,str(n),(30,40),cv2.FONT_HERSHEY_SIMPLEX,0.8,(0,128,0),2)
        r,cc_=divmod(i,cols); canvas[r*cell[1]:r*cell[1]+c.shape[0],cc_*cell[0]:cc_*cell[0]+c.shape[1]]=c
    cv2.imwrite(out,canvas)
if __name__=='__main__':
    M=build(); pickle.dump(M,open('/tmp/shin/M3.pkl','wb'))
    ids=[int(a) for a in sys.argv[1:]]
    tile(M,ids,'/tmp/shin/v.png')
