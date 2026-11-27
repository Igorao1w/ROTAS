import { useEffect, useMemo, useRef, useState } from 'react';
import type * as XLSX from 'xlsx';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Compass,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  LocateFixed,
  MapPin,
  Navigation,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { AddClientModal } from './components/AddClientModal';
import { ColumnMapperModal } from './components/ColumnMapperModal';
import { RouteMap } from './components/RouteMap';
import type {
  ClientStop,
  ColumnMapping,
  OptimizationMode,
  OriginPoint,
  ParsedWorkbookPreview,
} from './types/client';
import {
  downloadTemplateXlsx,
  exportOptimizedXlsx,
  mapRowsToClients,
  parseExcelFile,
  readSheetFromWorkbook,
} from './utils/excelParser';
import {
  formatRouteForClipboard,
  getGoogleMapsDirectionsUrl,
  getGoogleMapsMultiStopBatches,
  getGoogleMapsSearchUrl,
} from './utils/mapsLinks';
import { optimizeClientRoute, recalculateSegmentMetrics } from './utils/routeOptimizer';
import { createSampleClients } from './utils/sampleClients';

const STORAGE_KEY = 'rotacerta_route_state_v1';

interface GeocodeApiResponse {
  found: boolean;
  result: {
    lat: number;
    lng: number;
    displayName: string;
    precision: 'exact' | 'street' | 'neighborhood' | 'city' | 'cep';
    provider: string;
  } | null;
}

async function requestGeocode(payload: {
  query?: string;
  street?: string;
  number?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  cep?: string;
}): Promise<GeocodeApiResponse['result']> {
  try {
    const res = await fetch('/api/geocode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      const data = (await res.json()) as GeocodeApiResponse;
      return data.found ? data.result : null;
    }
  } catch {
    // Fall back to direct public geocoder below
  }

  try {
    const queryStr =
      payload.query?.trim() ||
      [payload.street, payload.number, payload.city, payload.state, 'Brasil']
        .filter(Boolean)
        .join(', ');
    if (!queryStr) return null;

    const url = new URL('https://photon.komoot.io/api/');
    url.searchParams.set('q', queryStr);
    url.searchParams.set('limit', '1');
    const photonRes = await fetch(url.toString());
    if (!photonRes.ok) return null;

    const data = (await photonRes.json()) as {
      features?: Array<{ geometry?: { coordinates?: [number, number] } }>;
    };
    const coords = data.features?.[0]?.geometry?.coordinates;
    if (!coords || coords.length < 2) return null;

    return {
      lat: coords[1],
      lng: coords[0],
      displayName: queryStr,
      precision: payload.number ? 'exact' : 'street',
      provider: 'photon-direct',
    };
  } catch {
    return null;
  }
}

export default function App() {
  const [clients, setClients] = useState<ClientStop[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (!saved) return [];
      const parsed = JSON.parse(saved) as { clients?: ClientStop[] };
      return Array.isArray(parsed.clients) ? parsed.clients : [];
    } catch {
      return [];
    }
  });

  const [optimizationMode, setOptimizationMode] = useState<OptimizationMode>('nearest-neighbor');
  const [origin, setOrigin] = useState<OriginPoint>({
    type: 'first-client',
    label: 'Primeiro cliente da lista',
    lat: null,
    lng: null,
  });

  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileView, setMobileView] = useState<'list' | 'map'>('list');

  // Excel import workflow state
  const [workbookRef, setWorkbookRef] = useState<XLSX.WorkBook | null>(null);
  const [workbookPreview, setWorkbookPreview] = useState<ParsedWorkbookPreview | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  // Add/Edit client modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingClient, setEditingClient] = useState<ClientStop | null>(null);

  // Custom origin address input state
  const [showOriginForm, setShowOriginForm] = useState(false);
  const [customOriginAddress, setCustomOriginAddress] = useState('');
  const [isLocatingOrigin, setIsLocatingOrigin] = useState(false);

  // Geocoding progress & feedback state
  const [isGeocoding, setIsGeocoding] = useState(false);
  const [geocodeProgress, setGeocodeProgress] = useState({ done: 0, total: 0 });
  const geocodeAbortRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [feedbackMessage, setFeedbackMessage] = useState<{
    type: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);
  const [copiedRoute, setCopiedRoute] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ clients }));
    } catch {
      // Ignore storage quota issues
    }
  }, [clients]);

  useEffect(() => {
    if (!feedbackMessage) return;
    const timer = setTimeout(() => setFeedbackMessage(null), 5000);
    return () => clearTimeout(timer);
  }, [feedbackMessage]);

  const showToast = (type: 'info' | 'success' | 'error', text: string) => {
    setFeedbackMessage({ type, text });
  };

  // Batch geocode pending clients and automatically optimize route
  const geocodeAndOptimize = async (
    initialList: ClientStop[],
    modeOverride?: OptimizationMode,
    originOverride?: OriginPoint,
  ) => {
    const activeMode = modeOverride ?? optimizationMode;
    const activeOrigin = originOverride ?? origin;
    const pendingIndices = initialList
      .map((c, idx) => (c.lat === null || c.lng === null ? idx : -1))
      .filter((idx) => idx !== -1);

    if (pendingIndices.length === 0) {
      const optimized = optimizeClientRoute(initialList, {
        mode: activeMode,
        origin: activeOrigin,
      });
      setClients(optimized);
      return;
    }

    geocodeAbortRef.current = false;
    setIsGeocoding(true);
    setGeocodeProgress({ done: 0, total: pendingIndices.length });

    const working = [...initialList];
    let locatedNow = 0;

    for (let step = 0; step < pendingIndices.length; step++) {
      if (geocodeAbortRef.current) break;

      const idx = pendingIndices[step];
      const target = working[idx];

      working[idx] = { ...target, geocodeStatus: 'geocoding' };
      setClients([...working]);

      const geo = await requestGeocode({
        query: target.fullAddress,
        street: target.street,
        number: target.number,
        neighborhood: target.neighborhood,
        city: target.city,
        state: target.state,
        cep: target.cep,
      });

      if (geo) {
        locatedNow++;
        working[idx] = {
          ...working[idx],
          lat: geo.lat,
          lng: geo.lng,
          geocodeStatus: 'located',
          geocodePrecision: geo.precision,
          geocodeDisplayName: geo.displayName,
        };
      } else {
        working[idx] = {
          ...working[idx],
          geocodeStatus: 'failed',
        };
      }

      setGeocodeProgress({ done: step + 1, total: pendingIndices.length });
      setClients([...working]);
    }

    setIsGeocoding(false);

    const optimized = optimizeClientRoute(working, {
      mode: activeMode,
      origin: activeOrigin,
    });
    setClients(optimized);

    if (locatedNow > 0) {
      showToast(
        'success',
        `${locatedNow} de ${pendingIndices.length} endereços localizados e rota ordenada por proximidade.`,
      );
    } else {
      showToast(
        'error',
        'Não foi possível localizar automaticamente os endereços. Confira cidade/CEP ou edite manualmente.',
      );
    }
  };

  const handleFileSelected = async (file: File) => {
    try {
      const { workbook, preview } = await parseExcelFile(file);
      if (preview.rows.length === 0) {
        showToast('error', 'A planilha selecionada está vazia.');
        return;
      }
      setWorkbookRef(workbook);
      setWorkbookPreview(preview);
    } catch {
      showToast('error', 'Não foi possível ler o arquivo. Envie um arquivo .xlsx, .xls ou .csv válido.');
    }
  };

  const handleChangeSheet = (sheetName: string) => {
    if (!workbookRef || !workbookPreview) return;
    const nextPreview = readSheetFromWorkbook(workbookRef, workbookPreview.fileName, sheetName);
    setWorkbookPreview(nextPreview);
  };

  const handleConfirmImport = async (mapping: ColumnMapping, mode: 'replace' | 'append') => {
    if (!workbookPreview) return;
    const imported = mapRowsToClients(workbookPreview.rows, mapping);
    setWorkbookPreview(null);
    setWorkbookRef(null);

    if (imported.length === 0) {
      showToast('error', 'Nenhuma linha com endereço válido foi encontrada.');
      return;
    }

    const nextList = mode === 'append' ? [...clients, ...imported] : imported;
    setClients(nextList);
    await geocodeAndOptimize(nextList);
  };

  const handleLoadSample = () => {
    const sample = createSampleClients();
    const optimized = optimizeClientRoute(sample, {
      mode: optimizationMode,
      origin,
    });
    setClients(optimized);
    setSelectedClientId(optimized[0]?.id ?? null);
    showToast('success', 'Rota de exemplo carregada e ordenada pelos endereços mais próximos.');
  };

  const handleReoptimize = (
    nextMode: OptimizationMode = optimizationMode,
    startClientId?: string | null,
    nextOrigin: OriginPoint = origin,
  ) => {
    const optimized = optimizeClientRoute(clients, {
      mode: nextMode,
      startClientId,
      origin: nextOrigin,
    });
    setClients(optimized);
    if (startClientId) {
      setSelectedClientId(startClientId);
    }
  };

  const handleUseGpsOrigin = () => {
    if (!navigator.geolocation) {
      showToast('error', 'Geolocalização não suportada neste navegador.');
      return;
    }

    setIsLocatingOrigin(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const nextOrigin: OriginPoint = {
          type: 'gps',
          label: 'Minha localização atual (GPS)',
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
        };
        setOrigin(nextOrigin);
        setIsLocatingOrigin(false);
        setShowOriginForm(false);
        handleReoptimize(optimizationMode, null, nextOrigin);
        showToast('success', 'Rota recalculada a partir da sua localização atual.');
      },
      () => {
        setIsLocatingOrigin(false);
        showToast('error', 'Permissão de localização negada ou indisponível.');
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const handleCustomOriginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customOriginAddress.trim()) return;
    setIsLocatingOrigin(true);
    const geo = await requestGeocode({ query: customOriginAddress.trim() });
    setIsLocatingOrigin(false);

    if (!geo) {
      showToast('error', 'Endereço de partida não encontrado. Informe rua, número e cidade.');
      return;
    }

    const nextOrigin: OriginPoint = {
      type: 'custom-address',
      label: customOriginAddress.trim(),
      lat: geo.lat,
      lng: geo.lng,
    };
    setOrigin(nextOrigin);
    setShowOriginForm(false);
    handleReoptimize(optimizationMode, null, nextOrigin);
    showToast('success', 'Ponto de partida definido e rota otimizada.');
  };

  const handleResetOriginToFirstClient = () => {
    const nextOrigin: OriginPoint = {
      type: 'first-client',
      label: 'Primeiro cliente da lista',
      lat: null,
      lng: null,
    };
    setOrigin(nextOrigin);
    handleReoptimize(optimizationMode, clients[0]?.id ?? null, nextOrigin);
  };

  const handleSaveClient = async (data: {
    id?: string;
    name: string;
    street: string;
    number: string;
    neighborhood: string;
    city: string;
    state: string;
    cep: string;
    phone: string;
    notes: string;
    fullAddress: string;
  }) => {
    setShowAddModal(false);
    setEditingClient(null);

    if (data.id) {
      const updated = clients.map((c) =>
        c.id === data.id
          ? {
              ...c,
              name: data.name,
              street: data.street,
              number: data.number,
              neighborhood: data.neighborhood,
              city: data.city,
              state: data.state,
              cep: data.cep,
              phone: data.phone,
              notes: data.notes,
              fullAddress: data.fullAddress,
              lat: null,
              lng: null,
              geocodeStatus: 'pending' as const,
            }
          : c,
      );
      await geocodeAndOptimize(updated);
    } else {
      const newClient: ClientStop = {
        id: `client-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: data.name,
        street: data.street,
        number: data.number,
        complement: '',
        neighborhood: data.neighborhood,
        city: data.city,
        state: data.state,
        cep: data.cep,
        phone: data.phone,
        notes: data.notes,
        fullAddress: data.fullAddress,
        lat: null,
        lng: null,
        geocodeStatus: 'pending',
        visited: false,
        distanceFromPrevKm: null,
        estimatedMinutesFromPrev: null,
      };
      const updated = [...clients, newClient];
      await geocodeAndOptimize(updated);
    }
  };

  const handleMoveStop = (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= clients.length) return;
    const copy = [...clients];
    const [moved] = copy.splice(index, 1);
    copy.splice(targetIndex, 0, moved);
    setClients(recalculateSegmentMetrics(copy, origin));
  };

  const handleToggleVisited = (id: string) => {
    setClients((prev) =>
      prev.map((c) => (c.id === id ? { ...c, visited: !c.visited } : c)),
    );
  };

  const handleDeleteClient = (id: string) => {
    const remaining = clients.filter((c) => c.id !== id);
    setClients(recalculateSegmentMetrics(remaining, origin));
    if (selectedClientId === id) {
      setSelectedClientId(null);
    }
  };

  const handleCopyRoute = async () => {
    const text = formatRouteForClipboard(clients);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedRoute(true);
      setTimeout(() => setCopiedRoute(false), 2500);
      showToast('success', 'Rota copiada para a área de transferência.');
    } catch {
      showToast('error', 'Não foi possível copiar automaticamente.');
    }
  };

  const handleRetryFailedGeocodes = async () => {
    const resetFailed = clients.map((c) =>
      c.geocodeStatus === 'failed' ? { ...c, geocodeStatus: 'pending' as const } : c,
    );
    await geocodeAndOptimize(resetFailed);
  };

  const filteredClients = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return clients;
    return clients.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.fullAddress.toLowerCase().includes(q) ||
        c.neighborhood.toLowerCase().includes(q) ||
        c.city.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q),
    );
  }, [clients, searchQuery]);

  const metrics = useMemo(() => {
    const totalDistanceKm = clients.reduce(
      (acc, c) => acc + (c.distanceFromPrevKm ?? 0),
      0,
    );
    const totalMinutes = clients.reduce(
      (acc, c) => acc + (c.estimatedMinutesFromPrev ?? 0),
      0,
    );
    const visitedCount = clients.filter((c) => c.visited).length;
    const failedCount = clients.filter((c) => c.geocodeStatus === 'failed').length;
    const locatedCount = clients.filter((c) => c.lat !== null && c.lng !== null).length;

    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    const formattedTime =
      totalMinutes === 0
        ? '0 min'
        : hours > 0
          ? `${hours}h ${String(mins).padStart(2, '0')}min`
          : `${mins} min`;

    return {
      totalDistanceKm,
      formattedTime,
      visitedCount,
      failedCount,
      locatedCount,
    };
  }, [clients]);

  const multiStopBatches = useMemo(
    () => getGoogleMapsMultiStopBatches(clients),
    [clients],
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx,.xls,.csv"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            void handleFileSelected(file);
            e.target.value = '';
          }
        }}
      />

      {/* Top Bar: 3-zone contract */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-4 py-3.5 sm:px-6">
          {/* Zone 1: Single-line brand wordmark */}
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            RotaCerta
          </a>

          {/* Zone 2: Clean single-line text links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <button
              type="button"
              onClick={downloadTemplateXlsx}
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Modelo .xlsx
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingClient(null);
                setShowAddModal(true);
              }}
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Adicionar Cliente
            </button>
            {clients.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => exportOptimizedXlsx(clients)}
                  className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Exportar .xlsx
                </button>
                <button
                  type="button"
                  onClick={() => {
                    geocodeAbortRef.current = true;
                    setIsGeocoding(false);
                    setClients([]);
                    setSelectedClientId(null);
                  }}
                  className="hover:text-red-700 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Limpar Lista
                </button>
              </>
            )}
          </nav>

          {/* Zone 3: 1 primary CTA */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Importar .xlsx</span>
            </button>
          </div>
        </div>
      </header>

      {/* Non-intrusive toast feedback */}
      {feedbackMessage && (
        <div className="mx-auto max-w-[1440px] px-4 pt-3 sm:px-6">
          <div
            className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-xs font-medium ${
              feedbackMessage.type === 'error'
                ? 'border-red-200 bg-red-50 text-red-900'
                : feedbackMessage.type === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-blue-200 bg-blue-50 text-blue-900'
            }`}
          >
            <span>{feedbackMessage.text}</span>
            <button
              type="button"
              onClick={() => setFeedbackMessage(null)}
              className="text-current opacity-70 hover:opacity-100 cursor-pointer"
            >
              Fechar
            </button>
          </div>
        </div>
      )}

      <main id="top" className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6">
        {clients.length === 0 ? (
          /* Empty State: Excel Dropzone + Clear Workflow */
          <section className="mx-auto max-w-4xl py-8">
            <div className="text-center">
              <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl [text-wrap:balance]">
                Ordene seus clientes pela rota mais próxima
              </h1>
              <p className="mx-auto mt-3 max-w-2xl text-base text-slate-600">
                Importe sua planilha <span className="font-mono font-medium text-slate-800">.xlsx</span> com os endereços dos clientes. O sistema localiza cada rua, ordena automaticamente da parada mais próxima para a seguinte e abre cada endereço direto no Google Maps.
              </p>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFile(true);
              }}
              onDragLeave={() => setIsDraggingFile(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingFile(false);
                const file = e.dataTransfer.files?.[0];
                if (file) void handleFileSelected(file);
              }}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className={`mt-8 flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-14 text-center transition-colors cursor-pointer ${
                isDraggingFile
                  ? 'border-blue-600 bg-blue-50/70'
                  : 'border-slate-300 bg-white hover:border-blue-500 hover:bg-slate-50/60'
              }`}
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
                <FileSpreadsheet className="h-6 w-6" />
              </div>
              <p className="mt-4 text-base font-semibold text-slate-900">
                Arraste sua planilha .xlsx aqui ou clique para selecionar
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Aceita arquivos .xlsx, .xls ou .csv com colunas de cliente, rua, número, bairro, cidade ou CEP
              </p>

              <div
                className="mt-6 flex flex-wrap items-center justify-center gap-3"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 whitespace-nowrap cursor-pointer"
                >
                  <Upload className="h-4 w-4" />
                  <span>Selecionar Planilha .xlsx</span>
                </button>
                <button
                  type="button"
                  onClick={handleLoadSample}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                >
                  <Compass className="h-4 w-4 text-slate-500" />
                  <span>Testar com Rota de Exemplo</span>
                </button>
                <button
                  type="button"
                  onClick={downloadTemplateXlsx}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 whitespace-nowrap cursor-pointer"
                >
                  <Download className="h-4 w-4 text-slate-500" />
                  <span>Baixar Modelo .xlsx</span>
                </button>
              </div>
            </div>

            <div className="mt-10 grid grid-cols-1 gap-6 border-t border-slate-200 pt-8 sm:grid-cols-3">
              <div>
                <p className="font-mono text-xs font-semibold text-blue-700">01. IMPORTAÇÃO INTELIGENTE</p>
                <h2 className="mt-1.5 text-sm font-bold text-slate-900">
                  Mapeia suas colunas automaticamente
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Não precisa reformatar sua tabela. Basta importar seu arquivo .xlsx e confirmar quais colunas são Nome, Rua, Cidade ou CEP.
                </p>
              </div>
              <div>
                <p className="font-mono text-xs font-semibold text-blue-700">02. SEQUÊNCIA POR PROXIMIDADE</p>
                <h2 className="mt-1.5 text-sm font-bold text-slate-900">
                  Cliente 1, depois a rua mais perto
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Calcula a distância real entre todos os endereços e ordena parada por parada para evitar idas e vindas desnecessárias.
                </p>
              </div>
              <div>
                <p className="font-mono text-xs font-semibold text-blue-700">03. GOOGLE MAPS EM UM CLIQUE</p>
                <h2 className="mt-1.5 text-sm font-bold text-slate-900">
                  Clique no endereço para navegar
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Cada cliente vira um link direto para a localização exata no Google Maps, além de permitir exportar a nova ordem em .xlsx.
                </p>
              </div>
            </div>
          </section>
        ) : (
          /* Populated Route Workspace */
          <div className="space-y-5">
            {/* 4-column summary strip */}
            <div className="grid grid-cols-2 divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0">
              <div className="px-5 py-3.5">
                <p className="text-xs font-medium text-slate-500">Clientes na Rota</p>
                <p className="mt-1 font-mono text-xl font-semibold text-slate-900">
                  {clients.length}
                </p>
              </div>
              <div className="px-5 py-3.5">
                <p className="text-xs font-medium text-slate-500">Distância Total Estimada</p>
                <p className="mt-1 font-mono text-xl font-semibold text-slate-900">
                  {metrics.totalDistanceKm.toFixed(1).replace('.', ',')} km
                </p>
              </div>
              <div className="px-5 py-3.5">
                <p className="text-xs font-medium text-slate-500">Tempo em Deslocamento</p>
                <p className="mt-1 font-mono text-xl font-semibold text-slate-900">
                  {metrics.formattedTime}
                </p>
              </div>
              <div className="px-5 py-3.5">
                <p className="text-xs font-medium text-slate-500">Visitas Concluídas</p>
                <p className="mt-1 font-mono text-xl font-semibold text-slate-900">
                  {metrics.visitedCount} / {clients.length}
                </p>
              </div>
            </div>

            {/* Geocoding active progress bar */}
            {isGeocoding && (
              <div className="rounded-xl border border-blue-200 bg-blue-50 px-5 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-blue-900">
                  <span>
                    Localizando endereços da planilha para calcular distâncias...{' '}
                    <span className="font-mono font-semibold">
                      {geocodeProgress.done} / {geocodeProgress.total}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      geocodeAbortRef.current = true;
                    }}
                    className="font-semibold underline hover:text-blue-700 cursor-pointer"
                  >
                    Interromper
                  </button>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-blue-200">
                  <div
                    className="h-full bg-blue-700 transition-all duration-200"
                    style={{
                      width: `${
                        geocodeProgress.total > 0
                          ? Math.round((geocodeProgress.done / geocodeProgress.total) * 100)
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}

            {/* Mobile view switcher */}
            <div className="flex items-center justify-between gap-2 lg:hidden">
              <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1">
                <button
                  type="button"
                  onClick={() => setMobileView('list')}
                  className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                    mobileView === 'list'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Lista Ordenada ({clients.length})
                </button>
                <button
                  type="button"
                  onClick={() => setMobileView('map')}
                  className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                    mobileView === 'map'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Mapa ({metrics.locatedCount})
                </button>
              </div>
            </div>

            {/* 2-Column Split Workspace */}
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
              {/* Left Column: Controls & Ordered Client List */}
              <div
                className={`space-y-4 lg:col-span-7 ${
                  mobileView === 'map' ? 'hidden lg:block' : 'block'
                }`}
              >
                {/* Workspace Controls Bar */}
                <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3.5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Buscar cliente, rua ou bairro..."
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
                      />
                    </div>

                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setOptimizationMode('nearest-neighbor');
                          handleReoptimize('nearest-neighbor');
                        }}
                        className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                          optimizationMode === 'nearest-neighbor'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Vizinho Mais Próximo
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOptimizationMode('two-opt');
                          handleReoptimize('two-opt');
                        }}
                        className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                          optimizationMode === 'two-opt'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Menor Distância (2-Opt)
                      </button>
                    </div>
                  </div>

                  {/* Origin selector + export actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-slate-500">Partida:</span>
                      <span className="font-semibold text-slate-800">{origin.label}</span>
                      <button
                        type="button"
                        disabled={isLocatingOrigin}
                        onClick={handleUseGpsOrigin}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                      >
                        <LocateFixed className="h-3.5 w-3.5 text-blue-700" />
                        <span>{isLocatingOrigin ? 'Buscando GPS...' : 'Meu GPS'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowOriginForm((prev) => !prev)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                      >
                        <MapPin className="h-3.5 w-3.5 text-slate-500" />
                        <span>Definir saída</span>
                      </button>
                      {origin.type !== 'first-client' && (
                        <button
                          type="button"
                          onClick={handleResetOriginToFirstClient}
                          className="text-slate-500 underline hover:text-slate-800 cursor-pointer"
                        >
                          Resetar
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleReoptimize()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Reotimizar</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleCopyRoute}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                      >
                        {copiedRoute ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span>{copiedRoute ? 'Copiado' : 'Copiar Lista'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => exportOptimizedXlsx(clients)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Exportar .xlsx</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingClient(null);
                          setShowAddModal(true);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Cliente</span>
                      </button>
                    </div>
                  </div>

                  {showOriginForm && (
                    <form
                      onSubmit={handleCustomOriginSubmit}
                      className="flex flex-col gap-2 border-t border-slate-100 pt-3 sm:flex-row"
                    >
                      <input
                        type="text"
                        value={customOriginAddress}
                        onChange={(e) => setCustomOriginAddress(e.target.value)}
                        placeholder="Digite o endereço de saída (ex.: Av. Paulista, 1000, São Paulo - SP)"
                        className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={isLocatingOrigin}
                        className="rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap cursor-pointer"
                      >
                        {isLocatingOrigin ? 'Buscando...' : 'Usar como Partida'}
                      </button>
                    </form>
                  )}

                  {/* Multi-stop Google Maps Route Links */}
                  {multiStopBatches.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs">
                      <span className="font-medium text-slate-500">
                        Abrir rota sequencial no Google Maps:
                      </span>
                      {multiStopBatches.map((batch) => (
                        <a
                          key={batch.label}
                          href={batch.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 font-semibold text-blue-800 transition-colors hover:bg-blue-100 whitespace-nowrap"
                        >
                          <Navigation className="h-3 w-3" />
                          <span>{batch.label}</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>

                {/* Unlocated warning bar if any failed geocoding */}
                {metrics.failedCount > 0 && !isGeocoding && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
                    <span>
                      <strong className="font-semibold">{metrics.failedCount}</strong>{' '}
                      {metrics.failedCount === 1
                        ? 'endereço não foi localizado automaticamente'
                        : 'endereços não foram localizados automaticamente'}
                      . Clique em Editar no cliente para completar rua/cidade ou clique no link para abrir direto no Google Maps.
                    </span>
                    <button
                      type="button"
                      onClick={handleRetryFailedGeocodes}
                      className="font-semibold underline hover:text-amber-950 whitespace-nowrap cursor-pointer"
                    >
                      Tentar localizar novamente
                    </button>
                  </div>
                )}

                {/* Ordered Client Sequence List */}
                <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
                  {filteredClients.length === 0 ? (
                    <div className="px-6 py-10 text-center text-sm text-slate-500">
                      Nenhum cliente encontrado para "{searchQuery}".
                    </div>
                  ) : (
                    filteredClients.map((client) => {
                      const realIndex = clients.findIndex((c) => c.id === client.id);
                      const orderLabel = String(realIndex + 1).padStart(2, '0');
                      const isSelected = selectedClientId === client.id;
                      const mapsUrl = getGoogleMapsSearchUrl(client);
                      const dirUrl = getGoogleMapsDirectionsUrl(client);

                      return (
                        <div
                          key={client.id}
                          onClick={() => {
                            if (client.lat !== null && client.lng !== null) {
                              setSelectedClientId(client.id);
                            }
                          }}
                          className={`group px-4 py-4 transition-colors sm:px-5 ${
                            isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50/70'
                          } ${client.visited ? 'opacity-65' : ''}`}
                        >
                          <div className="flex items-start gap-3.5">
                            {/* Sequence number */}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleVisited(client.id);
                              }}
                              title={
                                client.visited
                                  ? 'Desmarcar visita concluída'
                                  : 'Marcar visita como concluída'
                              }
                              className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold transition-colors cursor-pointer ${
                                client.visited
                                  ? 'bg-emerald-600 text-white'
                                  : isSelected
                                    ? 'bg-slate-900 text-white'
                                    : 'bg-blue-700 text-white hover:bg-blue-800'
                              }`}
                            >
                              {client.visited ? <Check className="h-4 w-4" /> : orderLabel}
                            </button>

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                                <h3
                                  className={`text-sm font-bold text-slate-900 ${
                                    client.visited ? 'line-through' : ''
                                  }`}
                                >
                                  {client.name}
                                </h3>

                                <div className="font-mono text-xs text-slate-500">
                                  {client.distanceFromPrevKm !== null ? (
                                    <span>
                                      +{client.distanceFromPrevKm.toFixed(1).replace('.', ',')} km
                                      {client.estimatedMinutesFromPrev !== null && (
                                        <> · ~{client.estimatedMinutesFromPrev} min</>
                                      )}
                                    </span>
                                  ) : realIndex === 0 && client.lat !== null ? (
                                    <span className="font-semibold text-blue-700">
                                      1ª parada da rota
                                    </span>
                                  ) : client.geocodeStatus === 'geocoding' ? (
                                    <span className="text-blue-700">Localizando...</span>
                                  ) : client.geocodeStatus === 'failed' ? (
                                    <span className="text-amber-700">Endereço não localizado</span>
                                  ) : (
                                    <span>Aguardando localização</span>
                                  )}
                                </div>
                              </div>

                              {/* Clickable Address -> Opens Google Maps directly */}
                              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                                <a
                                  href={mapsUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  title="Abrir localização exata no Google Maps"
                                  className="inline-flex items-start gap-1.5 text-sm font-medium text-blue-700 underline-offset-2 hover:text-blue-900 hover:underline"
                                >
                                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
                                  <span>{client.fullAddress || client.cep}</span>
                                  <ExternalLink className="mt-1 h-3.5 w-3.5 shrink-0 opacity-75" />
                                </a>
                              </div>

                              {/* Clean unboxed metadata */}
                              {(client.phone || client.notes || client.geocodePrecision === 'neighborhood' || client.geocodePrecision === 'cep') && (
                                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                                  {client.phone && <span className="font-mono">{client.phone}</span>}
                                  {client.phone && client.notes && <span aria-hidden="true">·</span>}
                                  {client.notes && <span>{client.notes}</span>}
                                  {(client.geocodePrecision === 'neighborhood' ||
                                    client.geocodePrecision === 'cep') && (
                                    <>
                                      {(client.phone || client.notes) && (
                                        <span aria-hidden="true">·</span>
                                      )}
                                      <span className="text-amber-700">
                                        Localizado por {client.geocodePrecision === 'cep' ? 'CEP' : 'bairro'}
                                      </span>
                                    </>
                                  )}
                                </div>
                              )}

                              {/* Row Actions */}
                              <div
                                className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-600"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <a
                                  href={dirUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-semibold text-slate-700 hover:text-blue-700"
                                >
                                  <Navigation className="h-3.5 w-3.5" />
                                  <span>Traçar rota</span>
                                </a>

                                {realIndex > 0 && client.lat !== null && (
                                  <button
                                    type="button"
                                    onClick={() => handleReoptimize(optimizationMode, client.id)}
                                    className="font-medium hover:text-blue-700 cursor-pointer"
                                  >
                                    Definir como 1º cliente
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingClient(client);
                                    setShowAddModal(true);
                                  }}
                                  className="inline-flex items-center gap-1 font-medium hover:text-slate-900 cursor-pointer"
                                >
                                  <Pencil className="h-3 w-3" />
                                  <span>Editar</span>
                                </button>

                                <div className="ml-auto flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={realIndex === 0}
                                    onClick={() => handleMoveStop(realIndex, -1)}
                                    title="Mover para cima"
                                    className="rounded p-1 text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-30 cursor-pointer disabled:cursor-default"
                                  >
                                    <ArrowUp className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={realIndex === clients.length - 1}
                                    onClick={() => handleMoveStop(realIndex, 1)}
                                    title="Mover para baixo"
                                    className="rounded p-1 text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-30 cursor-pointer disabled:cursor-default"
                                  >
                                    <ArrowDown className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteClient(client.id)}
                                    title="Remover cliente"
                                    className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Right Column: Interactive Route Map */}
              <div
                className={`lg:col-span-5 lg:sticky lg:top-20 lg:h-[calc(100vh-110px)] ${
                  mobileView === 'list' ? 'hidden lg:block' : 'block'
                }`}
              >
                <RouteMap
                  clients={clients}
                  selectedClientId={selectedClientId}
                  onSelectClient={(id) => setSelectedClientId(id)}
                  origin={origin}
                />
              </div>
            </div>
          </div>
        )}
      </main>

      {workbookPreview && (
        <ColumnMapperModal
          preview={workbookPreview}
          hasExistingClients={clients.length > 0}
          onChangeSheet={handleChangeSheet}
          onConfirm={(mapping, mode) => void handleConfirmImport(mapping, mode)}
          onClose={() => {
            setWorkbookPreview(null);
            setWorkbookRef(null);
          }}
        />
      )}

      {showAddModal && (
        <AddClientModal
          initialClient={editingClient}
          onSave={(data) => void handleSaveClient(data)}
          onClose={() => {
            setShowAddModal(false);
            setEditingClient(null);
          }}
        />
      )}
    </div>
  );
}
