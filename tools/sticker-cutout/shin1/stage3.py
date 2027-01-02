import cv2,numpy as np,pickle,sys
sys.path.insert(0,'/tmp/shin')
import clean2
res=pickle.load(open('/tmp/shin/res.pkl','rb'));res2=pickle.load(open('/tmp/shin/res2.pkl','rb'))
pk=cv2.imread('/tmp/shin/pk.png')
ADD={1:[[(686,388),(694,380),(708,375),(728,372),(746,375),(756,382),(760,392),(686,396)],[(774,448),(785,446),(783,470),(782,500),(781,516),(774,516)]],
 19:[[(1048,1060),(1082,1070),(1090,1090),(1068,1096),(1050,1082)],[(1122,1070),(1152,1068),(1160,1086),(1146,1095),(1126,1091)]],
 28:[[(1070,1405),(1100,1400),(1108,1425),(1100,1438),(1082,1441),(1072,1425)],[(1110,1380),(1136,1378),(1139,1395),(1120,1399)],[(1108,1372),(1160,1370),(1172,1380),(1168,1396),(1140,1403),(1112,1396)]],
 29:[[(1200,1364),(1246,1360),(1246,1396),(1214,1404),(1206,1394),(1203,1378)],[(1288,1360),(1312,1358),(1310,1402),(1300,1402),(1296,1390),(1289,1378)]],
 10:[[(798,882),(860,884),(864,912),(852,930),(818,932),(800,915)]],
 27:[[(905,1410),(950,1408),(953,1420),(946,1440),(936,1456),(905,1456)]]}
CUT={14:[[(630,790),(651,790),(651,900),(630,900)],[(645,795),(690,795),(690,811),(672,814),(652,821),(645,821)]],
 17:[[(770,946),(792,946),(792,972),(779,970),(770,962)]],
 26:[[(680,1225),(745,1225),(745,1248),(680,1248)]],
 37:[[(1308,1638),(1342,1638),(1342,1667),(1308,1667)],[(1322,1622),(1362,1622),(1362,1652),(1322,1652)],[(1304,1618),(1340,1618),(1340,1642),(1304,1642)]]}
out=dict(res2)
for k1 in sorted(set(ADD)|set(CUT)):
    k=k1-1
    rgba2,(x0,y0,w,h)=res2[k]; raw,(rx,ry,rw,rh)=res[k]
    P=40
    X0=int(np.floor(x0))-P;Y0=int(np.floor(y0))-P;X1=int(np.ceil(x0+w))+P;Y1=int(np.ceil(y0+h))+P
    cw,ch=X1-X0,Y1-Y0
    canvas=cv2.resize(pk[Y0:Y1,X0:X1],None,fx=2,fy=2,interpolation=cv2.INTER_CUBIC)[...,::-1].copy()
    # raw (AI) rgb inside old box
    oy=int(round((ry-Y0)*2));ox=int(round((rx-X0)*2));hh,ww=raw.shape[:2]
    sel=raw[...,3]>250
    reg=canvas[oy:oy+hh,ox:ox+ww]; reg[sel[:reg.shape[0],:reg.shape[1]]]=raw[:reg.shape[0],:reg.shape[1],:3][sel[:reg.shape[0],:reg.shape[1]]]
    A=np.zeros((ch*2,cw*2),np.uint8)
    oy=int(round((y0-Y0)*2));ox=int(round((x0-X0)*2));hh,ww=rgba2.shape[:2]
    A[oy:oy+hh,ox:ox+ww]=(rgba2[...,3]>127)
    for poly in ADD.get(k1,[]):
        cv2.fillPoly(A,[np.array([[(x-X0)*2,(y-Y0)*2] for x,y in poly],np.int32)],1)
    for poly in CUT.get(k1,[]):
        cv2.fillPoly(A,[np.array([[(x-X0)*2,(y-Y0)*2] for x,y in poly],np.int32)],0)
    n,l,st,_=cv2.connectedComponentsWithStats(A)
    if n>2: A=(l==1+np.argmax(st[1:,4])).astype(np.uint8)
    rgba=np.dstack([canvas,A*255]).astype(np.uint8)
    new=clean2.clean(k,rgba)
    out[k]=(new,(X0,Y0,cw,ch))
    print(k1,'ok')
pickle.dump(out,open('/tmp/shin/res3.pkl','wb'))
