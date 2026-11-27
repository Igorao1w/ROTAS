import * as XLSX from 'xlsx';
import type { ClientStop, ColumnMapping, ParsedWorkbookPreview } from '../types/client';
import { getGoogleMapsSearchUrl } from './mapsLinks';

function normalizeHeader(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, ' ')
    .trim();
}

function findMatchingHeader(headers: string[], candidates: string[]): string {
  const normalizedHeaders = headers.map((h) => ({ raw: h, norm: normalizeHeader(h) }));

  // Exact match first
  for (const cand of candidates) {
    const exact = normalizedHeaders.find((h) => h.norm === cand);
    if (exact) return exact.raw;
  }

  // Substring match
  for (const cand of candidates) {
    const partial = normalizedHeaders.find(
      (h) => h.norm.includes(cand) || cand.includes(h.norm),
    );
    if (partial && partial.norm.length > 0) return partial.raw;
  }

  return '';
}

export function suggestColumnMapping(headers: string[]): ColumnMapping {
  return {
    name: findMatchingHeader(headers, [
      'cliente',
      'nome do cliente',
      'nome',
      'razao social',
      'nome fantasia',
      'empresa',
      'destinatario',
      'client',
      'name',
    ]),
    street: findMatchingHeader(headers, [
      'endereco',
      'logradouro',
      'rua',
      'avenida',
      'endereco completo',
      'address',
      'street',
      'via',
    ]),
    number: findMatchingHeader(headers, ['numero', 'nro', 'num', 'n', 'number']),
    complement: findMatchingHeader(headers, ['complemento', 'apto', 'sala', 'bloco', 'comp']),
    neighborhood: findMatchingHeader(headers, ['bairro', 'setor', 'distrito', 'neighborhood']),
    city: findMatchingHeader(headers, ['cidade', 'municipio', 'localidade', 'city']),
    state: findMatchingHeader(headers, ['uf', 'estado', 'state']),
    cep: findMatchingHeader(headers, ['cep', 'codigo postal', 'zip', 'postal']),
    phone: findMatchingHeader(headers, ['telefone', 'celular', 'whatsapp', 'fone', 'tel', 'phone']),
    notes: findMatchingHeader(headers, ['observacao', 'observacoes', 'obs', 'notas', 'referencia', 'notes']),
    lat: findMatchingHeader(headers, ['latitude', 'lat']),
    lng: findMatchingHeader(headers, ['longitude', 'lng', 'lon', 'long']),
  };
}

export async function parseExcelFile(
  file: File,
  sheetName?: string,
): Promise<{ workbook: XLSX.WorkBook; preview: ParsedWorkbookPreview }> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const targetSheet = sheetName && workbook.SheetNames.includes(sheetName)
    ? sheetName
    : workbook.SheetNames[0];

  const sheet = workbook.Sheets[targetSheet];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
    raw: false,
  });

  const headerSet = new Set<string>();
  rows.slice(0, 20).forEach((row) => {
    Object.keys(row).forEach((k) => {
      if (k && !k.startsWith('__EMPTY')) headerSet.add(k);
    });
  });
  const headers = Array.from(headerSet);

  return {
    workbook,
    preview: {
      fileName: file.name,
      sheetNames: workbook.SheetNames,
      activeSheet: targetSheet,
      headers,
      rows,
      suggestedMapping: suggestColumnMapping(headers),
    },
  };
}

export function readSheetFromWorkbook(
  workbook: XLSX.WorkBook,
  fileName: string,
  sheetName: string,
): ParsedWorkbookPreview {
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
    raw: false,
  });

  const headerSet = new Set<string>();
  rows.slice(0, 20).forEach((row) => {
    Object.keys(row).forEach((k) => {
      if (k && !k.startsWith('__EMPTY')) headerSet.add(k);
    });
  });
  const headers = Array.from(headerSet);

  return {
    fileName,
    sheetNames: workbook.SheetNames,
    activeSheet: sheetName,
    headers,
    rows,
    suggestedMapping: suggestColumnMapping(headers),
  };
}

export function buildFullAddress(parts: {
  street: string;
  number: string;
  complement?: string;
  neighborhood: string;
  city: string;
  state: string;
  cep: string;
}): string {
  const streetPart = [parts.street, parts.number].filter(Boolean).join(', ');
  const rest = [parts.neighborhood, parts.city, parts.state, parts.cep].filter(Boolean);
  if (!streetPart && rest.length === 0) return '';
  if (!streetPart) return rest.join(', ');
  return [streetPart, ...rest].join(' - ');
}

function parseCoord(val: unknown): number | null {
  if (val === undefined || val === null || val === '') return null;
  const cleaned = String(val).trim().replace(',', '.');
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function mapRowsToClients(
  rows: Record<string, unknown>[],
  mapping: ColumnMapping,
): ClientStop[] {
  const getVal = (row: Record<string, unknown>, col: string): string => {
    if (!col) return '';
    const v = row[col];
    return v === undefined || v === null ? '' : String(v).trim();
  };

  return rows
    .map((row, index) => {
      const name = getVal(row, mapping.name) || `Cliente ${index + 1}`;
      const street = getVal(row, mapping.street);
      const number = getVal(row, mapping.number);
      const complement = getVal(row, mapping.complement);
      const neighborhood = getVal(row, mapping.neighborhood);
      const city = getVal(row, mapping.city);
      const state = getVal(row, mapping.state);
      const cep = getVal(row, mapping.cep);
      const phone = getVal(row, mapping.phone);
      const notes = getVal(row, mapping.notes);
      const lat = parseCoord(mapping.lat ? row[mapping.lat] : null);
      const lng = parseCoord(mapping.lng ? row[mapping.lng] : null);

      const fullAddress = buildFullAddress({
        street,
        number,
        complement,
        neighborhood,
        city,
        state,
        cep,
      });

      const hasCoords = lat !== null && lng !== null;

      const rawRow: Record<string, string> = {};
      Object.entries(row).forEach(([k, v]) => {
        rawRow[k] = v === undefined || v === null ? '' : String(v);
      });

      return {
        id: `client-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`,
        name,
        street,
        number,
        complement,
        neighborhood,
        city,
        state,
        cep,
        phone,
        notes,
        fullAddress,
        lat,
        lng,
        geocodeStatus: hasCoords ? 'located' : 'pending',
        geocodePrecision: hasCoords ? 'exact' : undefined,
        visited: false,
        distanceFromPrevKm: null,
        estimatedMinutesFromPrev: null,
        rawRow,
      } satisfies ClientStop;
    })
    .filter((c) => c.fullAddress.length > 0 || c.cep.length > 0 || (c.lat !== null && c.lng !== null));
}

export function downloadTemplateXlsx(): void {
  const sampleRows = [
    {
      Cliente: 'Mercado Central Ltda',
      Endereco: 'Avenida Paulista',
      Numero: '1578',
      Bairro: 'Bela Vista',
      Cidade: 'São Paulo',
      UF: 'SP',
      CEP: '01310-200',
      Telefone: '(11) 99999-1111',
      Observacoes: 'Entregar na doca lateral',
    },
    {
      Cliente: 'Padaria Bella Flor',
      Endereco: 'Rua Augusta',
      Numero: '1200',
      Bairro: 'Consolação',
      Cidade: 'São Paulo',
      UF: 'SP',
      CEP: '01304-001',
      Telefone: '(11) 98888-2222',
      Observacoes: 'Procurar gerente Carlos',
    },
    {
      Cliente: 'Farmácia Saúde Plena',
      Endereco: 'Rua Oscar Freire',
      Numero: '740',
      Bairro: 'Jardins',
      Cidade: 'São Paulo',
      UF: 'SP',
      CEP: '01426-000',
      Telefone: '(11) 97777-3333',
      Observacoes: '',
    },
  ];

  const worksheet = XLSX.utils.json_to_sheet(sampleRows);
  worksheet['!cols'] = [
    { wch: 24 },
    { wch: 24 },
    { wch: 10 },
    { wch: 16 },
    { wch: 16 },
    { wch: 6 },
    { wch: 12 },
    { wch: 18 },
    { wch: 28 },
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Clientes');
  XLSX.writeFile(workbook, 'modelo_clientes_rotacerta.xlsx');
}

export function exportOptimizedXlsx(clients: ClientStop[]): void {
  const exportRows = clients.map((client, index) => ({
    Ordem: index + 1,
    Cliente: client.name,
    Endereco: client.fullAddress,
    Distancia_Anterior_km:
      client.distanceFromPrevKm !== null
        ? Number(client.distanceFromPrevKm.toFixed(2))
        : 0,
    Tempo_Estimado_min: client.estimatedMinutesFromPrev ?? 0,
    Status: client.visited ? 'Concluído' : 'Pendente',
    Telefone: client.phone,
    Observacoes: client.notes,
    Link_Google_Maps: getGoogleMapsSearchUrl(client),
    Latitude: client.lat ?? '',
    Longitude: client.lng ?? '',
  }));

  const worksheet = XLSX.utils.json_to_sheet(exportRows);
  worksheet['!cols'] = [
    { wch: 8 },
    { wch: 28 },
    { wch: 48 },
    { wch: 22 },
    { wch: 20 },
    { wch: 14 },
    { wch: 18 },
    { wch: 28 },
    { wch: 52 },
    { wch: 12 },
    { wch: 12 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Rota Otimizada');
  const today = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(workbook, `rota_otimizada_${today}.xlsx`);
}
