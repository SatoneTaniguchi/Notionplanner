import cv2,numpy as np
from shell import *
for R in (10,12):
    print('R',R)
    for k in range(30):
        m1,ct,_=content(k)
        lim=cv2.dilate(ct,e(R)); rem=(m1&(1-lim)).sum()
        print(k+1,round(100*rem/m1.sum(),1),end=' | ')
    print()
