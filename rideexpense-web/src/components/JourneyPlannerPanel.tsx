import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Clock,
  Compass,
  CornerUpRight,
  Fuel,
  Loader2,
  LocateFixed,
  MapPin,
  Navigation,
  Play,
  Route,
  X,
} from 'lucide-react';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { useAuth } from '../context/AuthContext';
import { useRide } from '../context/RideContext';
import { useToast } from '../context/ToastContext';
import { Vehicle } from '../types';
import { formatCurrency, formatNumber, getApiErrorMessage } from '../utils/formatters';
import {
  detectCurrentPosition,
  fetchJourneyDirections,
  JourneyRouteResult,
  LivePositionFix,
  PlaceSuggestion,
  reverseGeocodeLabel,
  searchPlaces,
} from '../utils/location';
import { requestPushPermissionOnGesture } from '../utils/rideNotifications';

interface SelectedPlace {
  label: string;
  latitude: number;
  longitude: number;
}

export interface MapPickedPlace {
  role: 'source' | 'dest';
  label: string;
  latitude: number;
  longitude: number;
  nonce: number;
}

export function JourneyPlannerPanel({
  vehicles,
  standbyPosition,
  journeyRoutes,
  selectedRouteIndex,
  mapPickedPlace,
  onRoutesChange,
  onSelectRoute,
  onJourneyStarted,
}: {
  vehicles: Vehicle[];
  standbyPosition: LivePositionFix | null;
  journeyRoutes: JourneyRouteResult[];
  selectedRouteIndex: number;
  mapPickedPlace?: MapPickedPlace | null;
  onRoutesChange: (routes: JourneyRouteResult[], selectedIndex?: number) => void;
  onSelectRoute: (index: number) => void;
  onJourneyStarted: () => void;
}) {
  const { preferences } = useAuth();
  const { startRide, lastPetrolPrice, activeRide, isBusy } = useRide();
  const toast = useToast();
  const formRef = useRef<HTMLFormElement>(null);

  const [sourceText, setSourceText] = useState('');
  const [destText, setDestText] = useState('');
  const [sourcePlace, setSourcePlace] = useState<SelectedPlace | null>(null);
  const [destPlace, setDestPlace] = useState<SelectedPlace | null>(null);

  const [sourceSuggestions, setSourceSuggestions] = useState<PlaceSuggestion[]>([]);
  const [destSuggestions, setDestSuggestions] = useState<PlaceSuggestion[]>([]);
  const [activeField, setActiveField] = useState<'source' | 'dest' | null>(null);

  const [detectingSource, setDetectingSource] = useState(false);
  const [routing, setRouting] = useState(false);
  const [selectedVehicleId, setSelectedVehicleId] = useState('');

  const activeRoute = journeyRoutes[selectedRouteIndex] ?? journeyRoutes[0] ?? null;

  useEffect(() => {
    if (vehicles.length > 0 && !selectedVehicleId) {
      setSelectedVehicleId(vehicles[0]._id);
    }
  }, [vehicles, selectedVehicleId]);

  // Apply building/street picked directly by tapping on the map
  useEffect(() => {
    if (!mapPickedPlace) return;
    if (mapPickedPlace.role === 'source') {
      setSourcePlace({
        label: mapPickedPlace.label,
        latitude: mapPickedPlace.latitude,
        longitude: mapPickedPlace.longitude,
      });
      setSourceText(mapPickedPlace.label);
      setSourceSuggestions([]);
    } else {
      setDestPlace({
        label: mapPickedPlace.label,
        latitude: mapPickedPlace.latitude,
        longitude: mapPickedPlace.longitude,
      });
      setDestText(mapPickedPlace.label);
      setDestSuggestions([]);
    }
    setActiveField(null);
  }, [mapPickedPlace]);

  // Close suggestion dropdowns cleanly on outside click or Escape key
  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (formRef.current && !formRef.current.contains(e.target as Node)) {
        setActiveField(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveField(null);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Debounced place search for Source
  useEffect(() => {
    if (activeField !== 'source' || sourceText.trim().length < 2) {
      setSourceSuggestions([]);
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      void searchPlaces(sourceText, standbyPosition).then((res) => {
        if (!cancelled) setSourceSuggestions(res);
      });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [sourceText, activeField, standbyPosition]);

  // Debounced place search for Destination
  useEffect(() => {
    if (activeField !== 'dest' || destText.trim().length < 2) {
      setDestSuggestions([]);
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      void searchPlaces(destText, standbyPosition).then((res) => {
        if (!cancelled) setDestSuggestions(res);
      });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [destText, activeField, standbyPosition]);

  const handleUseCurrentGps = async () => {
    setDetectingSource(true);
    setActiveField(null);
    try {
      if (standbyPosition && standbyPosition.accuracy <= 200) {
        const label = await reverseGeocodeLabel(
          standbyPosition.latitude,
          standbyPosition.longitude,
        );
        setSourcePlace({
          label,
          latitude: standbyPosition.latitude,
          longitude: standbyPosition.longitude,
        });
        setSourceText(label);
        setSourceSuggestions([]);
        toast.success(label, 'Location Detected');
        return;
      }
      const pos = await detectCurrentPosition({ desiredAccuracyMeters: 25, maxWaitMs: 5500 });
      setSourcePlace({ label: pos.label, latitude: pos.latitude, longitude: pos.longitude });
      setSourceText(pos.label);
      setSourceSuggestions([]);
      toast.success(pos.label, 'Location Detected');
    } catch (err) {
      if (standbyPosition) {
        const label = await reverseGeocodeLabel(
          standbyPosition.latitude,
          standbyPosition.longitude,
        );
        setSourcePlace({
          label,
          latitude: standbyPosition.latitude,
          longitude: standbyPosition.longitude,
        });
        setSourceText(label);
        setSourceSuggestions([]);
        toast.success(label, 'Location Detected');
        return;
      }
      toast.error(err instanceof Error ? err.message : 'Unable to lock current GPS');
    } finally {
      setDetectingSource(false);
    }
  };

  const handleSwap = () => {
    const prevSrcText = sourceText;
    const prevSrcPlace = sourcePlace;
    setSourceText(destText);
    setSourcePlace(destPlace);
    setDestText(prevSrcText);
    setDestPlace(prevSrcPlace);
    setActiveField(null);
    onRoutesChange([], 0);
  };

  const resolveEndpoint = async (
    selected: SelectedPlace | null,
    text: string,
  ): Promise<SelectedPlace | null> => {
    if (selected) return selected;
    const matches = await searchPlaces(text, standbyPosition);
    if (matches.length === 0) return null;
    const top = matches[0];
    return {
      label: top.secondary ? `${top.label}, ${top.secondary}` : top.label,
      latitude: top.latitude,
      longitude: top.longitude,
    };
  };

  const handleGetDirections = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourceText.trim() || !destText.trim()) {
      toast.error('Enter both Source and Destination places.', 'Journey Planner');
      return;
    }

    setRouting(true);
    setActiveField(null);
    setSourceSuggestions([]);
    setDestSuggestions([]);
    try {
      const [from, to] = await Promise.all([
        resolveEndpoint(sourcePlace, sourceText),
        resolveEndpoint(destPlace, destText),
      ]);
      if (!from) {
        toast.error(`Could not find "${sourceText}". Try adding city name (e.g. Coimbatore).`);
        return;
      }
      if (!to) {
        toast.error(`Could not find "${destText}". Try adding city name (e.g. Coimbatore).`);
        return;
      }

      setSourcePlace(from);
      setSourceText(from.label);
      setDestPlace(to);
      setDestText(to.label);

      const routes = await fetchJourneyDirections(from, to);
      onRoutesChange(routes, 0);
      const fastest = routes[0];
      toast.success(
        `${routes.length} ${routes.length === 1 ? 'route' : 'routes'} found · Fastest: ${fastest.distanceKm} km (~${fastest.durationMin} min).`,
        'Directions Ready',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not fetch directions');
    } finally {
      setRouting(false);
    }
  };

  const handleStartJourney = async () => {
    if (!activeRoute || !sourcePlace || !destPlace) return;
    const bikeId = selectedVehicleId || vehicles[0]?._id;
    if (!bikeId) {
      toast.error('Register a bike first to start live journey tracking.');
      return;
    }

    try {
      if (preferences?.pushNotificationsEnabled !== false) {
        void requestPushPermissionOnGesture();
      }
      await startRide({
        vehicleId: bikeId,
        purpose: 'Travel',
        startLocation: sourcePlace.label,
        initialPoint: {
          latitude: sourcePlace.latitude,
          longitude: sourcePlace.longitude,
          accuracy: standbyPosition?.accuracy ?? 15,
          recordedAt: new Date().toISOString(),
        },
        notes: `Journey to ${destPlace.label} (${activeRoute.distanceKm} km · ${activeRoute.summary})`,
      });
      toast.success(
        `Navigating ${sourcePlace.label} → ${destPlace.label}`,
        'Journey Started',
      );
      onJourneyStarted();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Could not start journey ride'));
    }
  };

  const currency = preferences?.currency ?? 'INR';
  const distanceUnit = preferences?.distanceUnit ?? 'km';
  const fuelUnit = preferences?.fuelUnit ?? 'L';
  const activeBike = vehicles.find((v) => v._id === selectedVehicleId) ?? vehicles[0];
  const bikeMileage =
    activeBike?.expectedMileage && activeBike.expectedMileage > 0
      ? activeBike.expectedMileage
      : 45;
  const petrolPriceNum = Number(lastPetrolPrice || 102);

  const calcFuel = (km: number) => {
    const litres = Number((km / bikeMileage).toFixed(2));
    const cost = Number((litres * petrolPriceNum).toFixed(0));
    return { litres, cost };
  };

  const activeFuel = activeRoute ? calcFuel(activeRoute.distanceKm) : { litres: 0, cost: 0 };

  return (
    <Card variant="dark" className="flex flex-col justify-between p-5 sm:p-6">
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.09em] text-[#C5F467]">
            <Compass className="h-3.5 w-3.5" />
            Journey Directions
          </span>
          {journeyRoutes.length > 0 && (
            <button
              type="button"
              onClick={() => onRoutesChange([], 0)}
              className="inline-flex items-center gap-1 rounded-[6px] bg-[#232724] px-2 py-1 text-[11px] font-semibold text-[#A6AAA3] hover:text-white"
            >
              <X className="h-3 w-3" /> Clear
            </button>
          )}
        </div>

        <form ref={formRef} onSubmit={handleGetDirections} className="space-y-3">
          {/* Source Field */}
          <div className="relative">
            <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-[#A6AAA3]">
              Source (A)
            </label>
            <div className="flex gap-1.5">
              <div className="relative flex-1">
                <MapPin className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-[#C5F467]" />
                <input
                  type="text"
                  value={sourceText}
                  onFocus={() => setActiveField('source')}
                  onChange={(e) => {
                    setSourceText(e.target.value);
                    setSourcePlace(null);
                  }}
                  placeholder="e.g. Saravanampatti, Coimbatore"
                  className="w-full rounded-[9px] border border-[#323833] bg-[#1E221F] py-2 pl-8 pr-3 text-sm text-white placeholder-[#7D827A] focus:border-[#C5F467] focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => void handleUseCurrentGps()}
                disabled={detectingSource}
                title="Use my current GPS location"
                className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[9px] border border-[#323833] bg-[#232724] text-[#C5F467] transition-colors hover:bg-[#2E3430] disabled:opacity-60"
              >
                {detectingSource ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <LocateFixed className="h-4 w-4" />
                )}
              </button>
            </div>

            {activeField === 'source' && sourceSuggestions.length > 0 && (
              <div className="absolute left-0 right-0 z-30 mt-1 overflow-hidden rounded-[10px] border border-[#323833] bg-[#1E221F] shadow-xl">
                {sourceSuggestions.map((s, idx) => (
                  <button
                    key={`${s.latitude}-${s.longitude}-${idx}`}
                    type="button"
                    onClick={() => {
                      const full = s.secondary ? `${s.label}, ${s.secondary}` : s.label;
                      setSourcePlace({ label: full, latitude: s.latitude, longitude: s.longitude });
                      setSourceText(full);
                      setSourceSuggestions([]);
                      setActiveField(null);
                    }}
                    className="flex w-full flex-col border-b border-[#2B302C] px-3 py-2 text-left last:border-b-0 hover:bg-[#282D29]"
                  >
                    <span className="text-xs font-semibold text-white">{s.label}</span>
                    {s.secondary && (
                      <span className="text-[11px] text-[#A6AAA3]">{s.secondary}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Swap button */}
          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleSwap}
              className="inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[11px] font-semibold text-[#A6AAA3] hover:bg-[#232724] hover:text-white"
            >
              <ArrowUpDown className="h-3 w-3" /> Swap A ↔ B
            </button>
          </div>

          {/* Destination Field */}
          <div className="relative">
            <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-[#A6AAA3]">
              Destination (B)
            </label>
            <div className="relative">
              <Navigation className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-white" />
              <input
                type="text"
                value={destText}
                onFocus={() => setActiveField('dest')}
                onChange={(e) => {
                  setDestText(e.target.value);
                  setDestPlace(null);
                }}
                placeholder="e.g. Neelikonampalayam, Coimbatore"
                className="w-full rounded-[9px] border border-[#323833] bg-[#1E221F] py-2 pl-8 pr-3 text-sm text-white placeholder-[#7D827A] focus:border-[#C5F467] focus:outline-none"
              />
            </div>

            {activeField === 'dest' && destSuggestions.length > 0 && (
              <div className="absolute left-0 right-0 z-30 mt-1 overflow-hidden rounded-[10px] border border-[#323833] bg-[#1E221F] shadow-xl">
                {destSuggestions.map((s, idx) => (
                  <button
                    key={`${s.latitude}-${s.longitude}-${idx}`}
                    type="button"
                    onClick={() => {
                      const full = s.secondary ? `${s.label}, ${s.secondary}` : s.label;
                      setDestPlace({ label: full, latitude: s.latitude, longitude: s.longitude });
                      setDestText(full);
                      setDestSuggestions([]);
                      setActiveField(null);
                    }}
                    className="flex w-full flex-col border-b border-[#2B302C] px-3 py-2 text-left last:border-b-0 hover:bg-[#282D29]"
                  >
                    <span className="text-xs font-semibold text-white">{s.label}</span>
                    {s.secondary && (
                      <span className="text-[11px] text-[#A6AAA3]">{s.secondary}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          <Button type="submit" isLoading={routing} className="w-full">
            <Route className="h-4 w-4" /> Get Directions
          </Button>
        </form>

        {/* Alternative Route Cards (up to 3 routes like Google Maps) */}
        {journeyRoutes.length > 0 && activeRoute && (
          <div className="space-y-3 border-t border-[#2B302C] pt-4">
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[#A6AAA3]">
                {journeyRoutes.length}{' '}
                {journeyRoutes.length === 1 ? 'Direction Route' : 'Route Options'} · Tap to switch
              </p>
              <div className="space-y-1.5">
                {journeyRoutes.map((r, idx) => {
                  const isSelected = idx === selectedRouteIndex;
                  const rFuel = calcFuel(r.distanceKm);
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => onSelectRoute(idx)}
                      className={`flex w-full items-center justify-between gap-2 rounded-[10px] border px-3 py-2 text-left transition-colors ${
                        isSelected
                          ? 'border-[#C5F467] bg-[#232A20]'
                          : 'border-[#2B302C] bg-[#1E221F] hover:border-[#3E4640]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                              idx === 0
                                ? 'bg-[#C5F467] text-[#171A18]'
                                : 'bg-[#2B302C] text-[#D2D6CE]'
                            }`}
                          >
                            {idx === 0 ? 'Fastest' : `Route ${idx + 1}`}
                          </span>
                          <span className="truncate text-xs font-semibold text-white">
                            {r.summary}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-[#A6AAA3] tabular-nums">
                          {formatNumber(r.distanceKm, 1)} {distanceUnit} · Est.{' '}
                          {formatCurrency(rFuel.cost, currency)} fuel
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p
                          className={`text-sm font-extrabold tabular-nums ${
                            isSelected ? 'text-[#C5F467]' : 'text-white'
                          }`}
                        >
                          {r.durationMin} min
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active Route Summary Metrics */}
            <div className="grid grid-cols-3 gap-2 rounded-[10px] bg-[#1E221F] p-3 text-center">
              <div>
                <p className="text-[10px] uppercase tracking-wider text-[#A6AAA3]">Distance</p>
                <p className="mt-0.5 text-sm font-extrabold tabular-nums text-[#C5F467]">
                  {formatNumber(activeRoute.distanceKm, 1)} {distanceUnit}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wider text-[#A6AAA3]">Est. Time</p>
                <p className="mt-0.5 inline-flex items-center justify-center gap-1 text-sm font-extrabold tabular-nums text-white">
                  <Clock className="h-3 w-3 text-[#A6AAA3]" />
                  {activeRoute.durationMin}m
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wider text-[#A6AAA3]">Est. Fuel</p>
                <p className="mt-0.5 inline-flex items-center justify-center gap-1 text-sm font-extrabold tabular-nums text-white">
                  <Fuel className="h-3 w-3 text-[#C5F467]" />
                  {formatCurrency(activeFuel.cost, currency)}
                </p>
              </div>
            </div>

            <p className="text-[11px] text-[#A6AAA3]">
              ~{activeFuel.litres} {fuelUnit} petrol estimated for{' '}
              {activeBike?.vehicleName ?? 'your bike'} (@ {bikeMileage} {distanceUnit}/{fuelUnit})
            </p>

            {/* Turn-by-Turn Steps for Selected Route */}
            {activeRoute.steps.length > 0 && (
              <div className="max-h-36 space-y-1.5 overflow-y-auto pr-1">
                {activeRoute.steps.map((step, idx) => (
                  <div
                    key={idx}
                    className="flex items-start justify-between gap-2 rounded-[8px] bg-[#1E221F]/80 px-2.5 py-1.5 text-xs"
                  >
                    <span className="flex items-start gap-1.5 text-[#F4F3ED]">
                      <CornerUpRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#C5F467]" />
                      <span>{step.instruction}</span>
                    </span>
                    {step.distanceKm > 0 && (
                      <span className="shrink-0 tabular-nums text-[11px] text-[#A6AAA3]">
                        {step.distanceKm < 1
                          ? `${Math.round(step.distanceKm * 1000)}m`
                          : `${step.distanceKm} km`}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {!activeRide && vehicles.length > 0 && (
              <Button
                variant="primary"
                className="w-full"
                isLoading={isBusy}
                onClick={() => void handleStartJourney()}
              >
                <Play className="h-4 w-4" /> Start This Journey Live
              </Button>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
