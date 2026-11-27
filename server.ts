import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { geocodeAddress } from './lib/geocode.ts';
import type { GeocodeRequestBody } from './lib/geocode.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.post('/api/geocode', async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as GeocodeRequestBody;
      if (!body.query && !body.street && !body.cep) {
        res.status(400).json({ error: 'Endereço ou CEP é obrigatório para geocodificação.' });
        return;
      }

      const result = await geocodeAddress(body);
      if (!result) {
        res.json({ found: false, result: null });
        return;
      }

      res.json({ found: true, result });
    } catch (err) {
      console.error('Geocode error:', err);
      res.status(500).json({ error: 'Falha ao consultar serviço de geocodificação.' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`RotaCerta server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
