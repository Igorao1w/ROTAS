import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { Maximize2 } from 'lucide-react';
import type { ClientStop, OriginPoint } from '../types/client';
import { getGoogleMapsSearchUrl } from '../utils/mapsLinks';

interface RouteMapProps {
  clients: ClientStop[];
  selectedClientId: string | null;
  onSelectClient: (id: string) => void;
  origin: OriginPoint;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function RouteMap({
  clients,
  selectedClientId,
  onSelectClient,
  origin,
}: RouteMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const markersMapRef = useRef<Map<string, L.Marker>>(new Map());
  const prevCoordsHashRef = useRef<string>('');

  // Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [-23.5505, -46.6333],
      zoom: 12,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap',
      maxZoom: 19,
    }).addTo(map);

    const layerGroup = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = layerGroup;

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  const fitRouteBounds = () => {
    const map = mapRef.current;
    if (!map) return;

    const coords: [number, number][] = [];
    if (origin.type !== 'first-client' && origin.lat !== null && origin.lng !== null) {
      coords.push([origin.lat, origin.lng]);
    }
    clients.forEach((c) => {
      if (c.lat !== null && c.lng !== null) {
        coords.push([c.lat, c.lng]);
      }
    });

    if (coords.length === 0) return;
    if (coords.length === 1) {
      map.setView(coords[0], 15, { animate: true });
      return;
    }

    const bounds = L.latLngBounds(coords);
    map.fitBounds(bounds, { padding: [42, 42], maxZoom: 15, animate: true });
  };

  // Update markers & polyline when clients, selection, or origin change
  useEffect(() => {
    const map = mapRef.current;
    const layerGroup = layerGroupRef.current;
    if (!map || !layerGroup) return;

    layerGroup.clearLayers();
    markersMapRef.current.clear();

    const locatedClients = clients
      .map((client, idx) => ({ client, order: idx + 1 }))
      .filter((item) => item.client.lat !== null && item.client.lng !== null);

    const pathCoords: [number, number][] = [];

    // Draw custom origin / GPS pin if configured
    if (origin.type !== 'first-client' && origin.lat !== null && origin.lng !== null) {
      pathCoords.push([origin.lat, origin.lng]);
      const originIcon = L.divIcon({
        className: 'rotacerta-marker-wrapper',
        html: `<div style="width:28px;height:28px;border-radius:9999px;background:#0f172a;color:#ffffff;border:2px solid #ffffff;box-shadow:0 2px 8px rgba(15,23,42,0.35);display:flex;align-items:center;justify-content:center;font-family:'JetBrains Mono',monospace;font-size:11px;font-weight:700;">P</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });

      L.marker([origin.lat, origin.lng], { icon: originIcon })
        .bindPopup(
          `<div style="min-width:180px;">
            <div style="font-weight:700;font-size:13px;color:#0f172a;">Ponto de Partida</div>
            <div style="font-size:12px;color:#475569;margin-top:2px;">${escapeHtml(origin.label)}</div>
          </div>`,
        )
        .addTo(layerGroup);
    }

    locatedClients.forEach(({ client }) => {
      if (client.lat !== null && client.lng !== null) {
        pathCoords.push([client.lat, client.lng]);
      }
    });

    // Draw route polyline connecting stops in exact order
    if (pathCoords.length >= 2) {
      L.polyline(pathCoords, {
        color: '#1d4ed8',
        weight: 3.5,
        opacity: 0.78,
        dashArray: '7, 6',
      }).addTo(layerGroup);
    }

    // Draw numbered client markers
    locatedClients.forEach(({ client, order }) => {
      if (client.lat === null || client.lng === null) return;

      const isSelected = client.id === selectedClientId;
      const bgColor = client.visited
        ? '#059669'
        : isSelected
          ? '#0f172a'
          : '#1d4ed8';
      const size = isSelected ? 34 : 28;
      const fontSize = order >= 100 ? 10 : 12;

      const icon = L.divIcon({
        className: 'rotacerta-marker-wrapper',
        html: `<div style="width:${size}px;height:${size}px;border-radius:9999px;background:${bgColor};color:#ffffff;border:2.5px solid #ffffff;box-shadow:0 3px 10px rgba(15,23,42,0.3);display:flex;align-items:center;justify-content:center;font-family:'JetBrains Mono',monospace;font-size:${fontSize}px;font-weight:700;transition:transform 150ms ease;">${order}</div>`,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
      });

      const mapsUrl = getGoogleMapsSearchUrl(client);
      const distInfo =
        client.distanceFromPrevKm !== null
          ? `<div style="font-size:11px;color:#64748b;margin-top:4px;font-family:'JetBrains Mono',monospace;">+${client.distanceFromPrevKm.toFixed(1).replace('.', ',')} km da parada anterior</div>`
          : `<div style="font-size:11px;color:#64748b;margin-top:4px;">Primeira parada da rota</div>`;

      const popupHtml = `
        <div style="min-width:210px;max-width:260px;">
          <div style="font-size:11px;font-weight:600;color:#1d4ed8;font-family:'JetBrains Mono',monospace;">PARADA ${String(order).padStart(2, '0')}</div>
          <div style="font-weight:700;font-size:14px;color:#0f172a;margin-top:2px;">${escapeHtml(client.name)}</div>
          <div style="font-size:12px;color:#475569;margin-top:4px;line-height:1.4;">${escapeHtml(client.fullAddress)}</div>
          ${distInfo}
          <a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:6px;margin-top:10px;padding:6px 10px;border-radius:6px;background:#1d4ed8;color:#ffffff;font-size:12px;font-weight:600;text-decoration:none;">
            Abrir no Google Maps ↗
          </a>
        </div>
      `;

      const marker = L.marker([client.lat, client.lng], {
        icon,
        zIndexOffset: isSelected ? 1000 : order,
      })
        .bindPopup(popupHtml)
        .addTo(layerGroup);

      marker.on('click', () => {
        onSelectClient(client.id);
      });

      markersMapRef.current.set(client.id, marker);
    });

    // Auto-fit bounds only when the coordinate set changes
    const coordsHash = pathCoords.map(([la, ln]) => `${la.toFixed(5)},${ln.toFixed(5)}`).join('|');
    if (coordsHash && coordsHash !== prevCoordsHashRef.current) {
      prevCoordsHashRef.current = coordsHash;
      fitRouteBounds();
    }
  }, [clients, selectedClientId, origin]);

  // Pan and open popup when user clicks a client card in the list
  useEffect(() => {
    if (!selectedClientId || !mapRef.current) return;
    const marker = markersMapRef.current.get(selectedClientId);
    if (marker) {
      mapRef.current.panTo(marker.getLatLng(), { animate: true });
      marker.openPopup();
    }
  }, [selectedClientId]);

  const locatedCount = clients.filter((c) => c.lat !== null && c.lng !== null).length;

  return (
    <div className="relative h-full min-h-[460px] w-full overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div ref={containerRef} className="h-full min-h-[460px] w-full" />

      <div className="pointer-events-none absolute inset-x-3 top-3 z-[400] flex items-center justify-between gap-2">
        <div className="pointer-events-auto rounded-lg border border-slate-200 bg-white/95 px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm backdrop-blur">
          <span className="font-mono font-semibold text-slate-900">{locatedCount}</span>
          <span> de </span>
          <span className="font-mono font-semibold text-slate-900">{clients.length}</span>
          <span> no mapa</span>
        </div>

        {locatedCount > 0 && (
          <button
            type="button"
            onClick={fitRouteBounds}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white/95 px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm backdrop-blur transition-colors hover:bg-slate-50 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            <span>Ajustar zoom</span>
          </button>
        )}
      </div>

      {locatedCount === 0 && (
        <div className="pointer-events-none absolute inset-0 z-[400] flex items-center justify-center bg-slate-50/85 p-6 text-center">
          <div className="max-w-xs">
            <p className="text-sm font-semibold text-slate-900">
              Nenhum endereço localizado no mapa ainda
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Importe sua planilha .xlsx ou adicione clientes para visualizar as paradas numeradas e o traçado da rota.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
