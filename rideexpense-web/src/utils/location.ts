import { TripLocationPoint } from '../types';
import { GOOGLE_MAPS_API_KEY } from './googleMapsLoader';

export interface DetectedCoordinate {
  latitude: number;
  longitude: number;
  accuracy?: number;
  speed?: number | null;
  heading?: number | null;
  timestamp: number;
  label: string;
}

export interface LivePositionFix {
  latitude: number;
  longitude: number;
  accuracy: number;
  speed: number | null;
  heading: number | null;
  timestamp: number;
}

export interface PlaceSuggestion {
  label: string;
  secondary?: string;
  latitude: number;
  longitude: number;
}

export interface DirectionStep {
  instruction: string;
  roadName: string;
  distanceKm: number;
  durationMin: number;
}

export interface JourneyRouteResult {
  id: string;
  summary: string;
  distanceKm: number;
  durationMin: number;
  pathPoints: TripLocationPoint[];
  steps: DirectionStep[];
}

export type MapPoiCategory =
  | 'fuel'
  | 'hospital'
  | 'mall'
  | 'college'
  | 'food'
  | 'building'
  | 'landmark';

export interface MapBuildingPoi {
  id: string;
  name: string;
  category: MapPoiCategory;
  latitude: number;
  longitude: number;
  footprint?: Array<[number, number]>;
}

export function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function calculatePolylineDistanceKm(
  points: Array<{ latitude: number; longitude: number }>,
): number {
  if (points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += haversineDistanceKm(
      points[i - 1].latitude,
      points[i - 1].longitude,
      points[i].latitude,
      points[i].longitude,
    );
  }
  return Number(total.toFixed(3));
}

async function reverseGeocodeGoogle(lat: number, lon: number): Promise<string | null> {
  if (!GOOGLE_MAPS_API_KEY) return null;
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4500);
    const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lon}&key=${encodeURIComponent(GOOGLE_MAPS_API_KEY)}`;
    const res = await fetch(url, { signal: controller.signal });
    window.clearTimeout(timer);
    if (!res.ok) return null;

    const data = (await res.json()) as {
      status?: string;
      results?: Array<{
        formatted_address?: string;
        address_components?: Array<{ long_name: string; types: string[] }>;
      }>;
    };

    if (data.status !== 'OK' || !data.results || data.results.length === 0) return null;
    const primary = data.results[0];
    const comps = primary.address_components ?? [];
    const pick = (type: string) => comps.find((c) => c.types.includes(type))?.long_name;

    const rawParts = [
      pick('route') || pick('premise') || pick('point_of_interest'),
      pick('sublocality_level_2') ||
        pick('sublocality_level_1') ||
        pick('sublocality') ||
        pick('neighborhood'),
      pick('locality') || pick('administrative_area_level_2'),
    ].filter((p): p is string => Boolean(p && p.trim()));

    const unique = rawParts.filter(
      (part, idx) => rawParts.findIndex((p) => p.toLowerCase() === part.toLowerCase()) === idx,
    );
    if (unique.length > 0) return unique.join(', ');
    if (primary.formatted_address) {
      return primary.formatted_address.split(',').slice(0, 3).map((s) => s.trim()).join(', ');
    }
    return null;
  } catch {
    return null;
  }
}

function cleanPlacePart(value?: string): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Filter out overly generic directional/taluk labels like "South" or "Coimbatore South"
  if (/^(north|south|east|west|central)$/i.test(trimmed)) return null;
  if (/\btaluk\b/i.test(trimmed)) return null;
  return trimmed;
}

async function reverseGeocodeNominatim(lat: number, lon: number): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4500);
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&zoom=18&addressdetails=1&accept-language=en`,
      {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      },
    );
    window.clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      name?: string;
      display_name?: string;
      address?: {
        road?: string;
        residential?: string;
        hamlet?: string;
        neighbourhood?: string;
        suburb?: string;
        quarter?: string;
        city_district?: string;
        city?: string;
        town?: string;
        village?: string;
        county?: string;
      };
    };
    const a = data.address;
    const rawParts = [
      cleanPlacePart(data.name) || cleanPlacePart(a?.road) || cleanPlacePart(a?.residential),
      cleanPlacePart(a?.hamlet) ||
        cleanPlacePart(a?.neighbourhood) ||
        cleanPlacePart(a?.quarter) ||
        cleanPlacePart(a?.suburb) ||
        cleanPlacePart(a?.village) ||
        cleanPlacePart(a?.city_district),
      cleanPlacePart(a?.city) || cleanPlacePart(a?.town) || cleanPlacePart(a?.county),
    ].filter((part): part is string => Boolean(part));

    const uniqueParts = rawParts.filter(
      (part, idx) => rawParts.findIndex((p) => p.toLowerCase() === part.toLowerCase()) === idx,
    );

    if (uniqueParts.length > 0) return uniqueParts.join(', ');
    if (data.display_name) {
      return data.display_name.split(',').slice(0, 3).map((s) => s.trim()).join(', ');
    }
    return null;
  } catch {
    return null;
  }
}

async function reverseGeocodePhoton(lat: number, lon: number): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    const res = await fetch(
      `https://photon.komoot.io/reverse?lat=${lat}&lon=${lon}&lang=en`,
      { signal: controller.signal },
    );
    window.clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      features?: Array<{
        properties?: {
          name?: string;
          street?: string;
          district?: string;
          locality?: string;
          city?: string;
          county?: string;
        };
      }>;
    };
    const props = data.features?.[0]?.properties;
    if (!props) return null;
    const rawParts = [
      cleanPlacePart(props.name) || cleanPlacePart(props.street),
      cleanPlacePart(props.locality) || cleanPlacePart(props.district),
      cleanPlacePart(props.city) || cleanPlacePart(props.county),
    ].filter((part): part is string => Boolean(part));

    const uniqueParts = rawParts.filter(
      (part, idx) => rawParts.findIndex((p) => p.toLowerCase() === part.toLowerCase()) === idx,
    );
    return uniqueParts.length > 0 ? uniqueParts.join(', ') : null;
  } catch {
    return null;
  }
}

async function reverseGeocodeBigDataCloud(lat: number, lon: number): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    const res = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`,
      { signal: controller.signal },
    );
    window.clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      locality?: string;
      city?: string;
      principalSubdivision?: string;
    };
    const raw = [
      cleanPlacePart(data.locality),
      cleanPlacePart(data.city) || cleanPlacePart(data.principalSubdivision),
    ].filter((p): p is string => Boolean(p));
    const unique = raw.filter(
      (part, idx) => raw.findIndex((p) => p.toLowerCase() === part.toLowerCase()) === idx,
    );
    return unique.length > 0 ? unique.join(', ') : null;
  } catch {
    return null;
  }
}

export async function reverseGeocodeLabel(lat: number, lon: number): Promise<string> {
  const fallback = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;

  // 1. Optional Google Maps Geocoding if key is ever provided
  const googleLabel = await reverseGeocodeGoogle(lat, lon);
  if (googleLabel) return googleLabel;

  // 2. 100% Free stack: Nominatim (zoom 18) -> Photon -> BigDataCloud
  const osmLabel = await reverseGeocodeNominatim(lat, lon);
  if (osmLabel) return osmLabel;

  const photonLabel = await reverseGeocodePhoton(lat, lon);
  if (photonLabel) return photonLabel;

  const bdcLabel = await reverseGeocodeBigDataCloud(lat, lon);
  if (bdcLabel) return bdcLabel;

  return fallback;
}

let lastKnownFix: LivePositionFix | null = null;

/**
 * Streams live high-accuracy GPS fixes continuously (like Google Maps blue dot).
 * Returns a cleanup function that stops watching.
 */
export function watchLiveLocation(
  onFix: (fix: LivePositionFix) => void,
  onError?: (message: string) => void,
): () => void {
  if (!('geolocation' in navigator)) {
    onError?.('Location services are not supported by this browser.');
    return () => undefined;
  }

  let fallbackTried = false;
  const watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const fix: LivePositionFix = {
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        speed: pos.coords.speed,
        heading: pos.coords.heading,
        timestamp: pos.timestamp || Date.now(),
      };
      lastKnownFix = fix;
      onFix(fix);
    },
    (err) => {
      if (err.code !== 1 && !fallbackTried) {
        fallbackTried = true;
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const fix: LivePositionFix = {
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy,
              speed: pos.coords.speed,
              heading: pos.coords.heading,
              timestamp: pos.timestamp || Date.now(),
            };
            lastKnownFix = fix;
            onFix(fix);
          },
          () => {
            onError?.(err.message || 'Waiting for GPS signal...');
          },
          { enableHighAccuracy: false, maximumAge: 60000, timeout: 8000 },
        );
        return;
      }
      onError?.(
        err.code === 1
          ? 'Location permission denied. Enable Precise Location in browser settings.'
          : err.message || 'Waiting for GPS signal...',
      );
    },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 },
  );

  return () => {
    navigator.geolocation.clearWatch(watchId);
  };
}

/**
 * Acquires the highest-accuracy GPS coordinate available within a sampling window.
 * Automatically falls back to standard network/Wi-Fi location (and recent cached fix)
 * if high-accuracy satellite GPS times out (e.g. indoors or on desktop/laptop).
 */
export function detectCurrentPosition(options?: {
  desiredAccuracyMeters?: number;
  maxWaitMs?: number;
}): Promise<DetectedCoordinate> {
  const desiredAccuracy = options?.desiredAccuracyMeters ?? 25;
  const maxWaitMs = options?.maxWaitMs ?? 7000;

  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new Error('Location services are not supported by this browser.'));
      return;
    }

    let settled = false;
    let watchId: number | null = null;
    let bestPosition: GeolocationPosition | null = null;
    let refineTimer: number | null = null;
    let hardTimeout: number | null = null;

    const cleanup = () => {
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
      if (refineTimer !== null) {
        window.clearTimeout(refineTimer);
        refineTimer = null;
      }
      if (hardTimeout !== null) {
        window.clearTimeout(hardTimeout);
        hardTimeout = null;
      }
    };

    const finalizeCoords = async (coords: {
      latitude: number;
      longitude: number;
      accuracy: number;
      speed: number | null;
      heading: number | null;
      timestamp: number;
    }) => {
      if (settled) return;
      settled = true;
      cleanup();
      lastKnownFix = coords;
      const label = await reverseGeocodeLabel(coords.latitude, coords.longitude);
      resolve({ ...coords, label });
    };

    const finalize = (pos: GeolocationPosition) =>
      finalizeCoords({
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        speed: pos.coords.speed,
        heading: pos.coords.heading,
        timestamp: pos.timestamp || Date.now(),
      });

    const tryNetworkFallback = (originalError?: GeolocationPositionError) => {
      if (settled) return;
      cleanup();

      // Permission denied cannot be bypassed by network fallback
      if (originalError?.code === 1) {
        settled = true;
        reject(
          new Error(
            'Location permission denied. Allow Precise Location access in browser settings.',
          ),
        );
        return;
      }

      navigator.geolocation.getCurrentPosition(
        (pos) => {
          void finalize(pos);
        },
        () => {
          // If we recently had a live fix (< 5 min old), reuse it instead of failing
          if (lastKnownFix && Date.now() - lastKnownFix.timestamp < 5 * 60 * 1000) {
            void finalizeCoords(lastKnownFix);
            return;
          }
          if (!settled) {
            settled = true;
            reject(
              new Error(
                'GPS signal timed out. Turn on device Location / Precise GPS mode, or type your place name.',
              ),
            );
          }
        },
        { enableHighAccuracy: false, maximumAge: 60000, timeout: 7000 },
      );
    };

    hardTimeout = window.setTimeout(() => {
      if (bestPosition) {
        void finalize(bestPosition);
      } else {
        tryNetworkFallback();
      }
    }, 9000);

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (settled) return;

        if (!bestPosition || pos.coords.accuracy <= bestPosition.coords.accuracy) {
          bestPosition = pos;
        }

        // Sharp satellite GPS lock achieved — return immediately
        if (pos.coords.accuracy <= desiredAccuracy) {
          void finalize(pos);
          return;
        }

        // Start refinement window so coarse cell fixes (>100m) can sharpen into hardware GPS
        if (refineTimer === null) {
          const waitDuration = pos.coords.accuracy > 100 ? maxWaitMs : Math.min(3500, maxWaitMs);
          refineTimer = window.setTimeout(() => {
            if (bestPosition) {
              void finalize(bestPosition);
            }
          }, waitDuration);
        }
      },
      (err) => {
        if (settled) return;
        if (bestPosition) {
          void finalize(bestPosition);
          return;
        }
        tryNetworkFallback(err);
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 9000 },
    );
  });
}

// Cache road-snapped segments between coordinate pairs so repeated renders stay instant
const osrmSegmentCache = new Map<string, Array<{ latitude: number; longitude: number }>>();
const GAP_SNAP_THRESHOLD_KM = 0.35; // 350m+ gap (e.g. screen sleep or sparse fix) snaps along roads

async function fetchOsrmRoadChain(
  waypoints: Array<{ latitude: number; longitude: number }>,
): Promise<Array<{ latitude: number; longitude: number }> | null> {
  if (waypoints.length < 2) return null;
  const key = waypoints
    .map((p) => `${p.latitude.toFixed(4)},${p.longitude.toFixed(4)}`)
    .join('->');
  const cached = osrmSegmentCache.get(key);
  if (cached) return cached;

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);
    const coordStr = waypoints.map((p) => `${p.longitude},${p.latitude}`).join(';');
    const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal: controller.signal });
    window.clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      code?: string;
      routes?: Array<{ geometry?: { coordinates?: Array<[number, number]> } }>;
    };
    const coords = data.routes?.[0]?.geometry?.coordinates;
    if (!coords || coords.length < 2) return null;
    const mapped = coords.map(([lon, lat]) => ({ latitude: lat, longitude: lon }));
    osrmSegmentCache.set(key, mapped);
    return mapped;
  } catch {
    return null;
  }
}

/**
 * Preserves dense live GPS breadcrumbs and snaps large gaps (>350m, e.g. from phone screen lock)
 * along actual drivable roads via OSRM so both map polyline and KMs reflect real road travel.
 */
export async function buildRoadAwarePath(
  points: TripLocationPoint[],
): Promise<{ pathPoints: TripLocationPoint[]; distanceKm: number; snappedGaps: number }> {
  if (points.length === 0) {
    return { pathPoints: [], distanceKm: 0, snappedGaps: 0 };
  }
  if (points.length === 1) {
    return { pathPoints: points, distanceKm: 0, snappedGaps: 0 };
  }

  const result: TripLocationPoint[] = [points[0]];
  let snappedGaps = 0;
  let i = 1;

  while (i < points.length) {
    const prev = points[i - 1];
    const curr = points[i];
    const segKm = haversineDistanceKm(prev.latitude, prev.longitude, curr.latitude, curr.longitude);

    if (segKm > GAP_SNAP_THRESHOLD_KM) {
      const chain: TripLocationPoint[] = [prev, curr];
      let j = i + 1;
      while (j < points.length && chain.length < 20) {
        const nextSegKm = haversineDistanceKm(
          points[j - 1].latitude,
          points[j - 1].longitude,
          points[j].latitude,
          points[j].longitude,
        );
        if (nextSegKm <= GAP_SNAP_THRESHOLD_KM) break;
        chain.push(points[j]);
        j += 1;
      }

      const roadSeg = await fetchOsrmRoadChain(chain);
      if (roadSeg && roadSeg.length > 2) {
        snappedGaps += chain.length - 1;
        for (let k = 1; k < roadSeg.length - 1; k += 1) {
          result.push({
            latitude: roadSeg[k].latitude,
            longitude: roadSeg[k].longitude,
            recordedAt: prev.recordedAt,
          });
        }
        result.push(chain[chain.length - 1]);
      } else {
        for (let k = 1; k < chain.length; k += 1) {
          result.push(chain[k]);
        }
      }
      i = j;
    } else {
      result.push(curr);
      i += 1;
    }
  }

  return {
    pathPoints: result,
    distanceKm: calculatePolylineDistanceKm(result),
    snappedGaps,
  };
}

function parseCoordinateOrMapUrl(
  query: string,
): { latitude: number; longitude: number } | null {
  // Match Google Maps URLs like .../@11.0168,76.9558,17z or ?q=11.0168,76.9558
  const urlMatch = query.match(/(?:@|[?&](?:q|ll)=)(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/);
  if (urlMatch) {
    const lat = Number(urlMatch[1]);
    const lon = Number(urlMatch[2]);
    if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return { latitude: lat, longitude: lon };
    }
  }
  // Match raw "lat, lon" input
  const rawMatch = query.trim().match(/^(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)$/);
  if (rawMatch) {
    const lat = Number(rawMatch[1]);
    const lon = Number(rawMatch[2]);
    if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return { latitude: lat, longitude: lon };
    }
  }
  return null;
}

/**
 * Free Esri ArcGIS World Geocoder — excels at Indian streets, door numbers, colonies,
 * buildings & pincodes (no API key required for interactive search).
 */
async function searchArcGisPlaces(
  query: string,
  bias?: { latitude: number; longitude: number } | null,
): Promise<PlaceSuggestion[]> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4500);
    const locParam = bias ? `&location=${bias.longitude},${bias.latitude}` : '';
    const url = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?SingleLine=${encodeURIComponent(query)}&maxLocations=5&outFields=Match_addr,PlaceName,Place_addr,Addr_type&f=pjson${locParam}`;
    const res = await fetch(url, { signal: controller.signal });
    window.clearTimeout(timer);
    if (!res.ok) return [];

    const data = (await res.json()) as {
      candidates?: Array<{
        address?: string;
        score?: number;
        location?: { x?: number; y?: number };
        attributes?: {
          PlaceName?: string;
          Place_addr?: string;
          Match_addr?: string;
        };
      }>;
    };

    const results: PlaceSuggestion[] = [];
    const seen = new Set<string>();
    for (const c of data.candidates ?? []) {
      if (!c.location?.x || !c.location?.y) continue;
      if (typeof c.score === 'number' && c.score < 68) continue;
      const full = (c.attributes?.Match_addr || c.address || '').trim();
      if (!full) continue;
      const key = `${c.location.y.toFixed(4)},${c.location.x.toFixed(4)}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const placeName = c.attributes?.PlaceName?.trim();
      const parts = full.split(',').map((s) => s.trim()).filter(Boolean);
      const label = placeName || parts[0] || full;
      const secondary = placeName
        ? (c.attributes?.Place_addr || parts.slice(1, 4).join(', ')).trim()
        : parts.slice(1, 4).join(', ');

      results.push({
        label,
        secondary: secondary || undefined,
        latitude: c.location.y,
        longitude: c.location.x,
      });
    }
    return results;
  } catch {
    return [];
  }
}

async function searchPhotonPlaces(
  query: string,
  bias?: { latitude: number; longitude: number } | null,
): Promise<PlaceSuggestion[]> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    const biasParams = bias ? `&lat=${bias.latitude}&lon=${bias.longitude}` : '';
    const res = await fetch(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=5&lang=en${biasParams}`,
      { signal: controller.signal },
    );
    window.clearTimeout(timer);
    if (!res.ok) return [];

    const data = (await res.json()) as {
      features?: Array<{
        geometry?: { coordinates?: [number, number] };
        properties?: {
          name?: string;
          street?: string;
          housenumber?: string;
          locality?: string;
          district?: string;
          city?: string;
          state?: string;
        };
      }>;
    };

    const results: PlaceSuggestion[] = [];
    for (const f of data.features ?? []) {
      const coords = f.geometry?.coordinates;
      const p = f.properties;
      if (!coords || !p) continue;
      const streetWithNum =
        p.housenumber && p.street ? `${p.housenumber} ${p.street}` : p.street;
      const main = p.name || streetWithNum || p.locality || p.city;
      if (!main) continue;
      const secParts = [p.street !== main ? p.street : undefined, p.locality, p.district, p.city, p.state]
        .filter((s): s is string => Boolean(s && s.trim() && s.toLowerCase() !== main.toLowerCase()));
      const uniqueSec = secParts.filter(
        (s, idx) => secParts.findIndex((x) => x.toLowerCase() === s.toLowerCase()) === idx,
      );
      results.push({
        label: main,
        secondary: uniqueSec.slice(0, 3).join(', '),
        latitude: coords[1],
        longitude: coords[0],
      });
    }
    return results;
  } catch {
    return [];
  }
}

async function searchNominatimPlaces(query: string): Promise<PlaceSuggestion[]> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4500);
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(query)}&limit=5&addressdetails=1&accept-language=en`,
      { signal: controller.signal, headers: { Accept: 'application/json' } },
    );
    window.clearTimeout(timer);
    if (!res.ok) return [];
    const items = (await res.json()) as Array<{
      display_name: string;
      lat: string;
      lon: string;
    }>;
    return items.map((item) => {
      const parts = item.display_name.split(',').map((s) => s.trim());
      return {
        label: parts[0] || item.display_name,
        secondary: parts.slice(1, 4).join(', '),
        latitude: Number(item.lat),
        longitude: Number(item.lon),
      };
    });
  } catch {
    return [];
  }
}

/**
 * Generates progressively simplified street/colony/area candidates from a long full address
 * (e.g. "Textro Electronics, No. 20, Mahalakshmi Temple Street, SIHS Colony, Neelikonampalayam, Tamil Nadu 641014")
 * so even unlisted shop names or door numbers still resolve to the exact street or colony.
 */
function buildProgressiveAddressQueries(raw: string): string[] {
  const parts = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) return [];

  const isDoorOrUnit = (segment: string) =>
    /^(?:door\s*)?(?:no\.?|#|flat|plot|shop|floor|block|door|d\.?\s*no\.?|old\s*no\.?|new\s*no\.?)\s*[\w/-]+$/i.test(
      segment,
    ) || /^\d+[a-z]?$/i.test(segment);

  const candidates: string[] = [];
  const pushUnique = (q: string) => {
    const cleaned = q.trim();
    if (cleaned.length >= 4 && cleaned !== raw.trim() && !candidates.includes(cleaned)) {
      candidates.push(cleaned);
    }
  };

  // 1. Remove door/plot numbers while keeping building + street + locality
  const withoutDoors = parts.filter((p) => !isDoorOrUnit(p));
  if (withoutDoors.length >= 2 && withoutDoors.length < parts.length) {
    pushUnique(withoutDoors.join(', '));
  }

  // 2. Progressively drop leading shop/building/door segments (street -> colony -> locality)
  for (let start = 1; start < withoutDoors.length; start += 1) {
    const slice = withoutDoors.slice(start);
    if (slice.length >= 2) {
      pushUnique(slice.join(', '));
    } else if (slice.length === 1 && slice[0].length >= 4) {
      pushUnique(slice[0]);
    }
  }

  return candidates.slice(0, 4);
}

async function queryFreeGeocoders(
  query: string,
  bias?: { latitude: number; longitude: number } | null,
): Promise<PlaceSuggestion[]> {
  // Run ArcGIS (strong on Indian streets/buildings/pincodes) + Photon (OSM) in parallel
  const [arcgis, photon] = await Promise.all([
    searchArcGisPlaces(query, bias),
    searchPhotonPlaces(query, bias),
  ]);

  const combined: PlaceSuggestion[] = [];
  const seen = new Set<string>();
  for (const item of [...arcgis, ...photon]) {
    const key = `${item.latitude.toFixed(4)},${item.longitude.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(item);
    if (combined.length >= 6) break;
  }

  if (combined.length > 0) return combined;
  return searchNominatimPlaces(query);
}

/**
 * 100% Free building, street & place search (ArcGIS World Geocoder + Photon + Nominatim)
 * with direct lat/lon + Google Maps URL parsing and smart progressive street fallback.
 */
export async function searchPlaces(
  query: string,
  bias?: { latitude: number; longitude: number } | null,
): Promise<PlaceSuggestion[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  // 0. Direct coordinate or Google Maps URL support
  const parsedCoord = parseCoordinateOrMapUrl(trimmed);
  if (parsedCoord) {
    const label = await reverseGeocodeLabel(parsedCoord.latitude, parsedCoord.longitude);
    return [
      {
        label,
        secondary: `${parsedCoord.latitude.toFixed(5)}, ${parsedCoord.longitude.toFixed(5)}`,
        latitude: parsedCoord.latitude,
        longitude: parsedCoord.longitude,
      },
    ];
  }

  // 1. Direct query across free geocoders
  const direct = await queryFreeGeocoders(trimmed, bias);
  if (direct.length > 0) return direct;

  // 2. Smart progressive fallback for full multi-part building/door/street addresses
  const fallbacks = buildProgressiveAddressQueries(trimmed);
  for (const candidate of fallbacks) {
    const matches = await queryFreeGeocoders(candidate, bias);
    if (matches.length > 0) return matches;
  }

  return [];
}

function formatManeuverInstruction(
  type?: string,
  modifier?: string,
  roadName?: string,
): string {
  const road = roadName?.trim();
  const mod = modifier ? modifier.replace(/_/g, ' ') : '';

  if (type === 'depart') return road ? `Head ${mod || 'out'} on ${road}` : `Depart ${mod || ''}`.trim();
  if (type === 'arrive') return road ? `Arrive at ${road}` : 'Arrive at destination';
  if (type === 'roundabout' || type === 'rotary') {
    return road ? `Take roundabout onto ${road}` : 'Take the roundabout';
  }
  if (type === 'merge') return road ? `Merge onto ${road}` : 'Merge';
  if (type === 'fork') return road ? `Keep ${mod || 'right'} onto ${road}` : `Keep ${mod || 'right'}`;
  if (type === 'turn' || type === 'end of road' || type === 'new name') {
    const action = mod ? `Turn ${mod}` : 'Continue';
    return road ? `${action} onto ${road}` : action;
  }
  return road ? `Continue on ${road}` : 'Continue straight';
}

function deriveRouteSummary(
  legSummary: string | undefined,
  steps: Array<{ name?: string; distance: number }>,
  index: number,
): string {
  const cleaned = legSummary?.trim();
  if (cleaned) {
    return cleaned.toLowerCase().startsWith('via ') ? cleaned : `via ${cleaned}`;
  }
  const roadDistances = new Map<string, number>();
  for (const s of steps) {
    const name = s.name?.trim();
    if (!name) continue;
    roadDistances.set(name, (roadDistances.get(name) ?? 0) + (s.distance || 0));
  }
  const topRoads = Array.from(roadDistances.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([name]) => name);
  if (topRoads.length > 0) {
    return `via ${topRoads.join(' & ')}`;
  }
  return index === 0 ? 'Fastest route' : `Alternative route ${index + 1}`;
}

/**
 * 100% Free OSRM Source -> Destination directions returning up to 3 alternative routes
 * (like Google Maps) with road polylines, via-road summary, distance, ETA & turn-by-turn steps.
 */
export async function fetchJourneyDirections(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
): Promise<JourneyRouteResult[]> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 9000);
  const url = `https://router.project-osrm.org/route/v1/driving/${from.longitude},${from.latitude};${to.longitude},${to.latitude}?overview=full&geometries=geojson&steps=true&alternatives=3`;
  const res = await fetch(url, { signal: controller.signal });
  window.clearTimeout(timer);

  if (!res.ok) {
    throw new Error('Unable to fetch directions right now. Check your internet connection.');
  }

  const data = (await res.json()) as {
    code?: string;
    routes?: Array<{
      distance: number;
      duration: number;
      geometry?: { coordinates?: Array<[number, number]> };
      legs?: Array<{
        summary?: string;
        steps?: Array<{
          name?: string;
          distance: number;
          duration: number;
          maneuver?: { type?: string; modifier?: string };
        }>;
      }>;
    }>;
  };

  const rawRoutes = (data.routes ?? []).filter(
    (r) => r.geometry?.coordinates && r.geometry.coordinates.length >= 2,
  );
  if (rawRoutes.length === 0) {
    throw new Error('No drivable road route found between these two places.');
  }

  const nowIso = new Date().toISOString();
  const parsed: JourneyRouteResult[] = rawRoutes.slice(0, 3).map((route, idx) => {
    const coords = route.geometry?.coordinates ?? [];
    const pathPoints: TripLocationPoint[] = coords.map(([lon, lat]) => ({
      latitude: lat,
      longitude: lon,
      recordedAt: nowIso,
    }));

    const rawSteps = route.legs?.[0]?.steps ?? [];
    const steps: DirectionStep[] = rawSteps
      .filter(
        (s) =>
          s.distance > 15 ||
          s.maneuver?.type === 'arrive' ||
          s.maneuver?.type === 'depart',
      )
      .map((s) => ({
        instruction: formatManeuverInstruction(s.maneuver?.type, s.maneuver?.modifier, s.name),
        roadName: s.name || '',
        distanceKm: Number((s.distance / 1000).toFixed(2)),
        durationMin: Math.max(1, Math.round(s.duration / 60)),
      }));

    return {
      id: `route-${idx}-${Math.round(route.distance)}`,
      summary: deriveRouteSummary(route.legs?.[0]?.summary, rawSteps, idx),
      distanceKm: Number((route.distance / 1000).toFixed(2)),
      durationMin: Math.max(1, Math.round(route.duration / 60)),
      pathPoints,
      steps,
    };
  });

  // Sort fastest first, just like Google Maps
  parsed.sort((a, b) => a.durationMin - b.durationMin || a.distanceKm - b.distanceKm);
  return parsed;
}

// In-memory cache for free Overpass building & POI detection so panning stays fast
const buildingPoiCache = new Map<string, MapBuildingPoi[]>();

function classifyPoiCategory(tags: Record<string, string>): MapPoiCategory {
  const amenity = (tags.amenity || '').toLowerCase();
  const shop = (tags.shop || '').toLowerCase();
  if (amenity === 'fuel' || amenity === 'charging_station') return 'fuel';
  if (amenity === 'hospital' || amenity === 'clinic' || amenity === 'pharmacy') return 'hospital';
  if (amenity === 'college' || amenity === 'university' || amenity === 'school') return 'college';
  if (amenity === 'restaurant' || amenity === 'cafe' || amenity === 'fast_food') return 'food';
  if (shop === 'mall' || shop === 'supermarket' || shop === 'department_store') return 'mall';
  if (tags.building) return 'building';
  return 'landmark';
}

/**
 * 100% Free Overpass API query to detect named buildings, footprints & landmarks
 * (malls, petrol bunks, hospitals, colleges, named buildings) within the visible map bounds.
 */
export async function fetchNearbyBuildingsAndPois(bounds: {
  south: number;
  west: number;
  north: number;
  east: number;
}): Promise<MapBuildingPoi[]> {
  // Clamp overly large viewports so Overpass stays fast and never times out
  const latSpan = Math.abs(bounds.north - bounds.south);
  const lonSpan = Math.abs(bounds.east - bounds.west);
  if (latSpan > 0.055 || lonSpan > 0.055) {
    return [];
  }

  const key = `${bounds.south.toFixed(3)},${bounds.west.toFixed(3)},${bounds.north.toFixed(3)},${bounds.east.toFixed(3)}`;
  const cached = buildingPoiCache.get(key);
  if (cached) return cached;

  const bbox = `${bounds.south.toFixed(5)},${bounds.west.toFixed(5)},${bounds.north.toFixed(5)},${bounds.east.toFixed(5)}`;
  const query = `[out:json][timeout:6];(node["amenity"~"^(fuel|hospital|clinic|college|university|restaurant|cafe|bank|pharmacy)$"]["name"](${bbox});node["shop"~"^(mall|supermarket|department_store)$"]["name"](${bbox});way["building"]["name"](${bbox});way["amenity"~"^(fuel|hospital|college|university)$"]["name"](${bbox}););out geom 55;`;

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 6500);
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    });
    window.clearTimeout(timer);
    if (!res.ok) return [];

    const data = (await res.json()) as {
      elements?: Array<{
        type: 'node' | 'way' | 'relation';
        id: number;
        lat?: number;
        lon?: number;
        tags?: Record<string, string>;
        geometry?: Array<{ lat: number; lon: number }>;
      }>;
    };

    const items: MapBuildingPoi[] = [];
    const seenNames = new Set<string>();

    for (const el of data.elements ?? []) {
      const tags = el.tags ?? {};
      const name = tags.name?.trim();
      if (!name) continue;
      const dedupeKey = name.toLowerCase();
      if (seenNames.has(dedupeKey)) continue;

      let latitude: number | null = null;
      let longitude: number | null = null;
      let footprint: Array<[number, number]> | undefined;

      if (el.type === 'node' && el.lat !== undefined && el.lon !== undefined) {
        latitude = el.lat;
        longitude = el.lon;
      } else if (el.type === 'way' && el.geometry && el.geometry.length >= 3) {
        let latSum = 0;
        let lonSum = 0;
        footprint = el.geometry.map((g) => {
          latSum += g.lat;
          lonSum += g.lon;
          return [g.lat, g.lon] as [number, number];
        });
        latitude = latSum / el.geometry.length;
        longitude = lonSum / el.geometry.length;
      }

      if (latitude === null || longitude === null) continue;
      seenNames.add(dedupeKey);

      items.push({
        id: `${el.type}-${el.id}`,
        name,
        category: classifyPoiCategory(tags),
        latitude,
        longitude,
        footprint,
      });
    }

    if (buildingPoiCache.size >= 40) {
      const oldestKey = buildingPoiCache.keys().next().value;
      if (oldestKey) buildingPoiCache.delete(oldestKey);
    }
    buildingPoiCache.set(key, items);
    return items;
  } catch {
    return [];
  }
}
