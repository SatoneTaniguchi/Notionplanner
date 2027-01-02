import cv2,numpy as np,sys,pickle
sys.path.insert(0,'/tmp/shin')
from boxes import B
pk=cv2.imread('/tmp/shin/pk.png')
def gz(n,out,S=5,m=10,M=None):
    (x0,y0,x1,y1),_=B[n-1]; X0,Y0,X1,Y1=x0-m,y0-m,x1+m,y1+m
    c=cv2.resize(pk[Y0:Y1,X0:X1],None,fx=S,fy=S,interpolation=cv2.INTER_CUBIC)
    if M is not None:
        mk=cv2.resize(M[n-1][Y0:Y1,X0:X1],None,fx=S,fy=S,interpolation=cv2.INTER_NEAREST)
        cs,_=cv2.findContours(mk,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE); cv2.drawContours(c,cs,-1,(0,0,255),1)
    for x in range((X0//10+1)*10,X1,10):
        X=(x-X0)*S; cv2.line(c,(X,0),(X,c.shape[0]),(255,255,0) if x%50 else (0,200,255),1)
        cv2.putText(c,str(x),(X+2,12),cv2.FONT_HERSHEY_SIMPLEX,0.4,(255,0,0),1)
    for y in range((Y0//10+1)*10,Y1,10):
        Y=(y-Y0)*S; cv2.line(c,(0,Y),(c.shape[1],Y),(255,255,0) if y%50 else (0,200,255),1)
        cv2.putText(c,str(y),(2,Y-2),cv2.FONT_HERSHEY_SIMPLEX,0.4,(255,0,0),1)
    cv2.imwrite(out,c); print(c.shape)
if __name__=='__main__':
    M=pickle.load(open('/tmp/shin/M3.pkl','rb'))
    gz(int(sys.argv[1]),sys.argv[2],int(sys.argv[3]) if len(sys.argv)>3 else 5,M=M)
