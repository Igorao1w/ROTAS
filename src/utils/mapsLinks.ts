import type { ClientStop } from '../types/client';

/**
 * Generates a Google Maps search URL that opens the exact location pin/address.
 */
export function getGoogleMapsSearchUrl(client: Pick<ClientStop, 'fullAddress' | 'lat' | 'lng'>): string {
  const query = client.fullAddress.trim()
    ? client.fullAddress.trim()
    : client.lat !== null && client.lng !== null
      ? `${client.lat},${client.lng}`
      : '';

  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

/**
 * Generates a Google Maps turn-by-turn directions URL to the client's address.
 */
export function getGoogleMapsDirectionsUrl(client: Pick<ClientStop, 'fullAddress' | 'lat' | 'lng'>): string {
  const destination = client.fullAddress.trim()
    ? client.fullAddress.trim()
    : client.lat !== null && client.lng !== null
      ? `${client.lat},${client.lng}`
      : '';

  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}&travelmode=driving`;
}

export interface MultiStopBatch {
  label: string;
  url: string;
  startOrder: number;
  endOrder: number;
}

/**
 * Google Maps supports up to 10 points per directions URL (1 origin + 8 waypoints + 1 destination).
 * Splits long routes into chained sequential batches so every leg connects smoothly.
 */
export function getGoogleMapsMultiStopBatches(clients: ClientStop[]): MultiStopBatch[] {
  if (clients.length === 0) return [];
  if (clients.length === 1) {
    return [
      {
        label: 'Parada 1',
        url: getGoogleMapsDirectionsUrl(clients[0]),
        startOrder: 1,
        endOrder: 1,
      },
    ];
  }

  const batches: MultiStopBatch[] = [];
  const maxStopsPerUrl = 10;
  let idx = 0;

  while (idx < clients.length) {
    // Overlap by 1 stop with previous batch when splitting so routes chain continuously
    const startIdx = idx === 0 ? 0 : idx - 1;
    const endIdx = Math.min(startIdx + maxStopsPerUrl, clients.length);
    const slice = clients.slice(startIdx, endIdx);

    const toParam = (c: ClientStop) =>
      c.fullAddress.trim() || (c.lat !== null && c.lng !== null ? `${c.lat},${c.lng}` : c.name);

    const origin = encodeURIComponent(toParam(slice[0]));
    const destination = encodeURIComponent(toParam(slice[slice.length - 1]));
    const waypoints = slice
      .slice(1, -1)
      .map((c) => encodeURIComponent(toParam(c)))
      .join('|');

    const url = waypoints
      ? `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${destination}&waypoints=${waypoints}&travelmode=driving`
      : `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${destination}&travelmode=driving`;

    batches.push({
      label: `Paradas ${startIdx + 1} a ${endIdx}`,
      url,
      startOrder: startIdx + 1,
      endOrder: endIdx,
    });

    if (endIdx >= clients.length) break;
    idx = endIdx;
  }

  return batches;
}

export function formatRouteForClipboard(clients: ClientStop[]): string {
  const lines = clients.map((client, index) => {
    const order = String(index + 1).padStart(2, '0');
    const dist =
      client.distanceFromPrevKm !== null
        ? ` (+${client.distanceFromPrevKm.toFixed(1).replace('.', ',')} km)`
        : ' (Início)';
    const mapsUrl = getGoogleMapsSearchUrl(client);
    const status = client.visited ? ' [Concluído]' : '';
    return `${order}. ${client.name}${status}${dist}\n    Endereço: ${client.fullAddress}\n    Maps: ${mapsUrl}`;
  });

  return `Rota Otimizada (${clients.length} clientes)\n\n${lines.join('\n\n')}`;
}
