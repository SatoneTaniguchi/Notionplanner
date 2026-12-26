BOX={}; NEG={}; CUTS={}; MAN={}
NOCAP=set(); NOSHADOW=set(range(40))
SHT={}; SHC={}; CAP={k:7 for k in range(40)}; SIG={k:3 for k in range(40)}
OPENR={k:3.5 for k in range(40)}; ERODE={k:1.0 for k in range(40)}

CUTS.setdefault(39,[]).append([(588.2, 1003.0), (589.5, 1030.5), (584.5, 1046.8), (577.0, 1064.2), (562.0, 1067.5), (552.0, 1067.5), (552.0, 1003.0)])
for _k in (24,36,39):
    SIG[_k]=6; OPENR[_k]=6; ERODE[_k]=2.0
for _k in (33,34,39):
    SIG[_k]=6; OPENR[_k]=6; ERODE[_k]=3.5
for _k in (33,34,39):
    SIG[_k]=6; OPENR[_k]=6; ERODE[_k]=2.0

CT={}; CLOSE={}
for _k in (24,33,34,36,39):
    CT[_k]=30; CLOSE[_k]=6; CAP[_k]=6; ERODE[_k]=1.0; OPENR[_k]=4; SIG[_k]=5
for _k in (34,36):
    CLOSE[_k]=16; CAP[_k]=7
for _k in (33,39):
    CT[_k]=20; CLOSE[_k]=9; CAP[_k]=10; OPENR[_k]=3; ERODE[_k]=0.5; SIG[_k]=4
for _k in (33,39):
    CAP[_k]=7
CUTS.setdefault(39,[]).append([(556,1000),(632,1000),(618,1010),(604,1022),(594,1036),(590,1050),(583,1062),(575,1072),(571,1086),(556,1086)])

ADD={33:[[(612,965),(612,982),(618,989),(628,992),(645,993),(664,992),(673,988),(678,980),(680,965)]]}
