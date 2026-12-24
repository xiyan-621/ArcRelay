// Running simulation ported from the standalone 400 m track model.
const RunningRouteModel = (() => {
  'use strict';

  const LAP = 400;
  const STRAIGHT = 84.39;
  const HALF = STRAIGHT / 2;
  const KERB = 36.5;
  const RADIUS = 36.8;
  const LANE = 1.22;
  const LANES = 8;
  const CURVE = Math.PI * RADIUS;
  const RAW_LAP = 2 * (STRAIGHT + CURVE);
  const STRAIGHT_STATION = STRAIGHT * LAP / RAW_LAP;
  const DEFAULT_OFFSET = 0.4;
  const MIN_OFFSET = KERB - RADIUS + 0.15;
  const MAX_OFFSET = KERB - RADIUS + LANES * LANE - 0.15;
  const RUN_LANES = [1, 2, 3, 4, 5, 6];
  const MAX_RUNNING_OFFSET = KERB - RADIUS + RUN_LANES.length * LANE - 0.15;

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const wrap = (value, modulus) => ((value % modulus) + modulus) % modulus;
  const mix = (a, b, fraction) => a + (b - a) * fraction;

  function ease(fraction) {
    const t = clamp(fraction, 0, 1);
    return t ** 3 * (10 + t * (-15 + 6 * t));
  }

  function trackPoint(station, offset = 0) {
    const s = wrap(station, LAP) * RAW_LAP / LAP;
    const radius = RADIUS + offset;
    const isBottom = s < STRAIGHT;
    const isTop = s >= STRAIGHT + CURVE && s < 2 * STRAIGHT + CURVE;
    if (isBottom || isTop) {
      const u = isBottom ? s : s - (STRAIGHT + CURVE);
      const nx = 0;
      const ny = isBottom ? -1 : 1;
      return { x: ny * (HALF - u), y: ny * radius, nx, ny, toBend: Math.min(u, STRAIGHT - u), terrain: 'straight' };
    }
    const right = s < STRAIGHT + CURVE;
    const start = right ? STRAIGHT : 2 * STRAIGHT + CURVE;
    const angle = (s - start) / RADIUS + (right ? -Math.PI / 2 : Math.PI / 2);
    const nx = Math.cos(angle);
    const ny = Math.sin(angle);
    return { x: (right ? HALF : -HALF) + radius * nx, y: radius * ny, nx, ny, toBend: 0, terrain: 'bend' };
  }

  function projectPoint(x, y) {
    const middle = clamp(x, -HALF, HALF);
    const dx = x - middle;
    const offset = Math.hypot(dx, y) - RADIUS;
    let s;
    if (dx > 0) {
      s = STRAIGHT + (Math.atan2(y, dx) + Math.PI / 2) * RADIUS;
    } else if (dx < 0) {
      s = 2 * STRAIGHT + CURVE + wrap(Math.atan2(y, dx) - Math.PI / 2, 2 * Math.PI) * RADIUS;
    } else {
      s = y < 0 ? x + HALF : STRAIGHT + CURVE + HALF - x;
    }
    return { station: wrap(s * LAP / RAW_LAP, LAP), offset };
  }

  function makeRandom(seed) {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6D2B79F5) >>> 0;
      let number = Math.imul(state ^ (state >>> 15), 1 | state);
      number ^= number + Math.imul(number ^ (number >>> 7), 61 | number);
      return ((number ^ (number >>> 14)) >>> 0) / 4294967296;
    };
  }

  function normalSampler(random) {
    let spare;
    return () => {
      if (spare !== undefined) {
        const value = spare;
        spare = undefined;
        return value;
      }
      const radius = Math.sqrt(-2 * Math.log(1 - random()));
      const angle = 2 * Math.PI * random();
      spare = radius * Math.sin(angle);
      return radius * Math.cos(angle);
    };
  }

  function lognormal(mean, cv, normal) {
    if (cv === 0) return mean;
    const variance = Math.log1p(cv * cv);
    return mean * Math.exp(Math.sqrt(variance) * normal() - variance / 2);
  }

  function gaussianField(nominal, length, random) {
    const normal = normalSampler(random);
    const step = Math.min(5, length / 2);
    const h = step / length;
    const decay = Math.exp(-h);
    const a = (1 + h) * decay;
    const b = h * decay;
    const c = -b;
    const d = (1 - h) * decay;
    // Exact Matérn 3/2 update for the value and its scaled spatial derivative.
    // The stationary covariance of the pair is the identity, so the innovation covariance is I − F Fᵀ.
    const q00 = Math.sqrt(Math.max(0, 1 - a * a - b * b));
    const q10 = -(a * c + b * d) / q00;
    const q11 = Math.sqrt(Math.max(0, 1 - c * c - d * d - q10 * q10));
    const count = Math.ceil(nominal / step) + 1;
    const values = new Float64Array(count);
    const rates = new Float64Array(count);
    values[0] = normal();
    rates[0] = normal();
    for (let i = 1; i < count; i++) {
      const x = values[i - 1];
      const v = rates[i - 1];
      const innovation = normal();
      values[i] = a * x + b * v + q00 * innovation;
      rates[i] = c * x + d * v + q10 * innovation + q11 * normal();
    }

    return distance => {
      const location = distance / step;
      const index = Math.min(Math.floor(location), count - 2);
      const t = location - index;
      const t2 = t * t;
      const t3 = t2 * t;
      return (2 * t3 - 3 * t2 + 1) * values[index] + (t3 - 2 * t2 + t) * h * rates[index]
        + (3 * t2 - 2 * t3) * values[index + 1] + (t3 - t2) * h * rates[index + 1];
    };
  }

  function weightedSample(items, random) {
    let total = 0;
    let selected;
    for (const item of items) {
      total += item.weight;
      if (item.weight > 0 && random() * total < item.weight) selected = item;
    }
    return selected;
  }

  function routeMeters(laps, start, finish, direction) {
    return laps * LAP + wrap(direction * (finish - start), LAP);
  }

  function laneCenter(lane) {
    return KERB - RADIUS + (lane - 0.5) * LANE;
  }

  function laneNumber(offset) {
    return clamp(Math.floor((RADIUS - KERB + offset) / LANE) + 1, 1, LANES);
  }

  function transitionProfile(changes, finalValue) {
    return progress => {
      let low = 0;
      let high = changes.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (changes[middle].end <= progress) low = middle + 1;
        else high = middle;
      }
      const change = changes[low];
      if (!change) return finalValue;
      return mix(change.from, change.to, ease((progress - change.begin) / (change.end - change.begin)));
    };
  }

  function planRunningLanes(settings, nominal, random) {
    const { startOffset, laneGap, laneGapCv } = settings;
    const normal = normalSampler(random);
    let lane = Math.min(RUN_LANES.length, laneNumber(startOffset));
    let begin = lognormal(laneGap, laneGapCv, normal);
    const changes = [];

    while (begin < nominal) {
      const choices = RUN_LANES.filter(candidate => candidate !== lane).map(candidate => ({
        lane: candidate, weight: Math.exp(-.21 * Math.abs(candidate - lane))
      }));
      const next = weightedSample(choices, random).lane;
      const end = begin + clamp(lognormal(43, .24, normal), 30, 65) + 17 * (Math.abs(next - lane) - 1);
      if (end > nominal - 8) break;
      changes.push({ begin, end, from: laneCenter(lane), to: laneCenter(next) });
      lane = next;
      begin = end + lognormal(laneGap, laneGapCv, normal);
    }
    return transitionProfile(changes, laneCenter(lane));
  }

  function planWalks(settings, nominal, runningLaneAt, random) {
    const { start, direction, walkInterval, walkIntervalCv, walkLength, walkLengthCv, walkLane, bendWalkLane, walkTerrain } = settings;
    if (!walkInterval) return [];

    const normal = normalSampler(random);
    const referenceBraking = clamp(18000 / settings.paceSeconds, 47, 86);
    const routeBuffer = Math.min(31, nominal * 0.05);
    const end = start + direction * nominal;
    const firstLap = Math.floor(Math.min(start, end) / LAP);
    const lastLap = Math.floor(Math.max(start, end) / LAP);
    const slots = [];
    const halfLap = LAP / 2;
    for (let lap = firstLap; lap <= lastLap; lap++) {
      for (const halfStart of [lap * LAP, lap * LAP + halfLap]) {
        const straight = direction * (halfStart - start);
        const join = direction * (halfStart + STRAIGHT_STATION - start);
        const turnEnd = direction * (halfStart + halfLap - start);
        for (const [terrain, a, b] of [['straight', straight, join], ['bend', join, turnEnd]]) {
          if (walkTerrain !== 'mixed' && walkTerrain !== terrain) continue;
          const entry = Math.min(a, b);
          if (Math.max(a, b) > 0 && entry < nominal) slots.push({ first: entry + 5, last: Math.max(a, b) - 5, entry, terrain });
        }
      }
    }

    const breaks = [];
    const used = [];
    const gap = () => lognormal(walkInterval, walkIntervalCv, normal);
    const placementSpread = clamp(walkInterval * .17, 22, 80);
    let target = gap();
    while (target < nominal) {
      const length = clamp(lognormal(walkLength, walkLengthCv, normal), 8, 55);
      const braking = referenceBraking * clamp(lognormal(1, .12, normal), .83, 1.25);
      const acceleration = (referenceBraking + 6) * clamp(lognormal(1, .12, normal), .83, 1.25);
      const approach = braking + 17;
      const returnLength = acceleration + 12;
      const earliest = (breaks.length ? breaks.at(-1).end + 18 : routeBuffer) + approach;
      const preferred = Math.max(target, earliest + length / 2);
      const outerLane = bendWalkLane || (random() < .52 ? 8 : 7);
      const candidates = [];
      for (const slot of slots) {
        const onBend = slot.terrain === 'bend';
        const radiusRatio = onBend ? RADIUS / (RADIUS + laneCenter(outerLane)) : 1;
        // Convert the requested walking distance to reference-line metres for the larger outside arc.
        const halfWalk = length * radiusRatio * LAP / RAW_LAP / 2;
        const low = Math.max(slot.first + halfWalk, earliest + halfWalk, preferred - 2 * placementSpread);
        const high = Math.min(slot.last - halfWalk, nominal - routeBuffer - returnLength - halfWalk, preferred + 2 * placementSpread);
        if (low >= high) continue;
        const cells = Math.ceil((high - low) / 3);
        const width = (high - low) / cells;
        for (let i = 0; i < cells; i++) {
          const center = low + (i + random()) * width;
          const station = wrap(start + direction * center, LAP);
          const overlaps = used.reduce((total, rest) => {
            const separation = halfWalk + rest.halfWalk + .8;
            const distance = Math.abs(station - rest.station);
            return total + Math.max(0, 1 - Math.min(distance, LAP - distance) / separation);
          }, 0);
          const positionError = (center - preferred) / placementSpread;
          const entryPreference = onBend ? .65 + .55 * Math.exp(-(center - halfWalk - slot.entry) / 48) : 1;
          const weight = width * entryPreference * Math.exp(-(positionError ** 2) / 2 - 4 * overlaps);
          candidates.push({ center, station, halfWalk, terrain: slot.terrain, weight });
        }
      }
      const choice = weightedSample(candidates, random);
      if (!choice) {
        target = preferred + Math.max(35, gap());
        continue;
      }
      const { center, halfWalk, terrain } = choice;
      const walkStart = center - halfWalk;
      const walkEnd = center + halfWalk;
      const runningLane = laneNumber(runningLaneAt(walkStart - approach / 2));
      const recoveryLane = terrain === 'bend' ? outerLane : walkLane || clamp(runningLane + (random() < .4 ? 2 : 1), 4, 7);
      breaks.push({
        begin: walkStart - approach, walkStart, walkEnd, end: walkEnd + returnLength,
        slowStart: walkStart - braking, speedEnd: walkEnd + acceleration, offset: laneCenter(recoveryLane)
      });
      used.push(choice);
      target = center + gap();
    }
    return breaks;
  }

  function sampleDistances(nominal, breaks) {
    const cuts = [0, ...breaks.flatMap(rest => [rest.begin, rest.walkStart, rest.walkEnd, rest.end]), nominal];
    const distances = [0];
    for (let i = 1; i < cuts.length; i++) {
      const from = cuts[i - 1];
      const to = cuts[i];
      const count = Math.ceil(Math.max((to - from) / 0.45, cuts.length === 2 ? 8 : 1));
      for (let j = 1; j < count; j++) distances.push(mix(from, to, j / count));
      distances.push(to);
    }
    return distances;
  }

  function restMotion(progress, rest) {
    if (!rest || progress < rest.begin) return { phase: 'run', speedWeight: 0, laneWeight: 0 };
    if (progress < rest.walkStart) {
      return { phase: 'slow', speedWeight: ease((progress - rest.slowStart) / (rest.walkStart - rest.slowStart)),
        laneWeight: ease((progress - rest.begin) / (rest.walkStart - rest.begin)) };
    }
    if (progress < rest.walkEnd) return { phase: 'walk', speedWeight: 1, laneWeight: 1 };
    return { phase: 'resume', speedWeight: 1 - ease((progress - rest.walkEnd) / (rest.speedEnd - rest.walkEnd)),
      laneWeight: 1 - ease((progress - rest.walkEnd) / (rest.end - rest.walkEnd)) };
  }

  function segmentTime(previous, point, runScale) {
    const combinedSpeed = (previous.runComponent + point.runComponent) * runScale + previous.walkComponent + point.walkComponent;
    return 2 * (point.distance - previous.distance) / combinedSpeed;
  }

  function fitRunningSpeed(points, paceSeconds, hasWalks) {
    const target = points.at(-1).distance * paceSeconds / 1000;
    const durationAt = scale => {
      let duration = 0;
      for (let i = 1; i < points.length; i++) duration += segmentTime(points[i - 1], points[i], scale);
      return duration;
    };
    if (!hasWalks) return durationAt(1) / target;

    let walkingTime = 0;
    let minimumRunScale = 0;
    for (let i = 1; i < points.length; i++) {
      const previous = points[i - 1];
      const point = points[i];
      if (previous.phase === 'walk') walkingTime += segmentTime(previous, point, 1);
      if (previous.runComponent > 0) minimumRunScale = Math.max(minimumRunScale, previous.walkSpeed / previous.relativeSpeed);
    }
    if (target <= walkingTime) throw new Error('仅步行就会达到或超过目标用时。请缩短步行段、减少步行次数或放慢全程配速。');
    let lower = minimumRunScale;
    if (durationAt(lower) < target) throw new Error('全程配速过慢，跑步会比设定的步行还慢。请降低步行时速、调整全程配速或关闭走路段。');
    let upper = Math.max(lower * 2, 2000 / paceSeconds);
    while (durationAt(upper) > target) upper *= 2;
    for (let i = 0; i < 42; i++) {
      const middle = (lower + upper) / 2;
      if (durationAt(middle) > target) lower = middle;
      else upper = middle;
    }
    return (lower + upper) / 2;
  }

  function simulate(settings, course) {
    const { laps, start, finish, direction, startOffset, finishOffset, seed, speedVariation, drift, bend } = settings;
    const nominal = routeMeters(laps, start, finish, direction);
    if (nominal <= 0) throw new Error('起终点里程相同，请增加一整圈或选择不同的终点。');

    const driftAt = gaussianField(nominal, settings.driftCorrelation, makeRandom(seed ^ 0x63033F4A));
    const tempoAt = gaussianField(nominal, settings.speedCorrelation, makeRandom(seed ^ 0xA72C5B17));
    const runningLaneAt = planRunningLanes(settings, nominal, makeRandom(seed ^ 0x91AFE21C));
    const breaks = planWalks(settings, nominal, runningLaneAt, makeRandom(seed ^ 0xC5D24703));
    const samples = sampleDistances(nominal, breaks);
    const walkSpeedAt = breaks.length ? gaussianField(nominal, 8, makeRandom(seed ^ 0x33F2DB17)) : null;
    const walkDriftAt = breaks.length ? gaussianField(nominal, 7, makeRandom(seed ^ 0xB52F9C68)) : null;
    const startBlendLength = Math.min(29 + 6 * Math.abs(startOffset - DEFAULT_OFFSET), nominal / 2);
    const finishBlendLength = Math.min(29 + 6 * Math.abs(finishOffset - DEFAULT_OFFSET), nominal / 2);
    const points = [];
    let restIndex = 0;

    for (let i = 0; i < samples.length; i++) {
      const progress = samples[i];
      if (restIndex < breaks.length && progress >= breaks[restIndex].end) restIndex++;
      const rest = breaks[restIndex];
      const { phase, speedWeight, laneWeight } = restMotion(progress, rest);
      const station = i === samples.length - 1 ? finish : wrap(start + direction * progress, LAP);
      const reference = trackPoint(station);
      const turnWeight = 1 - ease(reference.toBend / 23);
      const lateralShape = driftAt(progress) + 0.72 * turnWeight * bend;
      const laneOffset = runningLaneAt(progress);
      const room = lateralShape < 0 ? laneOffset - MIN_OFFSET : MAX_RUNNING_OFFSET - laneOffset;
      // Keep ordinary running within the first six lanes while allowing small motion around each running line.
      const baseline = laneOffset + room * Math.tanh(drift * lateralShape / room);
      const startBlend = 1 - ease(progress / startBlendLength);
      const finishBlend = 1 - ease((nominal - progress) / finishBlendLength);
      const runningOffset = baseline * (1 - startBlend - finishBlend) + startOffset * startBlend + finishOffset * finishBlend;
      const offset = clamp(laneWeight ? mix(runningOffset, rest.offset + .16 * Math.tanh(walkDriftAt(progress)), laneWeight) : runningOffset, MIN_OFFSET, MAX_OFFSET);
      const previous = points[i - 1];
      const position = course ? course.point(station, offset) : {
        x: reference.x + reference.nx * offset, y: reference.y + reference.ny * offset, nx: reference.nx, ny: reference.ny
      };
      const distance = previous ? previous.distance + Math.hypot(position.x - previous.x, position.y - previous.y) : 0;
      if (previous && distance === previous.distance) throw new Error('起终点太近，请将其中一个点移远一些。');
      const tempo = speedVariation ? 3 * Math.tanh(tempoAt(progress) / 3) : 0;
      const relativeSpeed = Math.exp(speedVariation * (tempo - .28 * turnWeight));
      const walkSpeed = walkSpeedAt ? settings.walkKmh / 3.6 * (1 + .04 * Math.tanh(walkSpeedAt(progress))) : 0;
      points.push({ ...position, distance, offset, station, progress, phase, terrain: reference.terrain, tempo, relativeSpeed, walkSpeed,
        runComponent: relativeSpeed * (1 - speedWeight), walkComponent: walkSpeed * speedWeight, time: 0 });
    }

    // Pace fitting changes the running speed. The walking speed remains independent of the selected pace.
    const runScale = fitRunningSpeed(points, settings.paceSeconds, breaks.length > 0);
    const phases = { run: { distance: 0, duration: 0 }, slow: { distance: 0, duration: 0 }, walk: { distance: 0, duration: 0 }, resume: { distance: 0, duration: 0 } };
    const walkSpans = [];
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const before = points[Math.max(0, i - 1)];
      const after = points[Math.min(points.length - 1, i + 1)];
      p.speed = p.runComponent * runScale + p.walkComponent;
      p.heading = Math.atan2(after.y - before.y, after.x - before.x);
      if (i > 0) {
        const dt = segmentTime(before, p, runScale);
        p.time = before.time + dt;
        phases[before.phase].distance += p.distance - before.distance;
        phases[before.phase].duration += dt;
        if (p.phase === 'walk' && before.phase !== 'walk') walkSpans.push({ first: i, terrain: p.terrain });
        if (p.phase !== 'walk' && before.phase === 'walk') walkSpans.at(-1).last = i;
      }
    }
    const end = points.at(-1);

    // A change in heading generates normal acceleration. Project it onto the track's outward direction.
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const before = points[Math.max(0, i - 1)];
      const after = points[Math.min(points.length - 1, i + 1)];
      const dt = after.time - before.time;
      const turnAngle = wrap(after.heading - before.heading + Math.PI, 2 * Math.PI) - Math.PI;
      const normalProjection = -Math.sin(p.heading) * p.nx + Math.cos(p.heading) * p.ny;
      p.along = (after.speed - before.speed) / dt;
      p.side = p.speed * turnAngle / dt * normalProjection;
    }

    return { points, duration: end.time, distance: end.distance, nominal, settings, walkSpans, phases };
  }

  function sampleAt(points, time) {
    let low = 0;
    let high = points.length - 1;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (points[middle].time <= time) low = middle;
      else high = middle;
    }
    const a = points[low];
    const b = points[high];
    const fraction = clamp((time - a.time) / (b.time - a.time), 0, 1);
    const discretePoint = fraction === 1 ? b : a;
    const sample = { index: low, time, phase: discretePoint.phase, terrain: discretePoint.terrain };
    // Integrating a linear speed ramp over this interval preserves distance through acceleration and braking.
    const spatialFraction = fraction * mix(a.speed, b.speed, fraction / 2) / mix(a.speed, b.speed, 0.5);
    for (const key of ['x', 'y', 'distance', 'offset', 'progress']) sample[key] = mix(a[key], b[key], spatialFraction);
    for (const key of ['speed', 'along', 'side']) sample[key] = mix(a[key], b[key], fraction);
    sample.tempo = mix(a.tempo, b.tempo, spatialFraction);
    const angle = wrap(b.heading - a.heading + Math.PI, 2 * Math.PI) - Math.PI;
    sample.heading = a.heading + angle * spatialFraction;
    return sample;
  }

  return { simulate, sampleAt, wrap, makeRandom, normalSampler, lognormal, LAP, KERB, RADIUS, LANE, LANES, DEFAULT_OFFSET, MIN_OFFSET, MAX_OFFSET, STRAIGHT, CURVE, RAW_LAP };
})();
