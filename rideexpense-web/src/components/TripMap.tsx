import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { Building2, Layers, LocateFixed } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { TripLocationPoint } from '../types';
import { formatNumber } from '../utils/formatters';
import {
  GOOGLE_MAPS_API_KEY,
  GoogleMapsNamespace,
  loadGoogleMaps,
} from '../utils/googleMapsLoader';
import {
  buildRoadAwarePath,
  fetchNearbyBuildingsAndPois,
  JourneyRouteResult,
  MapPoiCategory,
  reverseGeocodeLabel,
} from '../utils/location';

type MapLayerMode = 'street' | 'satellite';

export interface LiveMapPosition {
  latitude: number;
  longitude: number;
  accuracy?: number;
  heading?: number | null;
}

const GMAP_DARK_STYLES = [
  { elementType: 'geometry', stylers: [{ color: '#171A18' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#171A18' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#A6AAA3' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#2B302C' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#39413B' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#0E100F' }] },
  { featureType: 'poi', elementType: 'labels.text.fill', stylers: [{ color: '#7D827A' }] },
];

const POI_CATEGORY_META: Record<MapPoiCategory, { color: string; label: string }> = {
  fuel: { color: '#C5F467', label: 'Fuel / Petrol Bunk' },
  hospital: { color: '#EF4444', label: 'Hospital / Clinic' },
  mall: { color: '#0EA5E9', label: 'Mall / Shopping' },
  college: { color: '#8B5CF6', label: 'College / School' },
  food: { color: '#F97316', label: 'Food / Cafe' },
  building: { color: '#3B82F6', label: 'Building' },
  landmark: { color: '#10B981', label: 'Landmark' },
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Picks a well-separated coordinate along `route` (between 25% and 75% of its length)
 * that stays farthest from `otherRoutes`, so floating duration/distance pills never stack.
 */
function pickRoutePillPoint(
  route: TripLocationPoint[],
  otherRoutes: TripLocationPoint[][],
): [number, number] {
  if (route.length === 0) return [11.0168, 76.9558];
  const startIdx = Math.floor(route.length * 0.25);
  const endIdx = Math.max(startIdx + 1, Math.floor(route.length * 0.75));
  const midIdx = Math.floor(route.length / 2);

  if (otherRoutes.length === 0) {
    return [route[midIdx].latitude, route[midIdx].longitude];
  }

  // Sample up to 12 candidate points along the middle section of this route
  const step = Math.max(1, Math.floor((endIdx - startIdx) / 12));
  let bestPoint = route[midIdx];
  let bestMinDistSq = -1;

  for (let i = startIdx; i <= endIdx; i += step) {
    const candidate = route[i];
    let minDistSq = Infinity;
    for (const other of otherRoutes) {
      const otherStep = Math.max(1, Math.floor(other.length / 24));
      for (let j = 0; j < other.length; j += otherStep) {
        const dLat = candidate.latitude - other[j].latitude;
        const dLon = candidate.longitude - other[j].longitude;
        const distSq = dLat * dLat + dLon * dLon;
        if (distSq < minDistSq) minDistSq = distSq;
      }
    }
    if (minDistSq > bestMinDistSq) {
      bestMinDistSq = minDistSq;
      bestPoint = candidate;
    }
  }

  return [bestPoint.latitude, bestPoint.longitude];
}

export function TripMap({
  points,
  routePoints,
  plannedRoutePoints,
  plannedRoutes,
  selectedRouteIndex = 0,
  onSelectRoute,
  currentPosition = null,
  isLive = false,
  liveDistanceKm = 0,
  accuracyMeters = null,
  distanceUnit = 'km',
  interactivePin = false,
  onPinMove,
  onPickMapPlace,
  className = 'h-80 w-full',
}: {
  points: TripLocationPoint[];
  routePoints?: TripLocationPoint[];
  plannedRoutePoints?: TripLocationPoint[];
  plannedRoutes?: JourneyRouteResult[];
  selectedRouteIndex?: number;
  onSelectRoute?: (index: number) => void;
  currentPosition?: LiveMapPosition | null;
  isLive?: boolean;
  liveDistanceKm?: number;
  accuracyMeters?: number | null;
  distanceUnit?: string;
  interactivePin?: boolean;
  onPinMove?: (lat: number, lon: number) => void;
  onPickMapPlace?: (
    role: 'source' | 'dest',
    place: { label: string; latitude: number; longitude: number },
  ) => void;
  className?: string;
}) {
  const { isDark } = useTheme();
  const containerRef = useRef<HTMLDivElement>(null);

  // Leaflet refs (fallback when Google Maps key is not configured)
  const leafletMapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const roadsLayerRef = useRef<L.TileLayer | null>(null);
  const labelsLayerRef = useRef<L.TileLayer | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const poiLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const lastFittedJourneyKeyRef = useRef<string | null>(null);

  // Google Maps refs (active when VITE_GOOGLE_MAPS_API_KEY is set)
  const gmapsNsRef = useRef<GoogleMapsNamespace | null>(null);
  const gmapRef = useRef<InstanceType<GoogleMapsNamespace['Map']> | null>(null);
  const gmapOverlaysRef = useRef<Array<{ setMap: (m: unknown) => void }>>([]);

  const onPinMoveRef = useRef(onPinMove);
  onPinMoveRef.current = onPinMove;
  const onSelectRouteRef = useRef(onSelectRoute);
  onSelectRouteRef.current = onSelectRoute;
  const onPickMapPlaceRef = useRef(onPickMapPlace);
  onPickMapPlaceRef.current = onPickMapPlace;

  const [engine, setEngine] = useState<'google' | 'leaflet'>(
    GOOGLE_MAPS_API_KEY ? 'google' : 'leaflet',
  );
  const [gmapReady, setGmapReady] = useState(false);
  const [mode, setMode] = useState<MapLayerMode>('street');
  const [showBuildings, setShowBuildings] = useState(!interactivePin);
  const [currentZoom, setCurrentZoom] = useState(14);
  const [buildingCount, setBuildingCount] = useState(0);
  const [followLive, setFollowLive] = useState(true);
  const [resolvedPath, setResolvedPath] = useState<TripLocationPoint[]>(points);

  // Normalize single plannedRoutePoints into plannedRoutes array if provided
  const normalizedPlannedRoutes = useMemo<JourneyRouteResult[]>(
    () =>
      plannedRoutes && plannedRoutes.length > 0
        ? plannedRoutes
        : plannedRoutePoints && plannedRoutePoints.length >= 2
          ? [
              {
                id: 'legacy-planned',
                summary: 'Planned route',
                distanceKm: 0,
                durationMin: 0,
                pathPoints: plannedRoutePoints,
                steps: [],
              },
            ]
          : [],
    [plannedRoutes, plannedRoutePoints],
  );

  // Initialize Google Maps when API key is configured; fall back to Leaflet on failure
  useEffect(() => {
    if (engine !== 'google' || !containerRef.current || gmapRef.current) return;
    let cancelled = false;

    void loadGoogleMaps()
      .then((gmaps) => {
        if (cancelled || !containerRef.current) return;
        gmapsNsRef.current = gmaps;
        const map = new gmaps.Map(containerRef.current, {
          center: { lat: 11.0168, lng: 76.9558 },
          zoom: 14,
          mapTypeId: 'roadmap',
          disableDefaultUI: true,
          zoomControl: true,
          gestureHandling: 'greedy',
        });

        map.addListener('dragstart', () => setFollowLive(false));
        if (interactivePin) {
          map.addListener('click', (e) => {
            if (e?.latLng) {
              onPinMoveRef.current?.(e.latLng.lat(), e.latLng.lng());
            }
          });
        }

        gmapRef.current = map;
        setGmapReady(true);
      })
      .catch(() => {
        if (!cancelled) setEngine('leaflet');
      });

    return () => {
      cancelled = true;
    };
  }, [engine, interactivePin]);

  // Initialize Leaflet fallback when engine === 'leaflet'
  useEffect(() => {
    if (engine !== 'leaflet' || !containerRef.current || leafletMapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [11.0168, 76.9558],
      zoom: 14,
      zoomControl: true,
    });

    const streetLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const poiGroup = L.layerGroup().addTo(map);
    const group = L.layerGroup().addTo(map);
    leafletMapRef.current = map;
    tileLayerRef.current = streetLayer;
    poiLayerGroupRef.current = poiGroup;
    layerGroupRef.current = group;

    const onDrag = () => setFollowLive(false);
    const onZoomEnd = () => setCurrentZoom(map.getZoom());
    const onClick = (e: L.LeafletMouseEvent) => {
      if (interactivePin) {
        onPinMoveRef.current?.(e.latlng.lat, e.latlng.lng);
        return;
      }

      // Tap-to-Identify any building / street / landmark on the map (like Google Maps)
      const { lat, lng } = e.latlng;
      const popup = L.popup({ closeButton: true, maxWidth: 240 })
        .setLatLng(e.latlng)
        .setContent(
          '<div style="font-size:12px;font-weight:600;color:#171A18;">Detecting place / building...</div>',
        )
        .openOn(map);

      void reverseGeocodeLabel(lat, lng).then((label) => {
        if (!leafletMapRef.current) return;
        const wrapper = document.createElement('div');
        wrapper.style.fontFamily = 'Manrope,Inter,sans-serif';
        wrapper.style.lineHeight = '1.35';
        wrapper.innerHTML = `<div style="font-size:12px;font-weight:800;color:#171A18;">${escapeHtml(label)}</div>
          <div style="margin-top:3px;font-size:10.5px;color:#5C615A;font-variant-numeric:tabular-nums;">${lat.toFixed(5)}, ${lng.toFixed(5)}</div>`;

        if (onPickMapPlaceRef.current) {
          const actions = document.createElement('div');
          actions.style.display = 'flex';
          actions.style.gap = '6px';
          actions.style.marginTop = '8px';

          const btnA = document.createElement('button');
          btnA.type = 'button';
          btnA.textContent = 'Set Source (A)';
          btnA.style.cssText =
            'padding:4px 8px;border-radius:6px;border:1px solid #171A18;background:#171A18;color:#C5F467;font-size:10.5px;font-weight:700;cursor:pointer;';
          btnA.onclick = () => {
            onPickMapPlaceRef.current?.('source', { label, latitude: lat, longitude: lng });
            map.closePopup();
          };

          const btnB = document.createElement('button');
          btnB.type = 'button';
          btnB.textContent = 'Set Dest (B)';
          btnB.style.cssText =
            'padding:4px 8px;border-radius:6px;border:1px solid #171A18;background:#C5F467;color:#171A18;font-size:10.5px;font-weight:700;cursor:pointer;';
          btnB.onclick = () => {
            onPickMapPlaceRef.current?.('dest', { label, latitude: lat, longitude: lng });
            map.closePopup();
          };

          actions.appendChild(btnA);
          actions.appendChild(btnB);
          wrapper.appendChild(actions);
        }

        popup.setContent(wrapper);
      });
    };

    map.on('dragstart', onDrag);
    map.on('zoomend', onZoomEnd);
    map.on('click', onClick);

    return () => {
      map.off('dragstart', onDrag);
      map.off('zoomend', onZoomEnd);
      map.off('click', onClick);
      map.remove();
      leafletMapRef.current = null;
      tileLayerRef.current = null;
      roadsLayerRef.current = null;
      labelsLayerRef.current = null;
      poiLayerGroupRef.current = null;
      layerGroupRef.current = null;
    };
  }, [engine, interactivePin]);

  // Re-enable auto-follow whenever a new live ride begins
  useEffect(() => {
    if (isLive) {
      setFollowLive(true);
    }
  }, [isLive]);

  // Switch Street / Satellite Hybrid & Night Mode styles
  useEffect(() => {
    if (engine === 'google') {
      const map = gmapRef.current;
      if (!map) return;
      map.setMapTypeId(mode === 'satellite' ? 'hybrid' : 'roadmap');
      map.setOptions({
        styles: mode === 'street' && isDark ? GMAP_DARK_STYLES : [],
      });
      return;
    }

    const map = leafletMapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
      tileLayerRef.current = null;
    }
    if (roadsLayerRef.current) {
      map.removeLayer(roadsLayerRef.current);
      roadsLayerRef.current = null;
    }
    if (labelsLayerRef.current) {
      map.removeLayer(labelsLayerRef.current);
      labelsLayerRef.current = null;
    }

    if (mode === 'satellite') {
      tileLayerRef.current = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        {
          attribution: 'Tiles &copy; Esri',
          maxZoom: 19,
        },
      ).addTo(map);

      roadsLayerRef.current = L.tileLayer(
        'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
        {
          maxZoom: 19,
          opacity: 0.72,
        },
      ).addTo(map);

      labelsLayerRef.current = L.tileLayer(
        'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        {
          maxZoom: 19,
        },
      ).addTo(map);
    } else {
      tileLayerRef.current = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors',
        maxZoom: 19,
      }).addTo(map);
    }
  }, [engine, gmapReady, mode, isDark]);

  // Free Building Footprint & Landmark Detection (Overpass API) on Leaflet when zoomed in
  useEffect(() => {
    if (engine !== 'leaflet' || interactivePin) return;
    const map = leafletMapRef.current;
    const poiGroup = poiLayerGroupRef.current;
    if (!map || !poiGroup) return;

    if (!showBuildings) {
      poiGroup.clearLayers();
      setBuildingCount(0);
      return;
    }

    let cancelled = false;
    let debounceTimer: number | null = null;

    const loadBuildings = () => {
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      debounceTimer = window.setTimeout(() => {
        if (cancelled || !leafletMapRef.current || !poiLayerGroupRef.current) return;
        const zoom = map.getZoom();
        if (zoom < 15) {
          poiGroup.clearLayers();
          setBuildingCount(0);
          return;
        }
        const b = map.getBounds();
        void fetchNearbyBuildingsAndPois({
          south: b.getSouth(),
          west: b.getWest(),
          north: b.getNorth(),
          east: b.getEast(),
        }).then((items) => {
          if (cancelled || !poiLayerGroupRef.current) return;
          poiLayerGroupRef.current.clearLayers();
          setBuildingCount(items.length);

          const darkBadge = mode === 'satellite' || isDark;
          for (const item of items) {
            const meta = POI_CATEGORY_META[item.category];
            const popupHtml = `<div style="font-family:Manrope,Inter,sans-serif;line-height:1.35;">
              <div style="font-size:12px;font-weight:800;color:#171A18;">${escapeHtml(item.name)}</div>
              <div style="margin-top:2px;font-size:10.5px;font-weight:600;color:#5C615A;">${meta.label}</div>
              <div style="margin-top:2px;font-size:10px;color:#7D827A;font-variant-numeric:tabular-nums;">${item.latitude.toFixed(5)}, ${item.longitude.toFixed(5)}</div>
            </div>`;

            // Draw building footprint outline when available
            if (item.footprint && item.footprint.length >= 3) {
              L.polygon(item.footprint, {
                color: mode === 'satellite' || isDark ? '#C5F467' : '#171A18',
                weight: 1.5,
                opacity: 0.75,
                fillColor: meta.color,
                fillOpacity: 0.18,
              })
                .bindPopup(popupHtml)
                .addTo(poiLayerGroupRef.current);
            }

            const icon = L.divIcon({
              className: 'vehixa-poi-wrapper',
              html: `<div class="vehixa-poi-badge">
                <span class="vehixa-poi-dot" style="background-color:${meta.color};"></span>
                <span class="vehixa-poi-label ${darkBadge ? 'vehixa-poi-label--dark' : ''}">${escapeHtml(item.name)}</span>
              </div>`,
              iconSize: [140, 20],
              iconAnchor: [6, 10],
            });

            L.marker([item.latitude, item.longitude], { icon })
              .bindPopup(popupHtml)
              .addTo(poiLayerGroupRef.current);
          }
        });
      }, 450);
    };

    loadBuildings();
    map.on('moveend', loadBuildings);
    map.on('zoomend', loadBuildings);

    return () => {
      cancelled = true;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      map.off('moveend', loadBuildings);
      map.off('zoomend', loadBuildings);
    };
  }, [engine, interactivePin, showBuildings, mode, isDark]);

  // Ensure route follows actual roads for both live and historical trips
  useEffect(() => {
    if (routePoints && routePoints.length > 0) {
      setResolvedPath(routePoints);
      return;
    }

    setResolvedPath(points);
    if (points.length < 2) return;

    let cancelled = false;
    void buildRoadAwarePath(points).then((res) => {
      if (!cancelled) {
        setResolvedPath(res.pathPoints);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [points, routePoints]);

  // Render routes, pins & live puck on Google Maps or Leaflet
  useEffect(() => {
    const pathSource = resolvedPath.length > 0 ? resolvedPath : points;
    const activeLoc: LiveMapPosition | null =
      currentPosition ??
      (points.length > 0
        ? {
            latitude: points[points.length - 1].latitude,
            longitude: points[points.length - 1].longitude,
            accuracy: accuracyMeters ?? points[points.length - 1].accuracy,
          }
        : null);

    const showLivePuck = Boolean(isLive || currentPosition || interactivePin);
    const useLimeRoute = mode === 'satellite' || isDark || isLive;
    const hasPlanned = normalizedPlannedRoutes.length > 0;
    const safeSelectedIdx =
      selectedRouteIndex >= 0 && selectedRouteIndex < normalizedPlannedRoutes.length
        ? selectedRouteIndex
        : 0;

    if (engine === 'google') {
      const gmaps = gmapsNsRef.current;
      const map = gmapRef.current;
      if (!gmaps || !map) return;

      gmapOverlaysRef.current.forEach((ov) => ov.setMap(null));
      gmapOverlaysRef.current = [];

      const overlays: Array<{ setMap: (m: unknown) => void }> = [];

      // Planned Journey Directions (up to 3 alternative routes)
      if (hasPlanned) {
        const bounds = new gmaps.LatLngBounds();

        // Draw unselected alternatives first, then selected route on top
        const order = normalizedPlannedRoutes
          .map((_, idx) => idx)
          .filter((idx) => idx !== safeSelectedIdx)
          .concat(safeSelectedIdx);

        for (const idx of order) {
          const r = normalizedPlannedRoutes[idx];
          const isSelected = idx === safeSelectedIdx;
          const gPath = r.pathPoints.map((p) => {
            const pt = { lat: p.latitude, lng: p.longitude };
            bounds.extend(pt);
            return pt;
          });

          if (isSelected) {
            overlays.push(
              new gmaps.Polyline({
                path: gPath,
                strokeColor: '#171A18',
                strokeOpacity: 0.82,
                strokeWeight: 8,
                map,
              }),
            );
            overlays.push(
              new gmaps.Polyline({
                path: gPath,
                strokeColor: '#C5F467',
                strokeOpacity: isLive ? 0.65 : 0.98,
                strokeWeight: 4.5,
                map,
              }),
            );
          } else {
            overlays.push(
              new gmaps.Polyline({
                path: gPath,
                strokeColor: '#64748B',
                strokeOpacity: 0.72,
                strokeWeight: 5,
                map,
              }),
            );
          }
        }

        const primaryRoute = normalizedPlannedRoutes[safeSelectedIdx];
        const startPlanned = primaryRoute.pathPoints[0];
        const endPlanned = primaryRoute.pathPoints[primaryRoute.pathPoints.length - 1];
        overlays.push(
          new gmaps.Marker({
            position: { lat: startPlanned.latitude, lng: startPlanned.longitude },
            map,
            title: 'Source (A)',
            icon: {
              path: gmaps.SymbolPath.CIRCLE,
              scale: 8,
              fillColor: '#FFFFFF',
              fillOpacity: 1,
              strokeColor: '#171A18',
              strokeWeight: 3,
            },
          }),
        );
        overlays.push(
          new gmaps.Marker({
            position: { lat: endPlanned.latitude, lng: endPlanned.longitude },
            map,
            title: 'Destination (B)',
            icon: {
              path: gmaps.SymbolPath.CIRCLE,
              scale: 8,
              fillColor: '#171A18',
              fillOpacity: 1,
              strokeColor: '#C5F467',
              strokeWeight: 3,
            },
          }),
        );

        const journeyKey = `${startPlanned.latitude.toFixed(4)},${startPlanned.longitude.toFixed(4)}->${endPlanned.latitude.toFixed(4)},${endPlanned.longitude.toFixed(4)}:${normalizedPlannedRoutes.length}`;
        if (!isLive && lastFittedJourneyKeyRef.current !== journeyKey) {
          lastFittedJourneyKeyRef.current = journeyKey;
          map.fitBounds(bounds, 44);
        }
      } else {
        lastFittedJourneyKeyRef.current = null;
      }

      if (pathSource.length >= 2) {
        const gPath = pathSource.map((p) => ({ lat: p.latitude, lng: p.longitude }));
        overlays.push(
          new gmaps.Polyline({
            path: gPath,
            strokeColor: '#171A18',
            strokeOpacity: useLimeRoute ? 0.75 : 0.9,
            strokeWeight: useLimeRoute ? 7 : 5,
            map,
          }),
        );
        overlays.push(
          new gmaps.Polyline({
            path: gPath,
            strokeColor: useLimeRoute ? '#C5F467' : '#171A18',
            strokeOpacity: 0.98,
            strokeWeight: 4,
            map,
          }),
        );

        const startPt = points[0] ?? pathSource[0];
        overlays.push(
          new gmaps.Marker({
            position: { lat: startPt.latitude, lng: startPt.longitude },
            map,
            title: 'Start Point',
            icon: {
              path: gmaps.SymbolPath.CIRCLE,
              scale: 7,
              fillColor: '#FFFFFF',
              fillOpacity: 1,
              strokeColor: '#171A18',
              strokeWeight: 2.5,
            },
          }),
        );

        if (!isLive && !currentPosition) {
          const endPt = points[points.length - 1] ?? pathSource[pathSource.length - 1];
          overlays.push(
            new gmaps.Marker({
              position: { lat: endPt.latitude, lng: endPt.longitude },
              map,
              title: 'Destination',
              icon: {
                path: gmaps.SymbolPath.CIRCLE,
                scale: 7,
                fillColor: '#171A18',
                fillOpacity: 1,
                strokeColor: '#C5F467',
                strokeWeight: 2.5,
              },
            }),
          );
          const bounds = new gmaps.LatLngBounds();
          gPath.forEach((pt) => bounds.extend(pt));
          map.fitBounds(bounds, 40);
        }
      }

      if (showLivePuck && activeLoc) {
        const center = { lat: activeLoc.latitude, lng: activeLoc.longitude };
        const acc = accuracyMeters ?? activeLoc.accuracy;
        if (acc && acc <= 500) {
          overlays.push(
            new gmaps.Circle({
              center,
              radius: Math.max(10, acc),
              strokeColor: '#171A18',
              strokeOpacity: 0.35,
              strokeWeight: 1,
              fillColor: '#C5F467',
              fillOpacity: 0.22,
              map,
            }),
          );
        }
        overlays.push(
          new gmaps.Marker({
            position: center,
            map,
            title: 'Live Position',
            icon: {
              path: gmaps.SymbolPath.CIRCLE,
              scale: 9,
              fillColor: '#C5F467',
              fillOpacity: 1,
              strokeColor: '#171A18',
              strokeWeight: 3,
            },
          }),
        );

        if (followLive && (!hasPlanned || isLive)) {
          map.panTo(center);
          if ((map.getZoom() ?? 14) < 16) {
            map.setZoom(16);
          }
        }
      }

      gmapOverlaysRef.current = overlays;
      return;
    }

    // Leaflet rendering
    const map = leafletMapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    group.clearLayers();
    if (pathSource.length === 0 && !activeLoc && !hasPlanned) {
      lastFittedJourneyKeyRef.current = null;
      return;
    }

    // Planned Journey Directions (up to 3 clickable alternative routes like Google Maps)
    if (hasPlanned) {
      const allBounds = L.latLngBounds([]);

      // Render unselected routes underneath, selected route on top
      const drawOrder = normalizedPlannedRoutes
        .map((_, idx) => idx)
        .filter((idx) => idx !== safeSelectedIdx)
        .concat(safeSelectedIdx);

      for (const idx of drawOrder) {
        const route = normalizedPlannedRoutes[idx];
        const isSelected = idx === safeSelectedIdx;
        const latLngs = route.pathPoints.map(
          (p) => [p.latitude, p.longitude] as [number, number],
        );
        latLngs.forEach((ll) => allBounds.extend(ll));

        if (isSelected) {
          L.polyline(latLngs, {
            color: '#171A18',
            weight: 8,
            opacity: 0.84,
            lineCap: 'round',
            lineJoin: 'round',
          }).addTo(group);

          L.polyline(latLngs, {
            color: '#C5F467',
            weight: 4.5,
            opacity: isLive ? 0.68 : 0.98,
            dashArray: isLive ? '8 6' : undefined,
            lineCap: 'round',
            lineJoin: 'round',
          }).addTo(group);
        } else {
          // Clickable alternative route (like Google Maps grey/blue-slate alternate line)
          const altCasing = L.polyline(latLngs, {
            color: '#1E293B',
            weight: 7,
            opacity: 0.38,
            lineCap: 'round',
            lineJoin: 'round',
          }).addTo(group);

          const altLine = L.polyline(latLngs, {
            color: mode === 'satellite' || isDark ? '#94A3B8' : '#64748B',
            weight: 4,
            opacity: 0.88,
            lineCap: 'round',
            lineJoin: 'round',
          }).addTo(group);

          const selectThisRoute = (ev: L.LeafletMouseEvent) => {
            L.DomEvent.stopPropagation(ev);
            onSelectRouteRef.current?.(idx);
          };
          altCasing.on('click', selectThisRoute);
          altLine.on('click', selectThisRoute);
        }

        // Floating clickable duration + distance pill (like Google Maps "43 min · 15.6 km")
        if (route.distanceKm > 0 || route.durationMin > 0) {
          const otherPaths = normalizedPlannedRoutes
            .filter((_, oIdx) => oIdx !== idx)
            .map((r) => r.pathPoints);
          const pillCoord = pickRoutePillPoint(route.pathPoints, otherPaths);

          const pillIcon = L.divIcon({
            className: 'vehixa-route-pill-wrapper',
            html: `<div class="vehixa-route-pill ${
              isSelected ? 'vehixa-route-pill--active' : 'vehixa-route-pill--alt'
            }">
              <span class="vehixa-route-pill-main">${route.durationMin} min</span>
              <span class="vehixa-route-pill-sub">${formatNumber(route.distanceKm, 1)} ${escapeHtml(distanceUnit)}</span>
            </div>`,
            iconSize: [74, 34],
            iconAnchor: [37, 17],
          });

          const pillMarker = L.marker(pillCoord, {
            icon: pillIcon,
            zIndexOffset: isSelected ? 600 : 300,
          }).addTo(group);

          pillMarker.on('click', (ev) => {
            L.DomEvent.stopPropagation(ev);
            onSelectRouteRef.current?.(idx);
          });
        }
      }

      // Source (A) and Destination (B) pins
      const activePlanned = normalizedPlannedRoutes[safeSelectedIdx];
      const startPt = activePlanned.pathPoints[0];
      const endPt = activePlanned.pathPoints[activePlanned.pathPoints.length - 1];

      const pinA = L.divIcon({
        className: 'vehixa-endpoint-wrapper',
        html: '<div class="vehixa-endpoint-pin vehixa-endpoint-pin--a">A</div>',
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      });
      const pinB = L.divIcon({
        className: 'vehixa-endpoint-wrapper',
        html: '<div class="vehixa-endpoint-pin vehixa-endpoint-pin--b">B</div>',
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      });

      L.marker([startPt.latitude, startPt.longitude], { icon: pinA, zIndexOffset: 700 })
        .bindPopup('Source (A)')
        .addTo(group);

      L.marker([endPt.latitude, endPt.longitude], { icon: pinB, zIndexOffset: 700 })
        .bindPopup('Destination (B)')
        .addTo(group);

      const journeyKey = `${startPt.latitude.toFixed(4)},${startPt.longitude.toFixed(4)}->${endPt.latitude.toFixed(4)},${endPt.longitude.toFixed(4)}:${normalizedPlannedRoutes.length}`;
      if (!isLive && allBounds.isValid() && lastFittedJourneyKeyRef.current !== journeyKey) {
        lastFittedJourneyKeyRef.current = journeyKey;
        map.fitBounds(allBounds, { padding: [46, 46], maxZoom: 16 });
      }
    } else {
      lastFittedJourneyKeyRef.current = null;
    }

    if (pathSource.length >= 2) {
      const pathLatLngs = pathSource.map((p) => [p.latitude, p.longitude] as [number, number]);
      L.polyline(pathLatLngs, {
        color: '#171A18',
        weight: useLimeRoute ? 7 : 5,
        opacity: useLimeRoute ? 0.75 : 0.9,
      }).addTo(group);

      const polyline = L.polyline(pathLatLngs, {
        color: useLimeRoute ? '#C5F467' : '#171A18',
        weight: 4,
        opacity: 0.98,
      }).addTo(group);

      const startPoint = points[0] ?? pathSource[0];
      L.circleMarker([startPoint.latitude, startPoint.longitude], {
        radius: 7,
        color: '#171A18',
        weight: 2.5,
        fillColor: '#FFFFFF',
        fillOpacity: 1,
      })
        .bindPopup('Start Point')
        .addTo(group);

      if (!isLive && !currentPosition && !hasPlanned) {
        const endPt = points[points.length - 1] ?? pathSource[pathSource.length - 1];
        L.circleMarker([endPt.latitude, endPt.longitude], {
          radius: 7,
          color: '#C5F467',
          weight: 2.5,
          fillColor: '#171A18',
          fillOpacity: 1,
        })
          .bindPopup('Destination')
          .addTo(group);
        map.fitBounds(polyline.getBounds(), { padding: [36, 36], maxZoom: 16 });
      }
    } else if (pathSource.length === 1 && !isLive && !hasPlanned) {
      const onlyPt = pathSource[0];
      L.circleMarker([onlyPt.latitude, onlyPt.longitude], {
        radius: 8,
        color: '#171A18',
        weight: 3,
        fillColor: '#C5F467',
        fillOpacity: 1,
      })
        .bindPopup('Recorded Ride Location')
        .addTo(group);
      map.setView([onlyPt.latitude, onlyPt.longitude], Math.max(map.getZoom(), 15), {
        animate: true,
      });
    }

    if (showLivePuck && activeLoc) {
      const latestLatLng: [number, number] = [activeLoc.latitude, activeLoc.longitude];
      const acc = accuracyMeters ?? activeLoc.accuracy;
      if (acc && acc <= 500) {
        L.circle(latestLatLng, {
          radius: Math.max(10, acc),
          color: '#171A18',
          weight: 1,
          opacity: 0.35,
          fillColor: '#C5F467',
          fillOpacity: 0.22,
        }).addTo(group);
      }

      const liveIcon = L.divIcon({
        className: 'vehixa-live-puck-wrapper',
        html: '<div class="vehixa-live-puck"></div>',
        iconSize: [18, 18],
        iconAnchor: [9, 9],
      });
      L.marker(latestLatLng, { icon: liveIcon, zIndexOffset: 800 })
        .bindPopup('Live Position')
        .addTo(group);

      if (followLive && (!hasPlanned || isLive)) {
        if (map.getZoom() < 16) {
          map.setView(latestLatLng, 16, { animate: true });
        } else {
          map.panTo(latestLatLng, { animate: true, duration: 0.5 });
        }
      }
    }
  }, [
    engine,
    gmapReady,
    points,
    resolvedPath,
    normalizedPlannedRoutes,
    selectedRouteIndex,
    currentPosition,
    mode,
    isDark,
    isLive,
    followLive,
    accuracyMeters,
    interactivePin,
    distanceUnit,
  ]);

  const handleRecenter = () => {
    const target =
      currentPosition ??
      (points.length > 0 ? points[points.length - 1] : resolvedPath[resolvedPath.length - 1]);
    setFollowLive(true);
    if (!target) return;

    if (engine === 'google' && gmapRef.current) {
      gmapRef.current.panTo({ lat: target.latitude, lng: target.longitude });
      gmapRef.current.setZoom(Math.max(gmapRef.current.getZoom() ?? 16, 16));
      return;
    }

    if (leafletMapRef.current) {
      leafletMapRef.current.setView(
        [target.latitude, target.longitude],
        Math.max(leafletMapRef.current.getZoom(), 16),
        { animate: true },
      );
    }
  };

  const handleToggleBuildings = () => {
    const next = !showBuildings;
    setShowBuildings(next);
    // If enabling Buildings while zoomed out, zoom in smoothly to level 16 so buildings load immediately
    if (next && engine === 'leaflet' && leafletMapRef.current && leafletMapRef.current.getZoom() < 15) {
      leafletMapRef.current.setZoom(16, { animate: true });
    }
  };

  const hasLivePoint = Boolean(isLive || currentPosition);
  const shownAcc = accuracyMeters ?? currentPosition?.accuracy ?? null;

  return (
    <div
      className={`relative isolate z-0 overflow-hidden rounded-[12px] border border-[#E4E2D9] bg-[#FAF9F5] dark:border-[#2B302C] dark:bg-[#171A18] ${
        engine === 'leaflet' && mode === 'street' ? 'trip-map-street' : ''
      } ${className}`}
    >
      <div ref={containerRef} className="h-full w-full" />

      {/* Live Commuting HUD (Top-Left) */}
      {hasLivePoint && !interactivePin && (
        <div className="pointer-events-none absolute left-12 top-3 z-[400] hidden items-center gap-2 rounded-[10px] border border-[#2B302C] bg-[#171A18]/90 px-3 py-1.5 text-xs font-semibold text-white shadow-sm backdrop-blur-sm sm:inline-flex">
          <span className="h-2 w-2 animate-pulse rounded-full bg-[#C5F467]" />
          {isLive ? (
            <span className="tabular-nums text-[#C5F467]">
              {formatNumber(liveDistanceKm, 2)} {distanceUnit}
            </span>
          ) : (
            <span className="text-[#C5F467]">LIVE GPS</span>
          )}
          {shownAcc ? (
            <span className="text-[11px] text-[#A6AAA3]">· ±{Math.round(shownAcc)}m</span>
          ) : null}
        </div>
      )}

      {/* Top-Right Controls: Buildings Toggle, Re-center & Map/Satellite Switcher */}
      <div className="absolute right-3 top-3 z-[400] flex flex-wrap items-center justify-end gap-1.5">
        {!interactivePin && engine === 'leaflet' && (
          <button
            type="button"
            onClick={handleToggleBuildings}
            title={
              showBuildings
                ? currentZoom < 15
                  ? 'Zoom in (15+) to detect buildings & places'
                  : `Showing ${buildingCount} detected buildings & places`
                : 'Detect buildings & places on map'
            }
            className={`inline-flex items-center gap-1 rounded-[10px] border px-2.5 py-1.5 text-xs font-semibold shadow-sm backdrop-blur-sm transition-colors ${
              showBuildings
                ? 'border-[#171A18] bg-[#171A18] text-[#C5F467] dark:border-[#C5F467] dark:bg-[#C5F467] dark:text-[#171A18]'
                : 'border-[#E4E2D9] bg-white/95 text-[#171A18] hover:bg-[#FAF9F5] dark:border-[#343A35] dark:bg-[#171A18]/95 dark:text-[#F4F3ED]'
            }`}
          >
            <Building2 className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Buildings</span>
          </button>
        )}

        {hasLivePoint && (
          <button
            type="button"
            onClick={handleRecenter}
            aria-label="Center on live location"
            className={`inline-flex items-center gap-1 rounded-[10px] border px-2.5 py-1.5 text-xs font-semibold shadow-sm backdrop-blur-sm transition-colors ${
              followLive
                ? 'border-[#171A18] bg-[#C5F467] text-[#171A18]'
                : 'border-[#E4E2D9] bg-white/95 text-[#171A18] hover:bg-[#FAF9F5] dark:border-[#343A35] dark:bg-[#171A18]/95 dark:text-[#F4F3ED]'
            }`}
          >
            <LocateFixed className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{followLive ? 'Following' : 'Re-center'}</span>
          </button>
        )}

        <div className="inline-flex items-center gap-1 rounded-[10px] border border-[#E4E2D9] bg-white/95 p-1 shadow-sm backdrop-blur-sm dark:border-[#343A35] dark:bg-[#171A18]/95">
          <Layers className="ml-1.5 mr-1 h-3.5 w-3.5 text-[#5C615A] dark:text-[#A6AAA3]" />
          <button
            type="button"
            onClick={() => setMode('street')}
            className={`rounded-[7px] px-2.5 py-1 text-xs font-semibold transition-colors ${
              mode === 'street'
                ? 'bg-[#171A18] text-[#C5F467] dark:bg-[#C5F467] dark:text-[#171A18]'
                : 'text-[#5C615A] hover:text-[#171A18] dark:text-[#A6AAA3] dark:hover:text-[#F4F3ED]'
            }`}
          >
            Map
          </button>
          <button
            type="button"
            onClick={() => setMode('satellite')}
            className={`rounded-[7px] px-2.5 py-1 text-xs font-semibold transition-colors ${
              mode === 'satellite'
                ? 'bg-[#171A18] text-[#C5F467] dark:bg-[#C5F467] dark:text-[#171A18]'
                : 'text-[#5C615A] hover:text-[#171A18] dark:text-[#A6AAA3] dark:hover:text-[#F4F3ED]'
            }`}
          >
            Satellite
          </button>
        </div>
      </div>

      {interactivePin && (
        <div className="pointer-events-none absolute inset-x-3 bottom-2.5 z-[400] flex justify-center">
          <span className="rounded-[8px] border border-[#E4E2D9] bg-white/95 px-2.5 py-1 text-[11px] font-medium text-[#5C615A] shadow-sm dark:border-[#343A35] dark:bg-[#171A18]/95 dark:text-[#B0B4AD]">
            Tap anywhere on map to adjust exact pin
          </span>
        </div>
      )}

      {!interactivePin &&
        points.length === 0 &&
        !currentPosition &&
        normalizedPlannedRoutes.length === 0 && (
          <div className="pointer-events-none absolute inset-x-4 bottom-4 z-[400] flex justify-center">
            <span className="rounded-[8px] border border-[#E4E2D9] bg-white/95 px-3 py-1.5 text-xs font-medium text-[#5C615A] shadow-sm dark:border-[#343A35] dark:bg-[#171A18]/95 dark:text-[#B0B4AD]">
              {isLive
                ? 'Acquiring live GPS satellite fix for your commuting path...'
                : 'Allow GPS to see your live moving location or select a ride from history'}
            </span>
          </div>
        )}
    </div>
  );
}
