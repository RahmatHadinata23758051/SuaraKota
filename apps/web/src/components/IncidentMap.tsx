import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef } from "react";

export interface MapMarkerItem {
  public_ref: string;
  title: string;
  lat: number;
  lng: number;
  status: string;
}

interface IncidentMapProps {
  centerLat: number;
  centerLng: number;
  markers?: MapMarkerItem[];
  pickerMode?: boolean;
  onSelectCoordinates?: (lat: number, lng: number) => void;
  onSelectMarker?: (publicRef: string) => void;
  ariaLabel?: string;
}

function isWebGlSupported(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext("webgl") || canvas.getContext("experimental-webgl"))
    );
  } catch {
    return false;
  }
}

export function IncidentMap({
  centerLat,
  centerLng,
  markers = [],
  pickerMode = false,
  onSelectCoordinates,
  onSelectMarker,
  ariaLabel = "Peta lokasi insiden",
}: IncidentMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerObjsRef = useRef<maplibregl.Marker[]>([]);
  const pickMarkerRef = useRef<maplibregl.Marker | null>(null);
  const webglReady = useMemo(() => isWebGlSupported(), []);

  useEffect(() => {
    if (!webglReady || !containerRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: {
        version: 8,
        sources: {
          osm: {
            type: "raster",
            tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
            tileSize: 256,
            attribution: "© OpenStreetMap contributors",
          },
        },
        layers: [
          {
            id: "osm-tiles",
            type: "raster",
            source: "osm",
          },
        ],
      },
      center: [centerLng, centerLat],
      zoom: pickerMode ? 16 : 13,
    });

    map.addControl(new maplibregl.NavigationControl(), "top-right");

    if (pickerMode) {
      const pin = new maplibregl.Marker({ draggable: true, color: "#0f4c5c" })
        .setLngLat([centerLng, centerLat])
        .addTo(map);
      pin.on("dragend", () => {
        const pos = pin.getLngLat();
        onSelectCoordinates?.(Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6)));
      });
      pickMarkerRef.current = pin;

      map.on("click", (ev: maplibregl.MapMouseEvent) => {
        pin.setLngLat(ev.lngLat);
        onSelectCoordinates?.(
          Number(ev.lngLat.lat.toFixed(6)),
          Number(ev.lngLat.lng.toFixed(6))
        );
      });
    }

    mapRef.current = map;

    return () => {
      markerObjsRef.current.forEach((m) => m.remove());
      markerObjsRef.current = [];
      pickMarkerRef.current?.remove();
      pickMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, [webglReady, pickerMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setCenter([centerLng, centerLat]);
    if (pickerMode && pickMarkerRef.current) {
      pickMarkerRef.current.setLngLat([centerLng, centerLat]);
    }
  }, [centerLat, centerLng, pickerMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    markerObjsRef.current.forEach((m) => m.remove());
    markerObjsRef.current = markers.map((item) => {
      const m = new maplibregl.Marker({ color: "#b45309" })
        .setLngLat([item.lng, item.lat])
        .setPopup(new maplibregl.Popup({ offset: 18 }).setText(`${item.public_ref} — ${item.title}`))
        .addTo(map);
      m.getElement().addEventListener("click", () => {
        onSelectMarker?.(item.public_ref);
      });
      return m;
    });
  }, [markers, onSelectMarker]);

  if (!webglReady) {
    return (
      <div
        role="region"
        aria-label={ariaLabel}
        className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface-muted)] p-4 text-sm text-[var(--sk-ink-muted)]"
      >
        Peta interaktif tidak tersedia pada peramban ini (WebGL nonaktif). Gunakan daftar teks
        dan input koordinat di bawah ini untuk menavigasi atau menentukan titik lokasi.
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <div
        ref={containerRef}
        role="region"
        aria-label={ariaLabel}
        className="h-72 w-full rounded-lg border border-[var(--sk-border)]"
      />
      <p className="text-xs text-[var(--sk-ink-muted)]">
        {pickerMode
          ? "Klik peta atau seret pin untuk menyesuaikan koordinat titik masalah."
          : "Peta dasar: © OpenStreetMap contributors."}
      </p>
    </div>
  );
}
