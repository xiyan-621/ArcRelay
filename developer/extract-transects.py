"""Optional check: re-extract west or east radial samples from an Esri image.
Requires NumPy and Pillow. Supply the original calibrated JPEG, not a screenshot.
The URLs and digests are in calibration*.json. A changed online raster needs a new fit.
"""
from pathlib import Path
import math, json, sys, hashlib
from urllib.parse import urlsplit, parse_qs
import numpy as np
from PIL import Image
if len(sys.argv)!=2:raise SystemExit("Usage: python developer/extract-transects.py INPUT.jpg")
image=Path(sys.argv[1])
digest=hashlib.sha256(image.read_bytes()).hexdigest()
sources=[json.loads(Path(__file__).with_name(name).read_text(encoding="utf8"))
         for name in ("calibration.json","calibration-east.json")]
meta=next((s for s in sources if s["export_sha256"]==digest),None)
if not meta:
    raise SystemExit("Image SHA-256 changed. This raster cannot validate the archived observations.")
raw=np.asarray(Image.open(image).convert("RGB"),np.float64)
data={"lat":meta["local_reference_lat_lon"][0],"lon":meta["local_reference_lat_lon"][1],
      "bbox":parse_qs(urlsplit(meta["export_url"]).query)["bbox"][0]}
guess=[*meta["initial_pose_east_north_degrees"],meta["straight_m"]/2]
lat0,lon0=data['lat'],data['lon']
w=math.sqrt(1-6.6943799901413165e-3*math.sin(math.radians(lat0))**2)
rad=math.pi/180
a=6378137
sx=rad*a*math.cos(rad*lat0)/w
sy=rad*a*(1-6.6943799901413165e-3)/w**3
def xy(la,lo):return ((lo-lon0)*sx,(la-lat0)*sy)
def ll(x,y):return (lat0+y/sy,lon0+x/sx)
def pixels(x,y):
    la,lo=ll(x,y)
    box=list(map(float,data['bbox'].split(',')))
    X=rad*a*lo; Y=a*np.log(np.tan(np.pi/4+rad*la/2))
    return (X-box[0])*raw.shape[1]/(box[2]-box[0])-.5,(box[3]-Y)*raw.shape[0]/(box[3]-box[1])-.5
def interp(x,y):
    u,v=pixels(x,y);i=np.floor(u).astype(int);j=np.floor(v).astype(int)
    i=np.clip(i,0,len(raw)-2);j=np.clip(j,0,len(raw)-2)
    dx,dy=(u-i)[...,None],(v-j)[...,None]
    return (1-dx)*((1-dy)*raw[j,i]+dy*raw[j+1,i])+dx*((1-dy)*raw[j,i+1]+dy*raw[j+1,i+1])
def section(key,t,r,model):
    x,y,theta,h=model[:4]; theta=np.radians(theta); t=np.asarray(t)
    match key:
        case 'W': s,across=h*(2*t-1),-r
        case 'E': s,across=h*(1-2*t),r
        case 'N': s,across=-h-np.sin(np.pi*t)*r,np.cos(np.pi*t)*r
        case 'S': s,across=h+np.sin(np.pi*t)*r,-np.cos(np.pi*t)*r
    return x+np.sin(theta)*s+np.cos(theta)*across,y-np.cos(theta)*s+np.sin(theta)*across
def scan(key,t):
    rs=np.arange(32,41,.04)
    dt=np.linspace(-.010,.010,15)[:,None]
    rgb=interp(*section(key,t+dt,rs[None,:],guess)).mean(axis=0)
    chroma=rgb[:,0]-rgb[:,1]
    if key in 'WE' and meta["method"]=="west_chroma_light":
        # grass-to-track transition. Require negative and positive endpoints.
        candidates=np.where((chroma[:-1]<=0)&(chroma[1:]>0))[0]
        if len(candidates)!=1 or chroma[0]>-10 or chroma[-1]<20:return None
        i=candidates[0]
        r=rs[i]-chroma[i]*.04/(chroma[i+1]-chroma[i])
        power=np.ptp(chroma)
    else:
        # East grass is pale in winter. Its straight boundaries show a drop in luminance.
        light=rgb.mean(axis=1)
        grad=light[:-20]-light[20:] if key in "WE" else light[20:]-light[:-20]
        valid=(rs[10:-10]>33.25)&(rs[10:-10]<39.25)
        i=np.where(valid,grad,-np.inf).argmax()
        r=rs[i+10]
        power=grad[i]
        if power<(11.0 if key in "WE" else 4.0):return None
    x,y=section(key,t,r,guess)
    return [key,float(t),float(x),float(y),float(r),float(power)]
rows=[]
for k,bounds in [('W',(.07,.93)),('E',(.07,.93)),('N',(.18,.82)),('S',(.14,.86))]:
    for i,t in enumerate(np.linspace(*bounds,32)):
        r=scan(k,t)
        if r: rows.append(r+['fit' if i%2==0 else 'check'])
assert len(rows)==len(meta["rows"])==meta["fit_count"]+meta["check_count"]
for actual, archived in zip(rows,meta["rows"]):
    assert actual[0]==archived[0] and actual[-1]==archived[-1]
    assert max(abs(x-y) for x,y in zip(actual[1:-1],archived[1:-1])) < 1e-6
print(f"PASS: {meta['site']} source digest, transects and split agree with all {len(rows)} archived observations")
