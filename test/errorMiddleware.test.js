const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const multer = require('multer');
const AppError = require('../src/utils/AppError');
const errorMiddleware = require('../src/middlewares/error.middleware');

let server, base, failure;
const logged = [];
const originalError = console.error;
const originalNodeEnv = process.env.NODE_ENV;

before(async () => {
  console.error = (...args) => logged.push(args.join(' '));
  const app = express();
  app.use(express.json());
  app.post('/', (_req, _res, next) => next(failure));
  app.use(errorMiddleware);
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/`;
});
after(async () => {
  console.error = originalError;
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
  await new Promise(resolve => server.close(resolve));
});

async function send(error, body = '{}') {
  failure = error;
  const response = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  return { status: response.status, body: await response.json() };
}

for (const nodeEnv of ['development', 'production']) {
  test(`internal errors are logged but never returned in ${nodeEnv}`, async () => {
    process.env.NODE_ENV = nodeEnv;
    logged.length = 0;
    const result = await send(Object.assign(new Error('Invalid login: 535 smtp-secret-detail'), { code: 'EAUTH' }));
    assert.equal(result.status, 500);
    assert.doesNotMatch(JSON.stringify(result.body), /535|smtp-secret-detail|stack|node_modules/);
    assert.match(result.body.message, /Something went wrong/);
    assert.match(logged.join('\n'), /EAUTH.*smtp-secret-detail/s);
  });
}

test('messages meant for the client are kept', async () => {
  const denied = await send(new AppError('Incorrect email or password', 401));
  assert.equal(denied.status, 401);
  assert.equal(denied.body.message, 'Incorrect email or password');

  const tooLarge = await send(new multer.MulterError('LIMIT_FILE_SIZE'));
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.body.message, 'File too large');

  const invalid = await send(Object.assign(new Error('bad'), { name: 'ValidationError', details: [{ message: 'Email is required' }] }));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error[0].message, 'Email is required');

  assert.equal((await send(null, '{bad json')).status, 400);
});
