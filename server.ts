import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  // Auto-tag a batch of drawing thumbnails using Gemini vision (gemini-helium)
  app.post('/api/ai/tag-batch', async (req, res) => {
    try {
      const items = req.body?.items;
      const existingTags: string[] = Array.isArray(req.body?.existingTags)
        ? req.body.existingTags.slice(0, 120).map(String)
        : [];

      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'items array is required.' });
      }

      const batch = items.slice(0, 12);
      const ai = getAiClient();

      const inputBlocks: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; mime_type: string; data: string }
      > = [
        {
          type: 'text',
          text:
            `Analyze each drawing below and assign 2 to 5 concise lowercase tags (1-2 words each, e.g., "portrait", "ink", "figure", "landscape", "charcoal", "sketchbook", "abstract", "architecture", "animals", "comic"). ` +
            `Reuse relevant existing tags when appropriate: [${existingTags.join(', ')}]. ` +
            `Return a JSON array with one entry per drawing ID in the exact order given.`,
        },
      ];

      for (const item of batch) {
        inputBlocks.push({
          type: 'text',
          text: `Drawing ID: ${String(item.id)} | Folder/Name hint: ${String(item.originalPath || '').slice(0, 180)}`,
        });
        if (typeof item.base64 === 'string' && item.base64.length > 0) {
          inputBlocks.push({
            type: 'image',
            mime_type: typeof item.mimeType === 'string' ? item.mimeType : 'image/jpeg',
            data: item.base64,
          });
        }
      }

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: inputBlocks,
        system_instruction:
          'You are an art archivist cataloging drawings. Produce clean, lowercase, non-redundant archival tags focusing on subject matter, drawing medium, and compositional motif.',
        generation_config: { thinking_level: 'low' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                tags: {
                  type: 'array',
                  items: { type: 'string' },
                },
              },
              required: ['id', 'tags'],
            },
          },
        },
      });

      const raw = interaction.output_text?.trim() || '[]';
      const parsed = JSON.parse(raw);
      return res.json({ results: parsed });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[/api/ai/tag-batch] error:', message);
      return res.status(500).json({ error: message });
    }
  });

  // Propose candidate sequences (collections) from drawings, tags, and paths
  app.post('/api/ai/sequences', async (req, res) => {
    try {
      const drawings = req.body?.drawings;
      if (!Array.isArray(drawings) || drawings.length < 2) {
        return res.status(400).json({ error: 'At least 2 drawings are required to propose sequences.' });
      }

      const sample = drawings.slice(0, 60);
      const ai = getAiClient();

      const inputBlocks: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; mime_type: string; data: string }
      > = [
        {
          type: 'text',
          text:
            'Group these drawings into 2 to 6 cohesive, intentionally ordered sequences (series/collections) based on visual kinship, narrative progression, recurring motifs, medium, or archival folder lineage. ' +
            'Order the drawingIds inside each sequence thoughtfully from opening image to closing image. Only use valid IDs from the list below.',
        },
      ];

      for (const d of sample) {
        inputBlocks.push({
          type: 'text',
          text: `ID: ${String(d.id)} | Path: ${String(d.originalPath || '').slice(0, 140)} | Tags: ${(Array.isArray(d.tagNames) ? d.tagNames : []).join(', ')}`,
        });
        if (typeof d.base64 === 'string' && d.base64.length > 0) {
          inputBlocks.push({
            type: 'image',
            mime_type: typeof d.mimeType === 'string' ? d.mimeType : 'image/jpeg',
            data: d.base64,
          });
        }
      }

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: inputBlocks,
        system_instruction:
          'You are an exhibition curator sequencing an artist drawing archive into tight, expressive series. Give each sequence a concise 2-4 word lowercase title and a 1-sentence rationale.',
        generation_config: { thinking_level: 'medium' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                rationale: { type: 'string' },
                drawingIds: {
                  type: 'array',
                  items: { type: 'string' },
                },
              },
              required: ['name', 'rationale', 'drawingIds'],
            },
          },
        },
      });

      const raw = interaction.output_text?.trim() || '[]';
      const parsed = JSON.parse(raw);
      return res.json({ sequences: parsed });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[/api/ai/sequences] error:', message);
      return res.status(500).json({ error: message });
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
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Drawing Archive server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
