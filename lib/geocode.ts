export interface GeocodeRequestBody {
  query?: string;
  street?: string;
  number?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  cep?: string;
}

export interface GeocodeResult {
  lat: number;
  lng: number;
  displayName: string;
  precision: 'exact' | 'street' | 'neighborhood' | 'city' | 'cep';
  provider: string;
}

const geocodeCache = new Map<string, GeocodeResult | null>();
let lastNominatimCall = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeCep(raw?: string): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  return digits.length === 8 ? digits : '';
}

async function fetchViaCep(cep: string): Promise<{
  logradouro?: string;
  bairro?: string;
  localidade?: string;
  uf?: string;
} | null> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(`https://viacep.com.br/ws/${cep}/json/`, {
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      erro?: boolean;
      logradouro?: string;
      bairro?: string;
      localidade?: string;
      uf?: string;
    };
    if (data.erro) return null;
    return data;
  } catch {
    return null;
  }
}

async function queryPhoton(
  q: string,
  precision: GeocodeResult['precision'],
): Promise<GeocodeResult | null> {
  try {
    const url = new URL('https://photon.komoot.io/api/');
    url.searchParams.set('q', q);
    url.searchParams.set('limit', '1');
    url.searchParams.set('lat', '-15.79');
    url.searchParams.set('lon', '-47.88');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(url.toString(), {
      headers: {
        'User-Agent': 'RotaCertaRouteOptimizer/1.0',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return null;

    const data = (await res.json()) as {
      features?: Array<{
        geometry?: { coordinates?: [number, number] };
        properties?: {
          name?: string;
          street?: string;
          housenumber?: string;
          city?: string;
          state?: string;
          country?: string;
        };
      }>;
    };

    const feature = data.features?.[0];
    const coords = feature?.geometry?.coordinates;
    if (!coords || coords.length < 2) return null;

    const props = feature?.properties ?? {};
    const parts = [
      props.street
        ? props.housenumber
          ? `${props.street}, ${props.housenumber}`
          : props.street
        : props.name,
      props.city,
      props.state,
      props.country,
    ].filter(Boolean);

    return {
      lat: coords[1],
      lng: coords[0],
      displayName: parts.join(' - ') || q,
      precision,
      provider: 'photon',
    };
  } catch {
    return null;
  }
}

async function queryNominatim(
  q: string,
  precision: GeocodeResult['precision'],
): Promise<GeocodeResult | null> {
  try {
    const now = Date.now();
    const waitMs = Math.max(0, 1050 - (now - lastNominatimCall));
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    lastNominatimCall = Date.now();

    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.searchParams.set('q', q);
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('limit', '1');
    url.searchParams.set('addressdetails', '1');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(url.toString(), {
      headers: {
        'User-Agent': 'RotaCertaRouteOptimizer/1.0 (route-optimization-tool)',
        'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return null;

    const items = (await res.json()) as Array<{
      lat?: string;
      lon?: string;
      display_name?: string;
    }>;

    const first = items?.[0];
    if (!first?.lat || !first?.lon) return null;

    return {
      lat: Number.parseFloat(first.lat),
      lng: Number.parseFloat(first.lon),
      displayName: first.display_name || q,
      precision,
      provider: 'nominatim',
    };
  } catch {
    return null;
  }
}

export async function geocodeAddress(
  body: GeocodeRequestBody,
): Promise<GeocodeResult | null> {
  const cleanCep = normalizeCep(body.cep);
  let street = (body.street || '').trim();
  const number = (body.number || '').trim();
  let neighborhood = (body.neighborhood || '').trim();
  let city = (body.city || '').trim();
  let state = (body.state || '').trim();
  const rawQuery = (body.query || '').trim();

  const cacheKey = JSON.stringify({
    rawQuery,
    street,
    number,
    neighborhood,
    city,
    state,
    cleanCep,
  }).toLowerCase();

  if (geocodeCache.has(cacheKey)) {
    return geocodeCache.get(cacheKey) ?? null;
  }

  if (cleanCep && (!street || !city || !state)) {
    const viaCep = await fetchViaCep(cleanCep);
    if (viaCep) {
      if (!street && viaCep.logradouro) street = viaCep.logradouro;
      if (!neighborhood && viaCep.bairro) neighborhood = viaCep.bairro;
      if (!city && viaCep.localidade) city = viaCep.localidade;
      if (!state && viaCep.uf) state = viaCep.uf;
    }
  }

  const attempts: Array<{ q: string; precision: GeocodeResult['precision'] }> = [];

  if (street) {
    const streetWithNumber = number ? `${street}, ${number}` : street;
    const fullParts = [
      streetWithNumber,
      neighborhood,
      city,
      state,
      cleanCep,
      'Brasil',
    ].filter(Boolean);
    attempts.push({
      q: fullParts.join(', '),
      precision: number ? 'exact' : 'street',
    });

    const coreParts = [streetWithNumber, city, state, 'Brasil'].filter(Boolean);
    const coreStr = coreParts.join(', ');
    if (coreStr !== fullParts.join(', ')) {
      attempts.push({ q: coreStr, precision: number ? 'exact' : 'street' });
    }

    if (number) {
      const streetOnly = [street, city, state, 'Brasil'].filter(Boolean).join(', ');
      attempts.push({ q: streetOnly, precision: 'street' });
    }
  }

  if (rawQuery) {
    const hasBrazil = /brasil|brazil/i.test(rawQuery);
    attempts.push({
      q: hasBrazil ? rawQuery : `${rawQuery}, Brasil`,
      precision: 'exact',
    });
  }

  if (cleanCep) {
    attempts.push({
      q: [cleanCep, city, state, 'Brasil'].filter(Boolean).join(', '),
      precision: 'cep',
    });
  }

  if (neighborhood && city) {
    attempts.push({
      q: [neighborhood, city, state, 'Brasil'].filter(Boolean).join(', '),
      precision: 'neighborhood',
    });
  }

  const seen = new Set<string>();
  const uniqueAttempts = attempts.filter((a) => {
    const k = a.q.toLowerCase();
    if (!a.q || seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  for (const attempt of uniqueAttempts.slice(0, 2)) {
    const photonRes = await queryPhoton(attempt.q, attempt.precision);
    if (photonRes) {
      geocodeCache.set(cacheKey, photonRes);
      return photonRes;
    }
  }

  for (const attempt of uniqueAttempts.slice(0, 3)) {
    const nomRes = await queryNominatim(attempt.q, attempt.precision);
    if (nomRes) {
      geocodeCache.set(cacheKey, nomRes);
      return nomRes;
    }
  }

  geocodeCache.set(cacheKey, null);
  return null;
}
