import type { IncomingMessage, ServerResponse } from 'node:http';
import { geocodeAddress } from '../lib/geocode.ts';
import type { GeocodeRequestBody } from '../lib/geocode.ts';

interface VercelRequest extends IncomingMessage {
  body?: unknown;
}

interface VercelResponse extends ServerResponse {
  status?: (code: number) => VercelResponse;
  json?: (body: unknown) => void;
}

function sendJson(res: VercelResponse, statusCode: number, payload: unknown): void {
  if (typeof res.status === 'function') {
    const statusRes = res.status(statusCode);
    if (typeof statusRes.json === 'function') {
      statusRes.json(payload);
      return;
    }
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

async function parseRequestBody(req: VercelRequest): Promise<GeocodeRequestBody> {
  if (req.body && typeof req.body === 'object') {
    return req.body as GeocodeRequestBody;
  }
  if (typeof req.body === 'string') {
    return JSON.parse(req.body) as GeocodeRequestBody;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as GeocodeRequestBody;
}

export default async function handler(
  req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }

  try {
    const body = await parseRequestBody(req);
    if (!body.query && !body.street && !body.cep) {
      sendJson(res, 400, {
        error: 'Endereço ou CEP é obrigatório para geocodificação.',
      });
      return;
    }

    const result = await geocodeAddress(body);
    if (!result) {
      sendJson(res, 200, { found: false, result: null });
      return;
    }

    sendJson(res, 200, { found: true, result });
  } catch (err) {
    console.error('Vercel geocode error:', err);
    sendJson(res, 500, { error: 'Falha ao consultar serviço de geocodificação.' });
  }
}
