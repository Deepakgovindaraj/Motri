import { useCallback, useEffect, useRef, useState } from 'react';
import { Fuel, LocateFixed, MapPin, Navigation, Play, RefreshCw } from 'lucide-react';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import { Modal } from './ui/Modal';
import { Select } from './ui/Select';
import { TripMap } from './TripMap';
import { useAuth } from '../context/AuthContext';
import { useRide } from '../context/RideContext';
import { useToast } from '../context/ToastContext';
import { PaymentMethod, TripLocationPoint, Vehicle } from '../types';
import { formatCurrency, getApiErrorMessage } from '../utils/formatters';
import {
  DetectedCoordinate,
  haversineDistanceKm,
  reverseGeocodeLabel,
  watchLiveLocation,
} from '../utils/location';
import { requestPushPermissionOnGesture } from '../utils/rideNotifications';

export function StartRideModal({
  open,
  onClose,
  vehicles,
  defaultVehicleId,
  onStarted,
}: {
  open: boolean;
  onClose: () => void;
  vehicles: Vehicle[];
  defaultVehicleId?: string;
  onStarted?: () => void;
}) {
  const { preferences } = useAuth();
  const { startRide, lastPetrolPrice, isBusy } = useRide();
  const toast = useToast();

  const [vehicleId, setVehicleId] = useState('');
  const [purpose, setPurpose] = useState('Travel');
  const [startLocation, setStartLocation] = useState('');
  const [detectedCoord, setDetectedCoord] = useState<DetectedCoordinate | null>(null);
  const [detectingLoc, setDetectingLoc] = useState(false);
  const [locHint, setLocHint] = useState<string | null>(null);

  const [filledPetrol, setFilledPetrol] = useState(false);
  const [petrolAmount, setPetrolAmount] = useState('');
  const [petrolPrice, setPetrolPrice] = useState(lastPetrolPrice || '102');
  const [odometer, setOdometer] = useState('');
  const [isFullTank, setIsFullTank] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('UPI');
  const [error, setError] = useState<string | null>(null);

  const watchCleanupRef = useRef<(() => void) | null>(null);
  const bestAccRef = useRef<number>(Infinity);
  const lastGeocodedRef = useRef<{ lat: number; lon: number } | null>(null);
  const manualOverrideRef = useRef<boolean>(false);
  const geocodeEpochRef = useRef<number>(0);
  const locationNotifiedRef = useRef<boolean>(false);

  const stopWatching = useCallback(() => {
    if (watchCleanupRef.current) {
      watchCleanupRef.current();
      watchCleanupRef.current = null;
    }
  }, []);

  const updatePinAndGeocode = useCallback(
    async (lat: number, lon: number, accuracy?: number, speed?: number | null, timestamp?: number) => {
      const epoch = ++geocodeEpochRef.current;
      const label = await reverseGeocodeLabel(lat, lon);
      if (geocodeEpochRef.current !== epoch) return;

      setDetectedCoord({
        latitude: lat,
        longitude: lon,
        accuracy,
        speed: speed ?? null,
        timestamp: timestamp ?? Date.now(),
        label,
      });
      if (!manualOverrideRef.current) {
        setStartLocation(label);
      }
      if (!locationNotifiedRef.current) {
        locationNotifiedRef.current = true;
        toast.success(
          accuracy ? `${label} (±${Math.round(accuracy)}m)` : label,
          'Location Detected',
        );
      }
    },
    [toast],
  );

  const startLiveLock = useCallback(() => {
    stopWatching();
    bestAccRef.current = Infinity;
    lastGeocodedRef.current = null;
    manualOverrideRef.current = false;
    locationNotifiedRef.current = false;
    setDetectingLoc(true);
    setLocHint(null);

    watchCleanupRef.current = watchLiveLocation(
      (fix) => {
        const movedKm = lastGeocodedRef.current
          ? haversineDistanceKm(
              lastGeocodedRef.current.lat,
              lastGeocodedRef.current.lon,
              fix.latitude,
              fix.longitude,
            )
          : Infinity;

        const isSharper = fix.accuracy <= bestAccRef.current;
        const isGoodMovement = fix.accuracy <= 60 && movedKm >= 0.02;

        if (!isSharper && !isGoodMovement) return;

        bestAccRef.current = Math.min(bestAccRef.current, fix.accuracy);
        lastGeocodedRef.current = { lat: fix.latitude, lon: fix.longitude };

        setDetectedCoord((prev) => ({
          latitude: fix.latitude,
          longitude: fix.longitude,
          accuracy: fix.accuracy,
          speed: fix.speed,
          heading: fix.heading,
          timestamp: fix.timestamp,
          label: prev?.label || `${fix.latitude.toFixed(5)}, ${fix.longitude.toFixed(5)}`,
        }));

        // Stop button spinner as soon as any valid location fix is received
        setDetectingLoc(false);
        if (fix.accuracy <= 35) {
          setLocHint(null);
        } else if (fix.accuracy > 100) {
          setLocHint(
            `Detected via Wi-Fi/cell (±${Math.round(fix.accuracy)}m). Step outdoors or tap the map to adjust exact pin.`,
          );
        } else {
          setLocHint(`GPS lock active (±${Math.round(fix.accuracy)}m). Tap the map to fine-tune pin if needed.`);
        }

        void updatePinAndGeocode(
          fix.latitude,
          fix.longitude,
          fix.accuracy,
          fix.speed,
          fix.timestamp,
        );
      },
      (msg) => {
        setDetectingLoc(false);
        setLocHint(msg);
      },
    );
  }, [stopWatching, updatePinAndGeocode]);

  useEffect(() => {
    if (!open) {
      stopWatching();
      geocodeEpochRef.current += 1;
      return;
    }

    const selected =
      vehicles.find((v) => v._id === (defaultVehicleId || '')) ?? vehicles[0];
    if (selected) {
      setVehicleId(selected._id);
      setOdometer(String(selected.currentOdometer));
    }
    setPetrolPrice(lastPetrolPrice || '102');
    setError(null);
    setDetectedCoord(null);
    setStartLocation('');

    startLiveLock();

    return () => {
      stopWatching();
    };
  }, [open, defaultVehicleId, vehicles, lastPetrolPrice, startLiveLock, stopWatching]);

  const handleManualPinMove = (lat: number, lon: number) => {
    stopWatching();
    manualOverrideRef.current = false;
    setDetectingLoc(false);
    setLocHint(null);
    void updatePinAndGeocode(lat, lon, 5, 0, Date.now());
  };

  const amountNum = Number(petrolAmount || 0);
  const priceNum = Number(petrolPrice || 0);
  const calculatedLitres =
    amountNum > 0 && priceNum > 0 ? Number((amountNum / priceNum).toFixed(2)) : 0;

  const currency = preferences?.currency ?? 'INR';
  const distanceUnit = preferences?.distanceUnit ?? 'km';
  const fuelUnit = preferences?.fuelUnit ?? 'L';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!vehicleId) {
      const msg = 'Please select a bike or vehicle first.';
      setError(msg);
      toast.error(msg);
      return;
    }

    if (filledPetrol) {
      if (amountNum <= 0 || priceNum <= 0) {
        const msg = 'Enter both petrol amount paid and petrol price per litre.';
        setError(msg);
        toast.error(msg);
        return;
      }
    }

    const initialPoint: TripLocationPoint | null = detectedCoord
      ? {
          latitude: detectedCoord.latitude,
          longitude: detectedCoord.longitude,
          accuracy: detectedCoord.accuracy,
          speed: detectedCoord.speed ?? undefined,
          recordedAt: new Date(detectedCoord.timestamp).toISOString(),
        }
      : null;

    try {
      stopWatching();
      if (preferences?.pushNotificationsEnabled !== false) {
        void requestPushPermissionOnGesture();
      }
      await startRide({
        vehicleId,
        purpose,
        startLocation: startLocation || undefined,
        initialPoint,
        ...(filledPetrol
          ? {
              preRideFuel: {
                fuelType: 'Petrol',
                totalAmount: amountNum,
                unitPrice: priceNum,
                odometer: Number(odometer || 0),
                isFullTank,
                paymentMethod,
              },
            }
          : {}),
      });
      toast.success(
        `Tracking live GPS ride from ${startLocation || 'Current Location'}.`,
        'Ride Started',
      );
      onClose();
      onStarted?.();
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Could not start ride.');
      setError(msg);
      toast.error(msg);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Start Bike Ride"
      subtitle="Continuously locks your exact GPS position, records optional pre-ride petrol, and tracks your real-time route."
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        {error && (
          <div className="rounded-[10px] border border-[#FECDCA] bg-[#FEF3F2] px-4 py-2.5 text-sm text-[#B42318] dark:border-[#5C2320] dark:bg-[#2B1514] dark:text-[#FCA5A5]">
            {error}
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            label="Select Bike / Vehicle"
            value={vehicleId}
            onChange={(e) => {
              setVehicleId(e.target.value);
              const found = vehicles.find((v) => v._id === e.target.value);
              if (found) setOdometer(String(found.currentOdometer));
            }}
            options={vehicles.map((v) => ({
              label: `${v.vehicleName} (${v.registrationNumber})`,
              value: v._id,
            }))}
          />
          <Select
            label="Ride Purpose"
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
            options={[
              { label: 'Travel / Touring', value: 'Travel' },
              { label: 'Commute', value: 'Commute' },
              { label: 'Road Trip', value: 'Road Trip' },
              { label: 'Errand', value: 'Errand' },
              { label: 'Delivery', value: 'Delivery' },
            ]}
          />
        </div>

        {/* Exact GPS Source Location + Live Interactive Pin Map */}
        <div className="space-y-2.5 rounded-[10px] border border-[#E4E2D9] bg-[#FAF9F5] p-3.5 dark:border-[#2B302C] dark:bg-[#1E221F]">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[#5C615A] dark:text-[#B0B4AD]">
            <span className="inline-flex items-center gap-1.5">
              <MapPin className="h-3.5 w-3.5 text-[#171A18] dark:text-[#C5F467]" />
              Exact Starting Location
            </span>
            <div className="flex items-center gap-2">
              {detectingLoc ? (
                <span className="inline-flex items-center gap-1 rounded-[6px] bg-[#DCE8D0] px-2 py-0.5 text-[11px] font-semibold text-[#23331A] dark:bg-[#1E2E18] dark:text-[#C5F467]">
                  <Navigation className="h-3 w-3 animate-pulse" />
                  {detectedCoord?.accuracy
                    ? `Refining ±${Math.round(detectedCoord.accuracy)}m`
                    : 'Locking GPS...'}
                </span>
              ) : detectedCoord ? (
                <span className="inline-flex items-center gap-1 rounded-[6px] bg-[#C5F467] px-2 py-0.5 text-[11px] font-bold text-[#171A18]">
                  <LocateFixed className="h-3 w-3" />
                  {detectedCoord.accuracy ? `Exact ±${Math.round(detectedCoord.accuracy)}m` : 'Locked'}
                </span>
              ) : null}
              <button
                type="button"
                onClick={startLiveLock}
                className="inline-flex items-center gap-1 rounded-[6px] border border-[#DCDAD0] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#171A18] hover:bg-[#F4F3ED] dark:border-[#343A35] dark:bg-[#171A18] dark:text-[#F4F3ED] dark:hover:bg-[#232724]"
              >
                <RefreshCw className={`h-3 w-3 ${detectingLoc ? 'animate-spin' : ''}`} />
                Re-detect
              </button>
            </div>
          </div>

          <input
            type="text"
            value={startLocation}
            onChange={(e) => {
              manualOverrideRef.current = true;
              setStartLocation(e.target.value);
            }}
            placeholder="Locking exact GPS coordinates..."
            className="w-full rounded-[8px] border border-[#DCDAD0] bg-white px-3 py-2 text-sm text-[#171A18] placeholder-[#A6AAA3] focus:border-[#171A18] focus:outline-none dark:border-[#343A35] dark:bg-[#171A18] dark:text-[#F4F3ED] dark:placeholder-[#7D827A] dark:focus:border-[#C5F467]"
          />

          <TripMap
            points={[]}
            currentPosition={
              detectedCoord
                ? {
                    latitude: detectedCoord.latitude,
                    longitude: detectedCoord.longitude,
                    accuracy: detectedCoord.accuracy,
                  }
                : null
            }
            interactivePin
            onPinMove={handleManualPinMove}
            className="h-40 w-full"
          />

          {detectedCoord && (
            <p className="text-[11px] tabular-nums text-[#7D827A] dark:text-[#8E938B]">
              GPS: {detectedCoord.latitude.toFixed(5)}, {detectedCoord.longitude.toFixed(5)}
            </p>
          )}
          {locHint && (
            <p className="text-[11px] font-medium text-[#B42318] dark:text-[#FCA5A5]">
              {locHint}
            </p>
          )}
        </div>

        {/* Optional Pre-Ride Petrol Input */}
        <div className="rounded-[12px] border border-[#E4E2D9] bg-white p-4 dark:border-[#2B302C] dark:bg-[#1E221F]">
          <label className="flex cursor-pointer items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-[8px] bg-[#DCE8D0] text-[#171A18] dark:bg-[#1E2E18] dark:text-[#C5F467]">
                <Fuel className="h-4 w-4" />
              </span>
              <div>
                <p className="text-sm font-bold text-[#171A18] dark:text-[#F4F3ED]">Filled petrol before this ride?</p>
                <p className="text-xs text-[#7D827A] dark:text-[#8E938B]">
                  Enter petrol amount &amp; price/L — litres are calculated automatically
                </p>
              </div>
            </div>
            <input
              type="checkbox"
              checked={filledPetrol}
              onChange={(e) => setFilledPetrol(e.target.checked)}
              className="h-4 w-4 accent-[#171A18] dark:accent-[#C5F467]"
            />
          </label>

          {filledPetrol && (
            <div className="mt-4 space-y-4 border-t border-[#ECEAE2] pt-4 dark:border-[#2B302C]">
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  label={`Petrol Amount Paid (${currency})`}
                  type="number"
                  step="0.01"
                  placeholder="e.g. 500"
                  value={petrolAmount}
                  onChange={(e) => setPetrolAmount(e.target.value)}
                />
                <Input
                  label={`Petrol Price per ${fuelUnit} (${currency})`}
                  type="number"
                  step="0.01"
                  placeholder="e.g. 102.50"
                  value={petrolPrice}
                  onChange={(e) => setPetrolPrice(e.target.value)}
                />
                <Input
                  label={`Current Odometer (${distanceUnit})`}
                  type="number"
                  step="0.1"
                  value={odometer}
                  onChange={(e) => setOdometer(e.target.value)}
                />
                <Select
                  label="Payment Method"
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                  options={[
                    { label: 'UPI', value: 'UPI' },
                    { label: 'Cash', value: 'Cash' },
                    { label: 'Card', value: 'Card' },
                    { label: 'Wallet', value: 'Wallet' },
                  ]}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-[#171A18] px-4 py-3 text-white">
                <span className="text-xs text-[#A6AAA3]">
                  {amountNum > 0 ? formatCurrency(amountNum, currency) : 'Amount'} ÷{' '}
                  {priceNum > 0 ? formatCurrency(priceNum, currency) : 'Price'} =
                </span>
                <span className="text-base font-extrabold tabular-nums text-[#C5F467]">
                  {calculatedLitres} {fuelUnit} Petrol
                </span>
              </div>

              <label className="flex items-center gap-2 text-xs font-medium text-[#5C615A] dark:text-[#B0B4AD]">
                <input
                  type="checkbox"
                  checked={isFullTank}
                  onChange={(e) => setIsFullTank(e.target.checked)}
                  className="h-4 w-4 accent-[#171A18] dark:accent-[#C5F467]"
                />
                Mark as full tank (for exact full-tank-to-full-tank mileage calculation)
              </label>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-3 border-t border-[#ECEAE2] pt-4 dark:border-[#262B27]">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" isLoading={isBusy}>
            <Play className="h-4 w-4" /> Start Ride Now
          </Button>
        </div>
      </form>
    </Modal>
  );
}
