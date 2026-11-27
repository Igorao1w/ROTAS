import { useState } from 'react';
import { FileSpreadsheet, X, ArrowRight } from 'lucide-react';
import type { ColumnMapping, ParsedWorkbookPreview } from '../types/client';
import { buildFullAddress } from '../utils/excelParser';

interface ColumnMapperModalProps {
  preview: ParsedWorkbookPreview;
  hasExistingClients: boolean;
  onChangeSheet: (sheetName: string) => void;
  onConfirm: (mapping: ColumnMapping, mode: 'replace' | 'append') => void;
  onClose: () => void;
}

const MAPPING_FIELDS: Array<{
  key: keyof ColumnMapping;
  label: string;
  required?: boolean;
  hint: string;
}> = [
  { key: 'name', label: 'Nome do Cliente', required: true, hint: 'Ex.: Cliente, Razão Social' },
  { key: 'street', label: 'Endereço / Rua', required: true, hint: 'Ex.: Rua, Logradouro, Endereço' },
  { key: 'number', label: 'Número', hint: 'Opcional se já estiver na rua' },
  { key: 'neighborhood', label: 'Bairro', hint: 'Ajuda na precisão do mapa' },
  { key: 'city', label: 'Cidade', hint: 'Recomendado' },
  { key: 'state', label: 'Estado (UF)', hint: 'Ex.: SP, RJ, MG' },
  { key: 'cep', label: 'CEP', hint: 'Melhora muito a localização' },
  { key: 'phone', label: 'Telefone / WhatsApp', hint: 'Opcional' },
  { key: 'notes', label: 'Observações', hint: 'Opcional' },
  { key: 'lat', label: 'Latitude (se houver)', hint: 'Opcional' },
  { key: 'lng', label: 'Longitude (se houver)', hint: 'Opcional' },
];

export function ColumnMapperModal({
  preview,
  hasExistingClients,
  onChangeSheet,
  onConfirm,
  onClose,
}: ColumnMapperModalProps) {
  const [mapping, setMapping] = useState<ColumnMapping>(preview.suggestedMapping);
  const [importMode, setImportMode] = useState<'replace' | 'append'>('replace');

  const updateField = (key: keyof ColumnMapping, value: string) => {
    setMapping((prev) => ({ ...prev, [key]: value }));
  };

  const getCell = (row: Record<string, unknown>, col: string) => {
    if (!col) return '';
    const v = row[col];
    return v === undefined || v === null ? '' : String(v).trim();
  };

  const sampleRows = preview.rows.slice(0, 3);
  const canImport = Boolean(mapping.street || mapping.cep || (mapping.lat && mapping.lng));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-700">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-base font-bold text-slate-900">
                Configurar Colunas da Planilha
              </h2>
              <p className="truncate text-xs text-slate-500">
                {preview.fileName} · {preview.rows.length} linhas encontradas
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {preview.sheetNames.length > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
              <span className="text-xs font-medium text-slate-700">
                Aba da planilha selecionada:
              </span>
              <select
                value={preview.activeSheet}
                onChange={(e) => {
                  onChangeSheet(e.target.value);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-900 focus:border-blue-600 focus:outline-none"
              >
                {preview.sheetNames.map((sheet) => (
                  <option key={sheet} value={sheet}>
                    {sheet}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <p className="mb-3 text-xs font-medium text-slate-600">
              Identificamos automaticamente as colunas abaixo. Confira ou ajuste se necessário:
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {MAPPING_FIELDS.map((field) => (
                <label
                  key={field.key}
                  className="flex flex-col gap-1 rounded-lg border border-slate-200 bg-white p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">
                      {field.label}
                      {field.required && <span className="text-blue-700"> *</span>}
                    </span>
                    <span className="text-[11px] text-slate-400">{field.hint}</span>
                  </div>
                  <select
                    value={mapping[field.key]}
                    onChange={(e) => updateField(field.key, e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                  >
                    <option value="">— Não usar —</option>
                    {preview.headers.map((header) => (
                      <option key={header} value={header}>
                        {header}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>

          {sampleRows.length > 0 && (
            <div>
              <h3 className="mb-2 text-xs font-semibold text-slate-700">
                Pré-visualização dos primeiros clientes
              </h3>
              <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-slate-50/60">
                {sampleRows.map((row, idx) => {
                  const name = getCell(row, mapping.name) || `Cliente ${idx + 1}`;
                  const address = buildFullAddress({
                    street: getCell(row, mapping.street),
                    number: getCell(row, mapping.number),
                    complement: getCell(row, mapping.complement),
                    neighborhood: getCell(row, mapping.neighborhood),
                    city: getCell(row, mapping.city),
                    state: getCell(row, mapping.state),
                    cep: getCell(row, mapping.cep),
                  });

                  return (
                    <div key={idx} className="px-4 py-2.5 text-xs">
                      <div className="font-semibold text-slate-900">{name}</div>
                      <div className="mt-0.5 text-slate-600">
                        {address || 'Nenhum endereço mapeado nesta linha'}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {hasExistingClients && (
            <div className="flex flex-wrap items-center gap-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs">
              <span className="font-medium text-slate-700">Como importar:</span>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="importMode"
                  checked={importMode === 'replace'}
                  onChange={() => setImportMode('replace')}
                  className="accent-blue-700"
                />
                <span className="text-slate-800">Substituir lista atual</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="importMode"
                  checked={importMode === 'append'}
                  onChange={() => setImportMode('append')}
                  className="accent-blue-700"
                />
                <span className="text-slate-800">Adicionar aos clientes atuais</span>
              </label>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4">
          <p className="text-xs text-slate-500">
            {canImport
              ? 'Os endereços serão localizados e ordenados do mais próximo ao seguinte.'
              : 'Selecione pelo menos a coluna de Endereço/Rua ou CEP.'}
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 whitespace-nowrap cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={!canImport}
              onClick={() => onConfirm(mapping, importMode)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <span>Importar e Otimizar Rota</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
