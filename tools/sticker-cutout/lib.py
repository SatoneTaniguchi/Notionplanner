import cv2,numpy as np,json,io,base64,sys
from PIL import Image
sys.path.insert(0,'/tmp/stt')
pk=cv2.imread('/tmp/stt/pk.png'); H,W=pk.shape[:2]
seeds=[(89,203),(203,200),(328,214),(431,217),(106,317),(261,317),(397,322),(100,414),(194,428),(300,414),(417,406),
(83,528),(203,528),(333,528),(436,533),(106,653),(256,644),(394,653),(83,756),(189,756),(306,756),(422,756),
(94,867),(214,867),(339,864),(439,872),(111,972),(214,967),(297,972),(419,972)]
masks=np.load('/tmp/stt/masks.npy')
# paper field & full diff
lab=cv2.cvtColor(pk,cv2.COLOR_BGR2LAB).astype(np.float32)
hsv=cv2.cvtColor(pk,cv2.COLOR_BGR2HSV)
tray=np.zeros((H,W),bool); tray[148:1050,30:490]=True
cand=tray&(hsv[...,1]<28)&(hsv[...,2]>215)
w=cand.astype(np.float32)
paper=cv2.GaussianBlur(lab*w[...,None],(0,0),40)/(cv2.GaussianBlur(w,(0,0),40)[...,None]+1e-6)
dfull=np.sqrt(((lab-paper)**2).sum(2))
paperbgr=cv2.cvtColor(np.clip(paper,0,255).astype(np.uint8),cv2.COLOR_LAB2BGR)

F=np.load('/tmp/stt/F.npy')
