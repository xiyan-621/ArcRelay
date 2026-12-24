"""Refit the three pose parameters from archived transects. Standard library only."""
import json
import math
from pathlib import Path

BASE=Path(__file__).resolve().parent


def solve3(rows):
    # Gaussian elimination with partial pivoting, applied to the 3 x 3 normal matrix.
    for col in range(3):
        k=max(range(col,3),key=lambda i: abs(rows[i][col]))
        rows[k],rows[col]=rows[col],rows[k]
        scale=rows[col][col]
        if abs(scale)<1e-12:raise ValueError("Degenerate geometry")
        rows[col]=[x/scale for x in rows[col]]
        for j in range(3):
            if j!=col:
                f=rows[j][col]
                rows[j]=[x-f*y for x,y in zip(rows[j],rows[col])]
    return [row[3] for row in rows]



def verify(reference, features):
    a, e2 = 6378137., 0.0066943799901413165
    lat0,lon0=reference["local_reference_lat_lon"]
    w=math.sqrt(1-e2*math.sin(math.radians(lat0))**2)
    sx=math.pi/180*a*math.cos(math.radians(lat0))/w
    sy=math.pi/180*a*(1-e2)/w**3

    def residual(p, east, north):
        dx, dy = east-p[0],north-p[1]
        angle=math.radians(p[2])
        u=dx*math.sin(angle)-dy*math.cos(angle)
        v=dx*math.cos(angle)+dy*math.sin(angle)
        return math.hypot(max(0,abs(u)-reference["straight_m"]/2), v)-reference["inner_radius_m"]


    def refit():
        p=list(reference["initial_pose_east_north_degrees"])
        for _ in range(18):
            matrix=[[0.0]*4 for _ in range(3)]
            for _,_,x,y,_,_,split in reference["rows"]:
                if split!="fit":continue
                r=residual(p,x,y)
                weight=min(1,reference["fit_huber_m"]/max(abs(r),1e-8))
                grad=[]
                for i in range(3):
                    q=p.copy()
                    q[i]+=1e-5
                    grad.append((residual(q,x,y)-r)/1e-5)
                for i in range(3):
                    for j in range(4):
                        matrix[i][j]+=weight*grad[i]*(grad[j] if j<3 else -r)
            delta=solve3(matrix)
            p=[x+d for x,d in zip(p,delta)]
            if math.hypot(*delta)<1e-9:break
        return p

    def summarize(p,group):
        errors=sorted(abs(residual(p,r[2],r[3])) for r in reference["rows"] if r[-1]=="check" and r[0] in group)
        def quantile(q):
            i=(len(errors)-1)*q
            return errors[int(i)]+(i-int(i))*(errors[math.ceil(i)]-errors[int(i)])
        return {"n":len(errors),"median_m":quantile(.5),"p90_m":quantile(.9),"max_m":max(errors)}

    pose=refit()
    ll=[lat0+pose[1]/sy,lon0+pose[0]/sx]
    assert max(abs(x-y) for x,y in zip(ll,reference["fit_origin_lat_lon"]))<1e-8
    assert abs(pose[2]-reference["south_to_east_degrees"])<1e-5
    result={"origin_lat_lon":ll,"south_to_east_degrees":pose[2],
            "fit_n":sum(r[-1]=="fit" for r in reference["rows"]),
            "check":{k:summarize(pose,k) for k in ("W","E","N","S","WENS")}}
    assert result["fit_n"]==reference["fit_count"]
    assert result["check"]["WENS"]["n"]==reference["check_count"]
    assert result["check"]["WENS"]["p90_m"]<1.0
    mid=reference["osm"][reference["osm_reference_way"]]["mid_bounds_lat_lon"]
    result["distance_from_osm_bbox_centre_m"]=math.hypot((mid[0]-ll[0])*sy,(mid[1]-ll[1])*sx)
    for item in features:
        if item["properties"]["venueId"]!=reference["site"]:
            continue
        points=item["geometry"]["coordinates"]
        shift=0 if item["properties"]["boundary"]=="inner" else reference["model_width_m"]
        error=max(abs(residual(pose,(lo-lon0)*sx,(la-lat0)*sy)-shift) for lo,la in points)
        assert error<.001, (item["id"],error)
    return result


def main():
    geo=json.loads((BASE/"tracks.geojson").read_text(encoding="utf-8"))
    features=geo["features"]
    assert len(features)==6
    expected={venue+"-"+edge for venue in ("sufe-wudong","zju-zjg-west","zju-zjg-east")
              for edge in ("inner","outer")}
    for f in features:
        name=f["properties"]["venueId"]+"-"+f["properties"]["boundary"]
        assert name==f["id"] and name in expected
        expected.remove(name)
        points=f["geometry"]["coordinates"]
        assert f["geometry"]["type"]=="LineString" and points[0]==points[-1] and len(points)>300
    assert not expected
    result={}
    for name in ("calibration.json","calibration-east.json"):
        calibration=json.loads((BASE/name).read_text(encoding="utf-8"))
        result[calibration["site"]]=verify(calibration,features)
    assert set(result)=={"zju-zjg-west","zju-zjg-east"}
    print(json.dumps(result,indent=2))


if __name__=="__main__":
    main()
