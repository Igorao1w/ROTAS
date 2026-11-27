import type { ClientStop, OptimizationMode, OriginPoint } from '../types/client';

const EARTH_RADIUS_KM = 6371;
// Urban driving factor: road paths average ~1.32x straight-line distance
const URBAN_DETOUR_FACTOR = 1.32;
// Average urban delivery speed in km/h
const AVERAGE_URBAN_SPEED_KMH = 28;

export function haversineKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

export function estimateRoadDistanceKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  return haversineKm(a, b) * URBAN_DETOUR_FACTOR;
}

export function estimateDrivingMinutes(distanceKm: number): number {
  return Math.max(1, Math.round((distanceKm / AVERAGE_URBAN_SPEED_KMH) * 60));
}

function twoOptRefine(route: ClientStop[]): ClientStop[] {
  if (route.length <= 3) return route;
  const improved = [...route];
  let changed = true;
  let iterations = 0;
  const maxIterations = 120;

  while (changed && iterations < maxIterations) {
    changed = false;
    iterations++;

    // Keep index 0 (starting stop) anchored
    for (let i = 1; i < improved.length - 2; i++) {
      for (let j = i + 1; j < improved.length - 1; j++) {
        const a = improved[i - 1];
        const b = improved[i];
        const c = improved[j];
        const d = improved[j + 1];

        if (
          a.lat === null || a.lng === null ||
          b.lat === null || b.lng === null ||
          c.lat === null || c.lng === null ||
          d.lat === null || d.lng === null
        ) {
          continue;
        }

        const currentDist =
          haversineKm({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng }) +
          haversineKm({ lat: c.lat, lng: c.lng }, { lat: d.lat, lng: d.lng });
        const swappedDist =
          haversineKm({ lat: a.lat, lng: a.lng }, { lat: c.lat, lng: c.lng }) +
          haversineKm({ lat: b.lat, lng: b.lng }, { lat: d.lat, lng: d.lng });

        if (swappedDist + 1e-6 < currentDist) {
          const reversedSegment = improved.slice(i, j + 1).reverse();
          improved.splice(i, j - i + 1, ...reversedSegment);
          changed = true;
        }
      }
    }
  }

  return improved;
}

export function recalculateSegmentMetrics(
  clients: ClientStop[],
  origin?: OriginPoint,
): ClientStop[] {
  return clients.map((client, idx) => {
    if (client.lat === null || client.lng === null) {
      return {
        ...client,
        distanceFromPrevKm: null,
        estimatedMinutesFromPrev: null,
      };
    }

    if (idx === 0) {
      if (origin && origin.type !== 'first-client' && origin.lat !== null && origin.lng !== null) {
        const dist = estimateRoadDistanceKm(
          { lat: origin.lat, lng: origin.lng },
          { lat: client.lat, lng: client.lng },
        );
        return {
          ...client,
          distanceFromPrevKm: dist,
          estimatedMinutesFromPrev: estimateDrivingMinutes(dist),
        };
      }
      return {
        ...client,
        distanceFromPrevKm: null,
        estimatedMinutesFromPrev: null,
      };
    }

    const prev = clients[idx - 1];
    if (prev.lat === null || prev.lng === null) {
      return {
        ...client,
        distanceFromPrevKm: null,
        estimatedMinutesFromPrev: null,
      };
    }

    const dist = estimateRoadDistanceKm(
      { lat: prev.lat, lng: prev.lng },
      { lat: client.lat, lng: client.lng },
    );

    return {
      ...client,
      distanceFromPrevKm: dist,
      estimatedMinutesFromPrev: estimateDrivingMinutes(dist),
    };
  });
}

/**
 * Orders clients using Nearest Neighbor (always picks the closest next address)
 * and optionally refines crossings with 2-Opt.
 */
export function optimizeClientRoute(
  clients: ClientStop[],
  options: {
    mode: OptimizationMode;
    startClientId?: string | null;
    origin?: OriginPoint;
  },
): ClientStop[] {
  const located = clients.filter((c) => c.lat !== null && c.lng !== null);
  const unlocated = clients.filter((c) => c.lat === null || c.lng === null);

  if (located.length === 0) {
    return recalculateSegmentMetrics(clients, options.origin);
  }

  const remaining = [...located];
  const ordered: ClientStop[] = [];

  // Choose first stop
  let firstIdx = 0;

  if (options.startClientId) {
    const foundIdx = remaining.findIndex((c) => c.id === options.startClientId);
    if (foundIdx !== -1) {
      firstIdx = foundIdx;
    }
  } else if (
    options.origin &&
    options.origin.type !== 'first-client' &&
    options.origin.lat !== null &&
    options.origin.lng !== null
  ) {
    // Pick the client closest to the depot / current GPS location
    let bestDist = Infinity;
    const originCoords = { lat: options.origin.lat, lng: options.origin.lng };
    remaining.forEach((c, idx) => {
      if (c.lat !== null && c.lng !== null) {
        const d = haversineKm(originCoords, { lat: c.lat, lng: c.lng });
        if (d < bestDist) {
          bestDist = d;
          firstIdx = idx;
        }
      }
    });
  }

  const [first] = remaining.splice(firstIdx, 1);
  ordered.push(first);

  // Greedy Nearest Neighbor loop: always pick the closest next unvisited street/client
  while (remaining.length > 0) {
    const current = ordered[ordered.length - 1];
    let nearestIdx = 0;
    let nearestDist = Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const candidate = remaining[i];
      if (
        current.lat !== null &&
        current.lng !== null &&
        candidate.lat !== null &&
        candidate.lng !== null
      ) {
        const dist = haversineKm(
          { lat: current.lat, lng: current.lng },
          { lat: candidate.lat, lng: candidate.lng },
        );
        if (dist < nearestDist) {
          nearestDist = dist;
          nearestIdx = i;
        }
      }
    }

    const [next] = remaining.splice(nearestIdx, 1);
    ordered.push(next);
  }

  const finalLocated = options.mode === 'two-opt' ? twoOptRefine(ordered) : ordered;
  const combined = [...finalLocated, ...unlocated];
  return recalculateSegmentMetrics(combined, options.origin);
}
