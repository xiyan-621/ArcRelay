"use strict";

function createWudongTrackGeometry() {
  // WGS84 reference from the Esri World Imagery export.
  const origin = { lat: 31.3059975, lon: 121.49325 };
  const bearing = 24.5 * Math.PI / 180;
  const north = -41.7;
  const south = 42.7;
  const sectionNames = ["north", "west", "south", "east"];
  const samplesPerKnot = 4;
  // Radial offsets in metres. The Esri fit was refined against visible AMap and Baidu edges.
  // The obscured portion of the south bend is interpolated between visible sections.
  // The channels are ordered north arc, west straight, south arc, east straight.
  const corrections = {
    inner: {
      north: [-2.5, -2.41, -2.26, -2.03, -1.77, -1.53, -1.32, -1.11, -0.99, -0.77, -0.61, -0.45, -0.24, -0.01, 0.2, 0.48, 1.07, 1.54, 1.81, 1.6, 1.42, 1.44, 1.63, 1.8],
      west: [1.91, 1.86, 1.76, 1.63, 1.54, 1.51, 1.47, 1.41, 1.44, 1.39, 1.31, 1.25, 1.2, 1.21, 1.2, 1.16, 1.21, 1.16],
      south: [1.14, 1.18, 1.22, 1.3, 0.41, -0.54, -0.67, -0.76, -0.8, -0.81, -0.82, -0.82, -0.83, -0.83, -0.84, -0.83, -0.88, -0.97, -1.18, -1.42, -1.81, -2.16, -2.35, -2.08],
      east: [-1.84, -1.75, -1.75, -1.83, -1.87, -2.01, -2.21, -2.44, -2.56, -2.4, -2.22, -2.08, -2, -2.06, -2.18, -2.28, -2.31, -2.41]
    },
    outer: {
      north: [0.36, -0.02, -0.47, -0.91, -1.89, -2.72, -3.04, -3.27, -3.5, -3.4, -3.23, -2.78, -2.35, -2.1, -1.78, -1.56, -1.36, -0.6, 0.03, 0.44, 0.84, 1.1, 1.36, 1.8],
      west: [2.22, 2.36, 2.51, 2.63, 2.71, 2.66, 2.43, 2.19, 1.99, 1.9, 1.92, 2.02, 2.12, 2.07, 2, 1.87, 1.67, 1.93],
      south: [2.35, 2.65, 2.94, 3.18, 3.03, 1.86, 0.81, 0.22, -0.27, -0.67, -0.69, -0.67, -0.62, -0.55, -0.46, -0.36, -0.24, -0.15, 0.11, 0.5, 0.88, 1.23, 1.51, 1.67],
      east: [1.57, 1.32, 0.99, 0.69, 0.46, 0.48, 0.79, 1.18, 1.51, 1.62, 1.48, 1.3, 1.13, 0.74, 0.63, 0.74, 0.81, 0.66]
    }
  };

  function point(along, across) {
    const east = Math.sin(bearing) * along + Math.cos(bearing) * across;
    const south = Math.cos(bearing) * along - Math.sin(bearing) * across;
    return [origin.lat - south / 110920, origin.lon + east / 95200];
  }

  function interpolateOffset(knots, position) {
    const index = Math.floor(position);
    const t = position - index;
    const at = value => knots[(value + knots.length) % knots.length];
    const before = at(index - 1);
    const start = at(index);
    const end = at(index + 1);
    const after = at(index + 2);
    return start + t * 0.5 * (end - before + t * (2 * before - 5 * start + 4 * end - after
      + t * (3 * (start - end) + after - before)));
  }

  function ring(channel, offset, radius) {
    const knots = sectionNames.flatMap(name => channel[name]);
    let firstKnot = 0;
    const starts = {};
    const sections = {};

    function at(name, t) {
      const correctedRadius = radius + interpolateOffset(knots, starts[name] + t * channel[name].length);
      if (name === "north") return point(north - correctedRadius * Math.sin(Math.PI * t), offset + correctedRadius * Math.cos(Math.PI * t));
      if (name === "south") return point(south + correctedRadius * Math.sin(Math.PI * t), offset - correctedRadius * Math.cos(Math.PI * t));
      if (name === "west") return point(north + (south - north) * t, offset - correctedRadius);
      return point(south - (south - north) * t, offset + correctedRadius);
    }

    for (const name of sectionNames) {
      const count = channel[name].length;
      const steps = count * samplesPerKnot;
      starts[name] = firstKnot;
      sections[name] = Array.from({ length: steps + 1 }, (_, index) => at(name, index / steps));
      firstKnot += count;
    }
    return {
      at,
      sections,
      contour: sectionNames.flatMap(name => sections[name].slice(0, -1))
    };
  }

  return {origin, samplesPerKnot, inner: ring(corrections.inner, 0.65, 36.1), outer: ring(corrections.outer, 1.0, 46.7)};
}
