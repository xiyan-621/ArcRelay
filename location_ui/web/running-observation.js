// GPS observation model ported from 400米跑步轨迹模拟器/running-track.html.
// Work in the map course's local metre frame, before conversion to WGS84.
const RunningObservationModel = (() => {
  'use strict';
  const {LAP, RADIUS, wrap, sampleAt, makeRandom, normalSampler, lognormal} = RunningRouteModel;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  // Jitter one target inside each sector, then stagger the targets across laps.
  function planRecoveryTicks(route, spacing, lastTick) {
    const random = makeRandom(route.settings.seed ^ 0xF3B14D26);
    const sectors = Math.max(1, Math.round(LAP / spacing));
    const width = LAP / sectors;
    const phase = random() < .5 ? 0 : 1;
    const rotation = (random() - .5) * .24;
    const schedule = new Map();
    const normal = normalSampler(random);
    let previousRecovery = 0;
    for (let lap = 0; lap * LAP < route.nominal; lap++) {
      const fraction = ((lap + phase) % 2 ? .70 : .30) + rotation;
      for (let sector = 0; sector < sectors; sector++) {
        const target = lap * LAP + width * (sector + fraction + (random() - .5) * .32);
        if (target >= route.nominal) break;

        // Find the first whole-second fix at or beyond this station.
        let low = previousRecovery + 1;
        let high = lastTick + 1;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (sampleAt(route.points, middle).progress < target) low = middle + 1;
          else high = middle;
        }
        const room = low - previousRecovery - 3;
        if (low > lastTick || room < 2) continue;
        const desired = random() < .19
          ? clamp(Math.round(lognormal(7.5, .42, normal)), 5, 16)
          : 2 + Math.floor(random() * 4);
        const lost = Math.min(room, desired);
        schedule.set(low - lost, { recovery: low, lost });
        previousRecovery = low;
      }
    }
    return schedule;
  }

  // Samples and errors belong to the recorder, never to the running model.
  function observeRunningRoute(route, course, { strength, spacing }) {
    const random = makeRandom(route.settings.seed ^ 0x4EAC6D21);
    const normal = normalSampler(random);
    const jitter = normalSampler(makeRandom(route.settings.seed ^ 0x8B41D3C9));
    const lastTick = Math.ceil(route.duration) - 1;
    const schedule = planRecoveryTicks(route, spacing, lastTick);
    const lossTicks = [...schedule.keys(), lastTick + 1];
    let nextLoss = 0;
    let recoveryTick = -1;
    let impact = null;
    let noiseX = .45 * jitter();
    let noiseY = .45 * jitter();
    const noise = new Float64Array(2 * (lastTick + 1));
    const noiseScale = .45 * Math.sqrt(1 - .62 ** 2);
    for (let tick = 0; tick <= lastTick; tick++) {
      noiseX = .62 * noiseX + noiseScale * jitter();
      noiseY = .62 * noiseY + noiseScale * jitter();
      noise[2 * tick] = noiseX;
      noise[2 * tick + 1] = noiseY;
    }
    let drops = 0;
    let skipped = 0;
    let peakError = 0;
    let inwardCount = 0;
    let outwardCount = 0;
    let outsideCount = 0;
    const {start, direction} = route.settings;
    const frame = truth => course.outwardFrame(wrap(start + direction * truth.progress, LAP), truth.offset);
    const lapCounts = Array(Math.ceil(route.nominal / LAP)).fill(0);
    const points = [];

    function positionAt(truth, radial, tangent) {
      if (!radial && !tangent) return { x: truth.x, y: truth.y };
      const radius = RADIUS + truth.offset;
      const {nx, ny, toOuter} = frame(truth);
      radial = clamp(radial, -.81 * radius, toOuter + Math.min(8, 5 * strength));
      return { x: truth.x + radial * nx - tangent * ny, y: truth.y + radial * ny + tangent * nx };
    }

    function fixAt(time, truth, radial, tangent) {
      const { x, y } = positionAt(truth, radial, tangent);
      const index = 2 * Math.min(lastTick, Math.floor(time));
      return { x: x + noise[index], y: y + noise[index + 1] };
    }

    function decayAt(age, settle) {
      return clamp(1 - age / settle, 0, 1);
    }

    function obliqueImpact(recovery, stop, radial, tangent, settle) {
      const tail = [];
      for (let next = recovery; next <= Math.min(stop, recovery + Math.ceil(settle) + 1); next++) {
        const truth = sampleAt(route.points, next);
        tail.push({ tick: next, truth, decay: decayAt(next - recovery, settle) });
      }
      if (stop === lastTick && tail.at(-1).tick === lastTick) {
        tail.push({ tick: route.duration, truth: route.points.at(-1), decay: decayAt(route.duration - recovery, settle) });
      }
      // Limit the turn at the jump and on the return leg using actual neighboring fixes.
      // A radial offset that is safe across a long gap can form a right angle across a short one.
      const minCosine = Math.cos(52 * Math.PI / 180);
      const fits = scale => {
        let a = points.at(-2);
        let b = points.at(-1);
        for (const { tick, truth, decay } of tail) {
          const c = fixAt(tick, truth, decay * radial * scale, decay * tangent * scale);
          if (a && b) {
            const ux = b.x - a.x, uy = b.y - a.y;
            const vx = c.x - b.x, vy = c.y - b.y;
            if (ux * vx + uy * vy < minCosine * Math.hypot(ux, uy) * Math.hypot(vx, vy)) return false;
          }
          a = b;
          b = c;
        }
        return true;
      };
      // Sometimes a small bias counteracts an existing turn instead of adding to it.
      for (const sign of [1, -1]) {
        for (let scale = 1; scale >= .03; scale *= .82) {
          if (fits(scale * sign)) return { radial: radial * scale * sign, tangent: tangent * scale * sign };
        }
      }
      return { radial: 0, tangent: 0, unjoined: !fits(0) };
    }

    function recordAt(time, truth) {
      const decay = impact ? decayAt(time - recoveryTick, impact.settle) : 0;
      const { x, y } = fixAt(time, truth, decay ? decay * impact.radial : 0, decay ? decay * impact.tangent : 0);
      const deviation = Math.hypot(x - truth.x, y - truth.y);
      const {nx, ny, toOuter} = frame(truth);
      if ((x - truth.x) * nx + (y - truth.y) * ny > toOuter) outsideCount++;
      const missed = time === recoveryTick ? impact.lost : 0;
      points.push({ time, x, y, deviation, recovering: decay > 0, missed, shift: missed ? Math.sign(impact.radial) : 0, unjoined: missed > 0 && impact.unjoined === true });
      peakError = Math.max(peakError, deviation);
    }

    for (let tick = 0; tick <= lastTick; tick++) {
      if (tick < recoveryTick) continue;
      const truth = sampleAt(route.points, tick);
      const outage = schedule.get(tick);
      if (outage) {
        const { recovery, lost } = outage;
        recoveryTick = recovery;
        const recoveredTruth = sampleAt(route.points, recovery);
        const inward = random() < .78;
        const large = random() < .62;
        const mean = large ? (inward ? 43 : 38) : (inward ? 11 : 14);
        const drawMagnitude = clamp(lognormal(mean, large ? .63 : .76, normal) * (.95 + lost / 35), 2, inward ? 85 : 78);
        const skew = clamp(normal(), -2, 2);
        const magnitude = inward
          ? Math.min(.68 * drawMagnitude * strength, .81 * (RADIUS + recoveredTruth.offset))
          : Math.min(4 + 4 * strength, (1.6 + 1.15 * Math.sqrt(drawMagnitude)) * strength);
        const stop = lossTicks[++nextLoss] - 1;
        const settle = Math.min(Math.max(1, stop - recovery), (inward ? 4 : 3) + 2.5 * random());
        impact = {
          ...obliqueImpact(recovery, stop, inward ? -magnitude : magnitude, skew * Math.min(.055 * magnitude, .8), settle),
          settle,
          lost
        };
        drops++;
        lapCounts[Math.min(lapCounts.length - 1, Math.floor(recoveredTruth.progress / LAP))]++;
        if (impact.radial < 0) inwardCount++;
        if (impact.radial > 0) outwardCount++;
        skipped += lost;
        continue;
      }
      recordAt(tick, truth);
    }
    recordAt(route.duration, route.points.at(-1));
    return { points, drops, skipped, peakError, inwardCount, outwardCount, outsideCount, lapCounts };
  }

  function observationAt(points, time) {
    let low = 0;
    let high = points.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (points[mid].time <= time) low = mid;
      else high = mid;
    }
    const next = points[low + 1];
    return { point: points[low], waiting: Boolean(next?.missed && time >= next.time - next.missed) };
  }

  function sample(run, observed, course, interval) {
    if (!Number.isFinite(interval) || interval <= 0) throw new Error("采样间隔请输入大于 0 的秒数。");
    if (run.duration / interval > 100000) throw new Error("采样点超过 10 万个，请增大采样间隔。");
    const selected = new Map();
    // Keep real recorded fixes. A missing interval has no new coordinate.
    for (let index = 0; index * interval < run.duration; index++) {
      const {point, waiting} = observationAt(observed.points, index * interval);
      if (!waiting) selected.set(point.time, point);
    }
    for (let index = 0; index < observed.points.length; index++) {
      const point = observed.points[index];
      if (point.missed || observed.points[index + 1]?.missed) selected.set(point.time, point);
    }
    const last = observed.points.at(-1);
    selected.set(last.time, last);
    const points = [...selected.values()].sort((a, b) => a.time - b.time).map(point => {
      const [lat, lon] = course.toWgs84(point);
      const truth = sampleAt(run.points, point.time);
      const entry = {lat: lat.toFixed(7), lon: lon.toFixed(7), time: point.time, distanceMeters: truth.distance};
      if (point.unjoined) entry.breakBefore = true;
      return entry;
    });
    return {points};
  }

  return { observe: observeRunningRoute, at: observationAt, sample };
})();
