import test from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../config.mjs';

test('serves /react-example and still takes webhooks at the old /react-demo path', () => {
  const config = readConfig({});
  assert.equal(config.basePath, '/react-example');
  assert.deepEqual(config.extraWebhookPaths, ['/react-demo/webhook']);
});

test('EXTRA_WEBHOOK_PATHS replaces the extra webhook paths, or turns them off', () => {
  const both = readConfig({ EXTRA_WEBHOOK_PATHS: ' /a/webhook/ , /b/webhook' });
  assert.deepEqual(both.extraWebhookPaths, ['/a/webhook', '/b/webhook']);
  assert.deepEqual(readConfig({ EXTRA_WEBHOOK_PATHS: 'off' }).extraWebhookPaths, []);
  assert.deepEqual(readConfig({ EXTRA_WEBHOOK_PATHS: '' }).extraWebhookPaths, []);
});
