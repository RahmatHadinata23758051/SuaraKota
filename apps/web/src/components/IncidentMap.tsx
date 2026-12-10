import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef, useState } from "react";

export interface MapMarkerItem {
  public_ref: string;
  title: string;
  lat: number;
  lng: number;
  status: string;
}

export interface SpatialDensityCellItem {
  min_lat: number;
  min_lng: number;
  max_lat: number;
  max_lng: number;
  center_lat: number;
  center_lng: number;
  incident_count: number;
  open_count: number;
  resolved_count: number;
}

interface IncidentMapProps {
  centerLat: number;
  centerLng: number;
  markers?: MapMarkerItem[];
  densityCells?: SpatialDensityCellItem[];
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

function markerColorForStatus(status: string): string {
  switch (status) {
    case "resolved":
      return "#15805d";
    case "in_progress":
      return "#6853a0";
    case "verified":
      return "#277c9a";
    default:
      return "#2563eb";
  }
}

function densityStyleForCount(count: number): {
  bg: string;
  border: string;
  fg: string;
  sizePx: number;
} {
  if (count >= 100) {
    return {
      bg: "rgba(217, 119, 6, 0.85)",
      border: "#92400e",
      fg: "#ffffff",
      sizePx: 46,
    };
  }
  if (count >= 25) {
    return {
      bg: "rgba(29, 78, 216, 0.85)",
      border: "#1e3a8a",
      fg: "#ffffff",
      sizePx: 38,
    };
  }
  if (count >= 5) {
    return {
      bg: "rgba(59, 130, 246, 0.82)",
      border: "#2563eb",
      fg: "#ffffff",
      sizePx: 32,
    };
  }
  return {
    bg: "rgba(147, 197, 253, 0.88)",
    border: "#2563eb",
    fg: "#0f172a",
    sizePx: 26,
  };
}

export function IncidentMap({
  centerLat,
  centerLng,
  markers = [],
  densityCells = [],
  pickerMode = false,
  onSelectCoordinates,
  onSelectMarker,
  ariaLabel = "Peta lokasi insiden",
}: IncidentMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerObjsRef = useRef<maplibregl.Marker[]>([]);
  const densityObjsRef = useRef<maplibregl.Marker[]>([]);
  const pickMarkerRef = useRef<maplibregl.Marker | null>(null);
  const webglReady = useMemo(() => isWebGlSupported(), []);
  const [mapState, setMapState] = useState<"loading" | "ready" | "unavailable">("loading");

  useEffect(() => {
    if (!webglReady || !containerRef.current) return;
    setMapState("loading");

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
      zoom: pickerMode ? 16 : densityCells.length > 0 ? 12 : 13,
    });

    map.addControl(new maplibregl.NavigationControl(), "top-right");
    let sourceFailed = false;
    map.on("error", () => {
      sourceFailed = true;
      setMapState("unavailable");
    });
    map.on("idle", () => {
      if (!sourceFailed && map.areTilesLoaded()) setMapState("ready");
    });
    const loadingTimeout = window.setTimeout(() => {
      setMapState(current => current === "loading" ? "unavailable" : current);
    }, 12000);

    if (pickerMode) {
      const pin = new maplibregl.Marker({ draggable: true, color: "#2563eb" })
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
      window.clearTimeout(loadingTimeout);
      markerObjsRef.current.forEach((m) => m.remove());
      markerObjsRef.current = [];
      densityObjsRef.current.forEach((m) => m.remove());
      densityObjsRef.current = [];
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
    densityObjsRef.current.forEach((m) => m.remove());
    densityObjsRef.current = densityCells.map((cell) => {
      const style = densityStyleForCount(cell.incident_count);
      const el = document.createElement("button");
      el.type = "button";
      el.textContent = String(cell.incident_count);
      el.setAttribute(
        "aria-label",
        `Wilayah (${cell.center_lat.toFixed(4)}, ${cell.center_lng.toFixed(4)}): ${cell.incident_count} insiden`
      );
      el.style.width = `${style.sizePx}px`;
      el.style.height = `${style.sizePx}px`;
      el.style.borderRadius = "9999px";
      el.style.backgroundColor = style.bg;
      el.style.border = `2px solid ${style.border}`;
      el.style.color = style.fg;
      el.style.fontSize = "11px";
      el.style.fontWeight = "700";
      el.style.fontFamily = "ui-monospace, monospace";
      el.style.display = "flex";
      el.style.alignItems = "center";
      el.style.justifyContent = "center";
      el.style.cursor = "pointer";
      el.style.boxShadow = "0 2px 6px rgba(15, 23, 42, 0.25)";

      const popup = new maplibregl.Popup({ offset: 12 }).setText(
        `Wilayah (${cell.center_lat.toFixed(4)}, ${cell.center_lng.toFixed(4)}) — Total: ${cell.incident_count} | Aktif: ${cell.open_count} | Selesai: ${cell.resolved_count}`
      );
      return new maplibregl.Marker({ element: el })
        .setLngLat([cell.center_lng, cell.center_lat])
        .setPopup(popup)
        .addTo(map);
    });
  }, [densityCells]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    markerObjsRef.current.forEach((m) => m.remove());
    markerObjsRef.current = markers.map((item) => {
      const m = new maplibregl.Marker({ color: markerColorForStatus(item.status) })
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
      <div className="sk-map-stage" data-map-state={mapState}>
      <div
        ref={containerRef}
        role="region"
        aria-label={ariaLabel}
        aria-busy={mapState === "loading"}
        inert={mapState !== "ready"}
        className="h-72 w-full rounded-lg border border-[var(--sk-border)]"
      />
      {mapState !== "ready" && <div className="sk-map-state" role="status">
        <strong>{mapState === "loading" ? "Memuat peta…" : "Peta dasar belum tersedia"}</strong>
        <p>{mapState === "loading" ? "Menunggu data lokasi dari penyedia peta." : pickerMode ? "Gunakan input lintang dan bujur di bawah untuk menentukan lokasi. Muat ulang halaman untuk mencoba peta kembali." : "Gunakan daftar atau tabel untuk menelusuri lokasi dan rincian insiden. Muat ulang halaman untuk mencoba peta kembali."}</p>
      </div>}
      </div>
      <p className="text-xs text-[var(--sk-ink-muted)]">
        {mapState !== "ready"
          ? pickerMode ? "Tentukan lokasi melalui input lintang dan bujur di bawah." : "Rincian lokasi tetap tersedia pada daftar atau tabel insiden."
          : pickerMode
          ? "Klik peta atau seret pin untuk menyesuaikan koordinat titik masalah."
          : densityCells.length > 0
            ? "Klik lingkaran sebaran untuk melihat rincian total, aktif, dan selesai per wilayah grid. Peta dasar: © OpenStreetMap contributors."
            : "Peta dasar: © OpenStreetMap contributors."}
      </p>
    </div>
  );
}
