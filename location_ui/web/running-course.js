"use strict";

function createLocalFrame(origin) {
  const radians = Math.PI / 180;
  const semiMajorAxis = 6378137;
  const eccentricitySquared = 6.6943799901413165e-3;
  const latitude = origin.lat * radians;
  const w = Math.sqrt(1 - eccentricitySquared * Math.sin(latitude) ** 2);
  // WGS84 local east/north metres, linearized at the centre of this small course.
  const longitudeScale = radians * semiMajorAxis * Math.cos(latitude) / w;
  const latitudeScale = radians * semiMajorAxis * (1 - eccentricitySquared) / w ** 3;

  function local(lat, lon) {
    return {x: (lon - origin.lon) * longitudeScale, y: (lat - origin.lat) * latitudeScale};
  }

  function toWgs84({x, y}) {
    return [origin.lat + y / latitudeScale, origin.lon + x / longitudeScale];
  }

  return {local, toWgs84};
}

function createRunningCourse(geometry, model = RunningRouteModel) {
  const {LAP, STRAIGHT, CURVE, RAW_LAP, KERB, RADIUS, LANE, LANES, MIN_OFFSET, MAX_OFFSET, wrap} = model;
  const sections = ["west", "south", "east", "north"];
  const knots = [0, STRAIGHT, STRAIGHT + CURVE, 2 * STRAIGHT + CURVE, RAW_LAP];
  const innerOffset = KERB - RADIUS;
  const trackWidth = LANE * LANES;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const {local, toWgs84} = createLocalFrame(geometry.origin);

  function crossSection(station) {
    const meters = wrap(station, LAP) * RAW_LAP / LAP;
    let index = 0;
    while (index < sections.length - 1 && meters >= knots[index + 1]) index++;
    const name = sections[index];
    const t = (meters - knots[index]) / (knots[index + 1] - knots[index]);
    const start = local(...geometry.inner.at(name, t));
    const end = local(...geometry.outer.at(name, t));
    return {start, dx: end.x - start.x, dy: end.y - start.y};
  }

  function point(station, offset) {
    const {start, dx, dy} = crossSection(station);
    const fraction = clamp((offset - innerOffset) / trackWidth, 0, 1);
    const length = Math.hypot(dx, dy);
    return {x: start.x + fraction * dx, y: start.y + fraction * dy, nx: dx / length, ny: dy / length};
  }

  function project(lat, lon) {
    const target = local(lat, lon);
    function closest(station) {
      const {start, dx, dy} = crossSection(station);
      const x = target.x - start.x;
      const y = target.y - start.y;
      const fraction = clamp((x * dx + y * dy) / (dx * dx + dy * dy), 0, 1);
      return {station, fraction, squaredDistance: (x - fraction * dx) ** 2 + (y - fraction * dy) ** 2};
    }

    let best = closest(0);
    for (let station = 1; station < LAP; station++) {
      const candidate = closest(station);
      if (candidate.squaredDistance < best.squaredDistance) best = candidate;
    }
    // Refine the nearest cross-section around the best metre, including the lap seam.
    const goldenRatio = (Math.sqrt(5) - 1) / 2;
    let low = best.station - 1;
    let high = best.station + 1;
    let left = closest(high - goldenRatio * (high - low));
    let right = closest(low + goldenRatio * (high - low));
    for (let iteration = 0; iteration < 32; iteration++) {
      if (left.squaredDistance < right.squaredDistance) {
        high = right.station;
        right = left;
        left = closest(high - goldenRatio * (high - low));
      } else {
        low = left.station;
        left = right;
        right = closest(low + goldenRatio * (high - low));
      }
    }
    best = closest((low + high) / 2);
    return {
      station: wrap(best.station, LAP),
      offset: clamp(innerOffset + best.fraction * trackWidth, MIN_OFFSET, MAX_OFFSET),
      distance: Math.sqrt(best.squaredDistance)
    };
  }


  function outwardFrame(station, offset) {
    const {dx, dy} = crossSection(station);
    const length = Math.hypot(dx, dy);
    const fraction = clamp((offset - innerOffset) / trackWidth, 0, 1);
    return {nx: dx / length, ny: dy / length, toOuter: (1 - fraction) * length};
  }

  return {point, project, toWgs84, outwardFrame, local};
}

function sampleRunningRoute(result, course, interval, model = RunningRouteModel) {
  if (!Number.isFinite(interval) || interval <= 0) throw new Error("采样间隔请输入大于 0 的秒数。");
  if (result.duration / interval > 100000) throw new Error("采样点超过 10 万个，请增大采样间隔。");
  const {start, finish, direction} = result.settings;
  const coordinates = (time, station, offset, distanceMeters) => {
    const [lat, lon] = course.toWgs84(course.point(station, offset));
    return {lat: lat.toFixed(7), lon: lon.toFixed(7), time, distanceMeters};
  };
  const points = [coordinates(0, start, result.points[0].offset, 0)];
  for (let index = 1; index * interval < result.duration - 1e-8; index++) {
    const time = index * interval;
    const sample = model.sampleAt(result.points, time);
    const station = model.wrap(start + direction * sample.progress, model.LAP);
    points.push(coordinates(time, station, sample.offset, sample.distance));
  }
  points.push(coordinates(result.duration, finish, result.points.at(-1).offset, result.distance));
  return {points, preview: result.points.map(course.toWgs84)};
}
