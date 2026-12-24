"""Hidden WebView2 smoke test. Runs the packaged UI without a phone bridge."""
from pathlib import Path
import json
import sys
import threading
import traceback

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "location_ui"))
report = ROOT / ".runtime" / "verify-window.json"
report.parent.mkdir(exist_ok=True)
result = {"ok": False}
try:
    import app
    import webview
    window=webview.create_window("LocationDesk UI test",app.create_web_app(),hidden=True,
                                 width=1250,height=820,http_port=0)
    def loaded():
        try:
            snapshot=window.evaluate_js("""
              (() => {
                const get=id=>document.getElementById(id);
                const sample=(id,mode)=>{
                  document.querySelector('[data-venue="'+id+'"]').click();
                  get('route-tab').click();
                  get('run-panel').open=true;
                  get('run-seed').value="20261224";
                  get('run-strategy').value=mode;
                  get('run-form').requestSubmit();
                  return {venue:trackLayer.current().id, points:Number(get('route-total').textContent),
                    distance:get('route-distance-value').textContent,
                    first:get('route-points').querySelector('li button')?.title};
                };
                return {title:document.title, builtins:document.querySelectorAll('[data-venue]').length,
                  sufe:sample('sufe-wudong','normal'), zju:sample('zju-zjg-west','observation'),
                  east:sample('zju-zjg-east','normal'),
                  fields:document.querySelectorAll('.leaflet-tooltip.field-name').length};
              })()
            """)
            result.update(snapshot)
            assert snapshot['builtins']==3 and snapshot['fields']==2, snapshot
            assert snapshot['sufe']['venue']=='sufe-wudong' and snapshot['sufe']['points']==213
            assert snapshot['zju']['venue']=='zju-zjg-west' and snapshot['zju']['points']==185
            assert snapshot['east']['venue']=='zju-zjg-east' and snapshot['east']['points']==214
            assert "120.078" in snapshot["east"]["first"] and "120.076" in snapshot["zju"]["first"]
            assert "31.30" in snapshot["sufe"]["first"] and "30.30" in snapshot["zju"]["first"]
            result["ok"]=True
        except Exception:
            result["error"]=traceback.format_exc()
        finally:
            window.destroy()
    window.events.loaded+=loaded
    watchdog=threading.Timer(30,window.destroy)
    watchdog.daemon=True
    watchdog.start()
    webview.start(gui="edgechromium",http_server=False,private_mode=True,
                  storage_path=str(ROOT/".runtime"/"check-webview"),debug=False)
    watchdog.cancel()
except Exception:
    result["error"]=traceback.format_exc()
report.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf-8")
if sys.stdout:print(json.dumps(result))
raise SystemExit(0 if result["ok"] else 1)
