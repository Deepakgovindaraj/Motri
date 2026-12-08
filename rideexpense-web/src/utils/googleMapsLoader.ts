export const GOOGLE_MAPS_API_KEY = (
  (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || ''
).trim();

// Minimal typed subset of Google Maps JS API used by TripMap
export interface GoogleLatLngLiteral {
  lat: number;
  lng: number;
}

export interface GoogleMapsNamespace {
  Map: new (el: HTMLElement, opts: Record<string, unknown>) => {
    setCenter: (pos: GoogleLatLngLiteral) => void;
    panTo: (pos: GoogleLatLngLiteral) => void;
    setZoom: (zoom: number) => void;
    getZoom: () => number | undefined;
    setMapTypeId: (id: string) => void;
    setOptions: (opts: Record<string, unknown>) => void;
    fitBounds: (bounds: unknown, padding?: number) => void;
    addListener: (event: string, cb: (e?: { latLng?: { lat: () => number; lng: () => number } }) => void) => {
      remove: () => void;
    };
  };
  Polyline: new (opts: Record<string, unknown>) => { setMap: (m: unknown) => void };
  Marker: new (opts: Record<string, unknown>) => { setMap: (m: unknown) => void };
  Circle: new (opts: Record<string, unknown>) => { setMap: (m: unknown) => void };
  LatLngBounds: new () => { extend: (pos: GoogleLatLngLiteral) => void };
  SymbolPath: { CIRCLE: number };
}

let loadPromise: Promise<GoogleMapsNamespace> | null = null;

export function loadGoogleMaps(): Promise<GoogleMapsNamespace> {
  if (!GOOGLE_MAPS_API_KEY) {
    return Promise.reject(new Error('VITE_GOOGLE_MAPS_API_KEY is not configured'));
  }

  const win = window as unknown as { google?: { maps?: GoogleMapsNamespace } };
  if (win.google?.maps) {
    return Promise.resolve(win.google.maps);
  }

  if (!loadPromise) {
    loadPromise = new Promise<GoogleMapsNamespace>((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>('script[data-vehixa-gmaps="true"]');
      if (existing) {
        existing.addEventListener('load', () => {
          if (win.google?.maps) resolve(win.google.maps);
          else reject(new Error('Google Maps failed to initialize'));
        });
        existing.addEventListener('error', () => reject(new Error('Google Maps script load failed')));
        return;
      }

      const script = document.createElement('script');
      script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(GOOGLE_MAPS_API_KEY)}&v=weekly`;
      script.async = true;
      script.defer = true;
      script.dataset.vehixaGmaps = 'true';
      script.onload = () => {
        if (win.google?.maps) resolve(win.google.maps);
        else reject(new Error('Google Maps failed to initialize'));
      };
      script.onerror = () => {
        loadPromise = null;
        reject(new Error('Google Maps script failed to load'));
      };
      document.head.appendChild(script);
    });
  }

  return loadPromise;
}
