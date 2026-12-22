// Clients that refresh in the background run only tools marked read-only, so every
// tool in tools/list carries the mark, and no tool that changes the POS is marked as a read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

process.env.TOAST_ENABLE_WRITE_TOOLS = 'true';
process.env.TOAST_LOCATIONS = JSON.stringify({ Montrose: '11111111-1111-1111-1111-111111111111' });
const { ToastMCPServer } = await import('../dist/server.js');

const CHANGES = /^toast_(create|update|void|add|apply|set|bulk|disable|refund)_/;

test('tools/list marks reads and writes correctly', async () => {
  const app = new ToastMCPServer({
    clientId: 'test', clientSecret: 'test', environment: 'sandbox',
    restaurantGuid: '11111111-1111-1111-1111-111111111111',
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'annotations-test', version: '0.0.1' }, { capabilities: {} });
  await Promise.all([app.server.connect(a), client.connect(b)]);
  const { tools } = await client.listTools();
  const reads = tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name);
  const writes = tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name);

  for (const name of ['toast_get_sales_summary', 'toast_get_labor_report', 'toast_get_locations']) assert.ok(reads.includes(name), name);
  assert.deepEqual(reads.filter((n) => CHANGES.test(n)), []);
  assert.deepEqual(writes.filter((n) => !CHANGES.test(n)), []);
  assert.equal(writes.length, 21);
  for (const t of tools) assert.equal(t.annotations.destructiveHint, !t.annotations.readOnlyHint);
  await client.close();
});
