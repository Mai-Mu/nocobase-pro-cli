import { readFileSync } from 'node:fs';
import { generate } from '../dist/factory.js';
import { configOf } from '../dist/config.js';

export const model = JSON.parse(readFileSync('examples/material.json'));
export const blue = JSON.parse(readFileSync('examples/page.json'));
export const fixture = (top = false) =>
  generate(structuredClone(model), { ...structuredClone(blue), ...(top ? { filterPlacement: 'form' } : {}) });
export const target = configOf({
  url: 'http://127.0.0.1',
  env: 'test',
  mode: 'sandbox',
  root: '101',
  prefix: 't_ai_test_',
});
export const fake = {
  target,
  collection: async () => structuredClone(model),
  plugins: async () => ['high-performance-table', 'action-import-pro', 'action-export-pro'],
};
