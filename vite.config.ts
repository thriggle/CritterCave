import fs from 'node:fs/promises';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const CATALOG_DIR = path.join(ROOT_DIR, 'src', 'data', 'catalog');

const CATALOG_FILES = {
  items: path.join(CATALOG_DIR, 'items.json'),
  components: path.join(CATALOG_DIR, 'components.json'),
  progression: path.join(CATALOG_DIR, 'progression.json'),
  missions: path.join(CATALOG_DIR, 'missions.json'),
  incubation: path.join(CATALOG_DIR, 'incubation.json'),
  visuals: path.join(CATALOG_DIR, 'visuals.json')
} as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateRecordWithIds(value: unknown, label: string): string | null {
  if (!isPlainObject(value)) {
    return `'${label}' must be a JSON object map.`;
  }
  for (const [key, item] of Object.entries(value)) {
    if (!isPlainObject(item)) {
      return `'${label}.${key}' must be an object.`;
    }
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      return `'${label}.${key}.id' must be a non-empty string.`;
    }
  }
  return null;
}

function validateArrayWithIds(value: unknown, label: string): string | null {
  if (!Array.isArray(value)) {
    return `'${label}' must be an array.`;
  }
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!isPlainObject(item)) {
      return `'${label}[${i}]' must be an object.`;
    }
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      return `'${label}[${i}].id' must be a non-empty string.`;
    }
  }
  return null;
}

function validateCatalogPayload(raw: unknown): {
  ok: true;
  payload: Record<string, unknown>;
} | {
  ok: false;
  error: string;
} {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const candidate = isPlainObject(raw.bundle)
    ? raw.bundle
    : isPlainObject(raw.catalog)
      ? raw.catalog
      : raw;

  const knownKeys = [
    'items',
    'components',
    'enhancements',
    'notions',
    'facts',
    'tablets',
    'baselineDay1Facts',
    'surfaceForageTable',
    'missionTables',
    'incubationRules',
    'visuals'
  ] as const;

  const presentKeys = knownKeys.filter((k) => k in candidate && candidate[k] !== undefined);
  if (presentKeys.length === 0) {
    return {
      ok: false,
      error: `Payload must include at least one catalog section (${knownKeys.join(', ')}).`
    };
  }

  for (const key of ['items', 'components', 'enhancements', 'notions', 'facts', 'tablets', 'visuals'] as const) {
    if (candidate[key] !== undefined) {
      const err = validateRecordWithIds(candidate[key], key);
      if (err) return { ok: false, error: err };
    }
  }

  for (const key of ['surfaceForageTable', 'incubationRules'] as const) {
    if (candidate[key] !== undefined) {
      const err = validateArrayWithIds(candidate[key], key);
      if (err) return { ok: false, error: err };
    }
  }

  if (candidate.baselineDay1Facts !== undefined) {
    if (
      !Array.isArray(candidate.baselineDay1Facts) ||
      !candidate.baselineDay1Facts.every((x) => typeof x === 'string')
    ) {
      return { ok: false, error: "'baselineDay1Facts' must be an array of Fact ID strings." };
    }
  }

  return { ok: true, payload: candidate };
}

async function readJsonFile(filePath: string): Promise<Record<string, unknown>> {
  const text = await fs.readFile(filePath, 'utf-8');
  return JSON.parse(text) as Record<string, unknown>;
}

async function writePrettyJsonFile(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
}

function readRequestBody(req: IncomingMessage, maxBytes = 5 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : chunk;
      total += buf.length;
      if (total > maxBytes) {
        reject(new Error('Payload exceeds 5MB limit.'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function critterForgeCatalogDevPlugin(): Plugin {
  return {
    name: 'critter-forge-catalog-dev-middleware',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const pathname = req.url?.split('?')[0];

        if (req.method === 'GET' && pathname === '/__devtools/catalog') {
          try {
            const [itemsFile, componentsFile, progressionFile, missionsFile, incubationFile, visualsFile] =
              await Promise.all([
                readJsonFile(CATALOG_FILES.items),
                readJsonFile(CATALOG_FILES.components),
                readJsonFile(CATALOG_FILES.progression),
                readJsonFile(CATALOG_FILES.missions),
                readJsonFile(CATALOG_FILES.incubation),
                readJsonFile(CATALOG_FILES.visuals)
              ]);

            sendJson(res, 200, {
              items: itemsFile.items,
              components: componentsFile.components,
              enhancements: componentsFile.enhancements,
              notions: progressionFile.notions,
              facts: progressionFile.facts,
              tablets: progressionFile.tablets,
              baselineDay1Facts: progressionFile.baselineDay1Facts,
              surfaceForageTable: missionsFile.surfaceForageTable,
              missionTables: missionsFile.missionTables ?? {},
              incubationRules: incubationFile.incubationRules,
              visuals: visualsFile.visuals
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to read catalog files.';
            sendJson(res, 500, { ok: false, error: msg });
          }
          return;
        }

        if (req.method === 'POST' && pathname === '/__devtools/save-catalog') {
          try {
            const rawText = await readRequestBody(req);
            let parsed: unknown;
            try {
              parsed = JSON.parse(rawText);
            } catch (parseErr) {
              const msg = parseErr instanceof Error ? parseErr.message : 'Malformed JSON.';
              sendJson(res, 400, { ok: false, error: `Invalid JSON: ${msg}` });
              return;
            }

            const validated = validateCatalogPayload(parsed);
            if (!validated.ok) {
              sendJson(res, 400, { ok: false, error: validated.error });
              return;
            }

            const payload = validated.payload;
            const savedFiles: string[] = [];

            if (payload.items !== undefined) {
              await writePrettyJsonFile(CATALOG_FILES.items, {
                items: payload.items
              });
              savedFiles.push('src/data/catalog/items.json');
            }

            if (payload.components !== undefined || payload.enhancements !== undefined) {
              const current = await readJsonFile(CATALOG_FILES.components);
              await writePrettyJsonFile(CATALOG_FILES.components, {
                components: payload.components ?? current.components,
                enhancements: payload.enhancements ?? current.enhancements
              });
              savedFiles.push('src/data/catalog/components.json');
            }

            if (
              payload.notions !== undefined ||
              payload.facts !== undefined ||
              payload.tablets !== undefined ||
              payload.baselineDay1Facts !== undefined
            ) {
              const current = await readJsonFile(CATALOG_FILES.progression);
              await writePrettyJsonFile(CATALOG_FILES.progression, {
                notions: payload.notions ?? current.notions,
                facts: payload.facts ?? current.facts,
                tablets: payload.tablets ?? current.tablets,
                baselineDay1Facts: payload.baselineDay1Facts ?? current.baselineDay1Facts
              });
              savedFiles.push('src/data/catalog/progression.json');
            }

            if (payload.surfaceForageTable !== undefined || payload.missionTables !== undefined) {
              const current = await readJsonFile(CATALOG_FILES.missions);
              await writePrettyJsonFile(CATALOG_FILES.missions, {
                surfaceForageTable: payload.surfaceForageTable ?? current.surfaceForageTable,
                missionTables: payload.missionTables ?? current.missionTables ?? {}
              });
              savedFiles.push('src/data/catalog/missions.json');
            }

            if (payload.incubationRules !== undefined) {
              await writePrettyJsonFile(CATALOG_FILES.incubation, {
                incubationRules: payload.incubationRules
              });
              savedFiles.push('src/data/catalog/incubation.json');
            }

            if (payload.visuals !== undefined) {
              await writePrettyJsonFile(CATALOG_FILES.visuals, {
                visuals: payload.visuals
              });
              savedFiles.push('src/data/catalog/visuals.json');
            }

            sendJson(res, 200, { ok: true, savedFiles });
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to save catalog files.';
            sendJson(res, 500, { ok: false, error: msg });
          }
          return;
        }

        next();
      });
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [critterForgeCatalogDevPlugin()],
  server: {
    port: 5173
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts']
  }
});
