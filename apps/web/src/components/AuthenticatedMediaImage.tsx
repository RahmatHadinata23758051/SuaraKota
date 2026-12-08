import { ImageOff } from "lucide-react";
import { useEffect, useState } from "react";
import { getAccessToken, refreshAccessToken } from "../lib/auth";

export interface AuthenticatedMediaImageProps {
  mediaId: string;
  alt: string;
  className?: string;
  onImageLoad?: (dims: { naturalWidth: number; naturalHeight: number }) => void;
}

export function AuthenticatedMediaImage({
  mediaId,
  alt,
  className = "h-auto w-full object-contain",
  onImageLoad,
}: AuthenticatedMediaImageProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let localUrl: string | null = null;
    setLoading(true);
    setErrorMsg(null);
    setObjectUrl(null);

    async function fetchMedia() {
      try {
        const headers = new Headers();
        let token = getAccessToken();
        if (!token) {
          token = await refreshAccessToken();
        }
        if (token) {
          headers.set("Authorization", `Bearer ${token}`);
        }
        const res = await fetch(`/api/v1/media/${encodeURIComponent(mediaId)}`, {
          method: "GET",
          credentials: "include",
          headers,
        });
        if (!res.ok) {
          throw new Error(
            res.status === 404 || res.status === 403
              ? "Media privat tidak tersedia untuk sesi ini."
              : `Gagal memuat foto (HTTP ${res.status}).`
          );
        }
        const blob = await res.blob();
        if (!active) return;
        localUrl = URL.createObjectURL(blob);
        setObjectUrl(localUrl);
      } catch (err) {
        if (!active) return;
        setErrorMsg(err instanceof Error ? err.message : "Gagal memuat gambar.");
      } finally {
        if (active) setLoading(false);
      }
    }

    void fetchMedia();

    return () => {
      active = false;
      if (localUrl) {
        URL.revokeObjectURL(localUrl);
      }
    };
  }, [mediaId]);

  if (loading) {
    return (
      <div
        role="status"
        aria-label="Memuat pratinjau foto"
        className="flex min-h-[160px] w-full items-center justify-center rounded-md bg-[var(--sk-surface-muted)] text-xs text-[var(--sk-ink-muted)]"
      >
        Memuat foto bukti…
      </div>
    );
  }

  if (errorMsg || !objectUrl) {
    return (
      <div className="flex min-h-[140px] w-full flex-col items-center justify-center gap-1.5 rounded-md border border-dashed border-[var(--sk-border-strong)] bg-[var(--sk-surface-muted)] p-4 text-center text-xs text-[var(--sk-ink-muted)]">
        <ImageOff className="h-5 w-5 text-slate-400" aria-hidden="true" />
        <span>{errorMsg ?? "Foto tidak dapat ditampilkan."}</span>
      </div>
    );
  }

  return (
    <img
      src={objectUrl}
      alt={alt}
      className={className}
      onLoad={(e) => {
        const target = e.currentTarget;
        if (onImageLoad && target.naturalWidth > 0 && target.naturalHeight > 0) {
          onImageLoad({
            naturalWidth: target.naturalWidth,
            naturalHeight: target.naturalHeight,
          });
        }
      }}
    />
  );
}
