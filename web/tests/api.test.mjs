import assert from 'node:assert/strict';
import test from 'node:test';
import { api, ApiError } from '../src/api.ts';

test('login sends same-origin credentials and surfaces authentication errors', async t => {
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/admin/api/auth/login');
    assert.equal(init.method, 'POST');
    assert.equal(init.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(init.body), { username: 'admin', password: 'invalid' });
    return Response.json({ error: { message: 'Denied' } }, { status: 401 });
  });
  await assert.rejects(api.loginAdmin('admin', 'invalid'), {
    name: ApiError.name, status: 401, message: 'Denied',
  });
});

test('policy form preserves explicit false and fills missing DLP fields', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/admin/api/policies');
    return Response.json({ dlp: { enabled: false } });
  });
  assert.deepEqual((await api.getPolicies()).dlp, {
    enabled: false, mode: 'redact', scan_requests: true, rules: [],
  });
});

test('audit search encodes filters and normalizes incomplete rows', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const { pathname, searchParams } = new URL(url, 'https://example.test');
    assert.equal(pathname, '/admin/api/audit');
    assert.deepEqual(Object.fromEntries(searchParams), {
      search: 'A&B + C', tenant_id: '東京', limit: '100', offset: '20',
    });
    return Response.json({ events: [{ id: '1' }] });
  });
  assert.deepEqual(await api.getAuditEvents({ search: 'A&B + C', tenant_id: '東京', offset: 20 }), {
    events: [{ id: '1', dlp_findings: [] }], total: 1,
  });
});
