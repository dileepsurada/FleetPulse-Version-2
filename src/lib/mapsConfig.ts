import { useEffect, useState } from 'react';

const PLACEHOLDER_KEYS = new Set(['MY_GOOGLE_MAPS_API_KEY', 'YOUR_API_KEY', 'REPLACE_ME']);

function normalizeMapsKey(raw: string | undefined | null): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || PLACEHOLDER_KEYS.has(trimmed)) {
    return '';
  }
  return trimmed;
}

// Canonical Vite literal so static replacement works reliably in dev and production builds.
const BUILD_TIME_KEY = normalizeMapsKey(import.meta.env.VITE_GOOGLE_MAPS_API_KEY);

let cachedRuntimeKey: string | null = BUILD_TIME_KEY || null;
let inflightPromise: Promise<string> | null = null;

async function fetchRuntimeMapsKey(): Promise<string> {
  if (cachedRuntimeKey !== null) {
    return cachedRuntimeKey;
  }
  if (!inflightPromise) {
    inflightPromise = (async () => {
      try {
        const res = await fetch('/runtime-config.json', {
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
          cachedRuntimeKey = '';
          return '';
        }
        const contentType = res.headers.get('content-type') ?? '';
        if (!contentType.includes('application/json')) {
          cachedRuntimeKey = '';
          return '';
        }
        const data = (await res.json()) as { googleMapsApiKey?: string };
        const key = normalizeMapsKey(data.googleMapsApiKey);
        cachedRuntimeKey = key;
        return key;
      } catch {
        cachedRuntimeKey = '';
        return '';
      } finally {
        inflightPromise = null;
      }
    })();
  }
  return inflightPromise;
}

export function useGoogleMapsApiKey(): { apiKey: string; loading: boolean } {
  const [apiKey, setApiKey] = useState<string>(() => cachedRuntimeKey ?? '');
  const [loading, setLoading] = useState<boolean>(() => cachedRuntimeKey === null);

  useEffect(() => {
    if (cachedRuntimeKey !== null) {
      setApiKey(cachedRuntimeKey);
      setLoading(false);
      return;
    }
    let cancelled = false;
    void fetchRuntimeMapsKey().then((resolved) => {
      if (!cancelled) {
        setApiKey(resolved);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return { apiKey, loading };
}
