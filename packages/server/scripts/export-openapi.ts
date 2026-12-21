import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, getOpenAPIDocument } from '../src/app';

const app = createApp();
const document = getOpenAPIDocument(app);
const outputPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../spec/openapi.json');
mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
const paths = Object.keys((document as { paths?: Record<string, unknown> }).paths ?? {});
console.log(
  `Exported OpenAPI ${(document as { openapi?: string }).openapi} with ${paths.length} paths to ${outputPath}`,
);
