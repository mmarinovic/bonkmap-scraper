import { XMLParser } from 'fast-xml-parser';
import type { CourseSegment } from './types.js';

interface TrackPoint {
  lat: number;
  lon: number;
  ele: number;
  distance: number;
}

export interface ParsedGPX {
  trackPoints: TrackPoint[];
  segments: CourseSegment[];
  totalDistanceKm: number;
  elevationGainM: number;
  elevationLossM: number;
  elevationSparkline: number[];
}

export function parseGpxContent(gpxContent: string): ParsedGPX {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
  });

  const gpx = parser.parse(gpxContent);
  const trk = gpx.gpx?.trk;

  if (!trk) {
    throw new Error('No track found in GPX file');
  }

  const trackPoints = extractTrackPoints(trk);
  const { elevationGain, elevationLoss } = calculateElevation(trackPoints);
  const segments = createSegments(trackPoints);
  const sparkline = createSparkline(trackPoints, 100);

  return {
    trackPoints,
    segments,
    totalDistanceKm: trackPoints[trackPoints.length - 1]?.distance || 0,
    elevationGainM: Math.round(elevationGain),
    elevationLossM: Math.round(elevationLoss),
    elevationSparkline: sparkline,
  };
}

function extractTrackPoints(trk: unknown): TrackPoint[] {
  const trackPoints: TrackPoint[] = [];
  const trksegs = Array.isArray((trk as { trkseg: unknown }).trkseg)
    ? (trk as { trkseg: unknown[] }).trkseg
    : [(trk as { trkseg: unknown }).trkseg];

  let cumulativeDistance = 0;
  let prevPoint: { lat: number; lon: number } | null = null;

  for (const seg of trksegs) {
    const points = Array.isArray((seg as { trkpt: unknown }).trkpt)
      ? (seg as { trkpt: unknown[] }).trkpt
      : [(seg as { trkpt: unknown }).trkpt];

    for (const pt of points) {
      const point = pt as { '@_lat': string; '@_lon': string; ele?: number };
      const lat = parseFloat(point['@_lat']);
      const lon = parseFloat(point['@_lon']);
      const ele = parseFloat(String(point.ele)) || 0;

      if (prevPoint) {
        cumulativeDistance += haversineDistance(prevPoint.lat, prevPoint.lon, lat, lon);
      }

      trackPoints.push({ lat, lon, ele, distance: cumulativeDistance });
      prevPoint = { lat, lon };
    }
  }

  return trackPoints;
}

function calculateElevation(trackPoints: TrackPoint[]): { elevationGain: number; elevationLoss: number } {
  let elevationGain = 0;
  let elevationLoss = 0;

  for (let i = 1; i < trackPoints.length; i++) {
    const diff = trackPoints[i].ele - trackPoints[i - 1].ele;
    if (diff > 0) {
      elevationGain += diff;
    } else {
      elevationLoss += Math.abs(diff);
    }
  }

  return { elevationGain, elevationLoss };
}

function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function createSegments(trackPoints: TrackPoint[]): CourseSegment[] {
  if (trackPoints.length === 0) return [];

  const segments: CourseSegment[] = [];
  const totalDistance = trackPoints[trackPoints.length - 1].distance;
  let currentStart = 0;

  for (let targetKm = 1; targetKm <= totalDistance; targetKm++) {
    let endIdx = currentStart;
    for (let i = currentStart; i < trackPoints.length; i++) {
      if (trackPoints[i].distance >= targetKm) {
        endIdx = i;
        break;
      }
      endIdx = i;
    }

    if (endIdx > currentStart) {
      segments.push(createSegment(trackPoints[currentStart], trackPoints[endIdx]));
      currentStart = endIdx;
    }
  }

  if (currentStart < trackPoints.length - 1) {
    segments.push(createSegment(trackPoints[currentStart], trackPoints[trackPoints.length - 1]));
  }

  return segments;
}

function createSegment(start: TrackPoint, end: TrackPoint): CourseSegment {
  const distance = end.distance - start.distance;
  const elevChange = end.ele - start.ele;
  const gradient = distance > 0 ? (elevChange / (distance * 1000)) * 100 : 0;

  return {
    startKm: Math.round(start.distance * 100) / 100,
    endKm: Math.round(end.distance * 100) / 100,
    startElevation: Math.round(start.ele),
    endElevation: Math.round(end.ele),
    gradient: Math.round(gradient * 10) / 10,
    distance: Math.round(distance * 100) / 100,
  };
}

function createSparkline(trackPoints: TrackPoint[], numSamples: number): number[] {
  if (trackPoints.length === 0) return [];

  const totalDistance = trackPoints[trackPoints.length - 1].distance;
  const sparkline: number[] = [];

  for (let i = 0; i < numSamples; i++) {
    const targetDist = (i / (numSamples - 1)) * totalDistance;
    const closest = trackPoints.reduce((prev, curr) =>
      Math.abs(curr.distance - targetDist) < Math.abs(prev.distance - targetDist) ? curr : prev
    );
    sparkline.push(Math.round(closest.ele));
  }

  return sparkline;
}
