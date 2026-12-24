import json
import os
import tempfile
import threading
from uuid import uuid4


DEFAULT_VENUE_ID = "sufe-wudong"


class PresetError(Exception):
    pass


class RoutePresets:
    def __init__(self, path):
        self.path = path
        self._lock = threading.Lock()

    def _read(self):
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return []
        except (OSError, ValueError) as exc:
            raise PresetError("无法读取本地预设文件。") from exc
        if not isinstance(data, dict) or data.get("version") != 1 or not isinstance(data.get("routes"), list):
            raise PresetError("本地预设文件的格式无法识别。")
        routes = data["routes"]
        if any(not isinstance(route, dict) or not isinstance(route.get("id"), str)
               or not isinstance(route.get("name"), str) or not isinstance(route.get("points"), list)
               or not isinstance(route.get("interval"), (int, float)) for route in routes):
            raise PresetError("本地预设文件包含无效路线。")
        return routes

    def _write(self, routes):
        temporary = None
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=self.path.parent, delete=False) as file:
                temporary = file.name
                json.dump({"version": 1, "routes": routes}, file, ensure_ascii=False, allow_nan=False)
                file.flush()
                os.fsync(file.fileno())
            os.replace(temporary, self.path)
            temporary = None
        except (OSError, ValueError) as exc:
            raise PresetError("无法写入本地预设文件。") from exc
        finally:
            if temporary:
                try:
                    os.unlink(temporary)
                except OSError:
                    pass

    @staticmethod
    def _index(routes, route_id):
        for index, route in enumerate(routes):
            if route["id"] == route_id:
                return index
        raise PresetError("找不到该预设，请重新选择。")

    @staticmethod
    def _summary(routes):
        return [{"id": route["id"], "name": route["name"], "count": len(route["points"]),
                 "venueId": route.get("venueId")} for route in routes]

    def list(self):
        with self._lock:
            return self._summary(self._read())

    def load(self, route_id):
        with self._lock:
            routes = self._read()
            return routes[self._index(routes, route_id)]

    def save(self, route_id, name, points, interval, distance_meters=None, venue_id=None):
        with self._lock:
            routes = self._read()
            saved = {"id": route_id or uuid4().hex, "name": name, "points": points, "interval": interval}
            if venue_id:
                saved["venueId"] = venue_id
            if distance_meters is not None:
                saved["distanceMeters"] = distance_meters
            if route_id:
                index = self._index(routes, route_id)
                previous = routes[index].get("venueId") or DEFAULT_VENUE_ID
                if previous != (venue_id or DEFAULT_VENUE_ID):
                    raise PresetError("不能用其他场地的路线覆盖这条预设。")
                routes[index] = saved
            else:
                routes.append(saved)
            self._write(routes)
            return saved["id"], self._summary(routes)

    def delete(self, route_id):
        with self._lock:
            routes = self._read()
            routes.pop(self._index(routes, route_id))
            self._write(routes)
            return self._summary(routes)
