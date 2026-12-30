const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { revalidateSite } = require('../src/utils/siteRevalidate');

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
  delete process.env.SITE_URL;
  delete process.env.SITE_REVALIDATE_SECRET;
});

test('admin changes notify the website, and a website failure never fails the save', async () => {
  assert.equal(await revalidateSite('homepage-banners'), false, 'unconfigured');
  process.env.SITE_URL = 'https://site.example.test';
  process.env.SITE_REVALIDATE_SECRET = 'test-secret';
  let request;
  global.fetch = async (url, options) => { request = { url: String(url), ...options }; return { ok: true }; };
  assert.equal(await revalidateSite('homepage-banners'), true);
  assert.equal(request.url, 'https://site.example.test/api/revalidate');
  assert.equal(request.headers.Authorization, 'Bearer test-secret');
  assert.equal(JSON.parse(request.body).tag, 'homepage-banners');
  global.fetch = async () => { throw new Error('offline'); };
  assert.equal(await revalidateSite('homepage-banners'), false);
});
