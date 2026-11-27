export type GeocodeStatus = 'pending' | 'geocoding' | 'located' | 'failed';
export type GeocodePrecision = 'exact' | 'street' | 'neighborhood' | 'city' | 'cep';
export type OptimizationMode = 'nearest-neighbor' | 'two-opt';

export interface ClientStop {
  id: string;
  name: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
  cep: string;
  phone: string;
  notes: string;
  fullAddress: string;
  lat: number | null;
  lng: number | null;
  geocodeStatus: GeocodeStatus;
  geocodePrecision?: GeocodePrecision;
  geocodeDisplayName?: string;
  visited: boolean;
  distanceFromPrevKm: number | null;
  estimatedMinutesFromPrev: number | null;
  rawRow?: Record<string, string>;
}

export interface ColumnMapping {
  name: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
  cep: string;
  phone: string;
  notes: string;
  lat: string;
  lng: string;
}

export interface ParsedWorkbookPreview {
  fileName: string;
  sheetNames: string[];
  activeSheet: string;
  headers: string[];
  rows: Record<string, unknown>[];
  suggestedMapping: ColumnMapping;
}

export interface OriginPoint {
  type: 'first-client' | 'custom-address' | 'gps';
  label: string;
  lat: number | null;
  lng: number | null;
}
