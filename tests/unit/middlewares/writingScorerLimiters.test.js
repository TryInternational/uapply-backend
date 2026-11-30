const express = require('express');
const request = require('supertest');
const { makeWritingScorerLimiters } = require('../../../src/middlewares/rateLimiter');

/**
 * The two ceilings on the IELTS writing scorer, on a small app of their own so
 * the numbers can be small.
 */
describe('the writing scorer limiters', () => {
  const appWith = (limits) => {
    const app = express();
    // As in src/app.js: the caller's address is the one the proxy passes on.
    app.set('trust proxy', 1);
    let scored = 0;
    app.post('/score', makeWritingScorerLimiters(limits), (req, res) => {
      scored += 1;
      res.json({ scored });
    });
    return { app, scored: () => scored };
  };

  const from = (app, ip) => request(app).post('/score').set('X-Forwarded-For', ip).send({});

  test('one network gets its allowance, then is refused in the scorer’s own words', async () => {
    const { app, scored } = appWith({ perNetwork: 2, overall: 100 });

    await from(app, '10.0.0.1').expect(200);
    await from(app, '10.0.0.1').expect(200);
    const refused = await from(app, '10.0.0.1').expect(429);

    expect(refused.body).toEqual({ error: 'rate_limited' });
    // seconds until that network may call again: within the 10 minutes
    const wait = Number(refused.headers['retry-after']);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(600);
    // the refused call never reached the scorer
    expect(scored()).toBe(2);
  });

  test('another network is not affected', async () => {
    const { app } = appWith({ perNetwork: 1, overall: 100 });

    await from(app, '10.0.0.1').expect(200);
    await from(app, '10.0.0.1').expect(429);
    await from(app, '10.0.0.2').expect(200);
  });

  test('everybody together has a ceiling too, whatever address each call comes from', async () => {
    const { app, scored } = appWith({ perNetwork: 100, overall: 3 });

    await from(app, '10.0.0.1').expect(200);
    await from(app, '10.0.0.2').expect(200);
    await from(app, '10.0.0.3').expect(200);
    const refused = await from(app, '10.0.0.4').expect(429);

    expect(refused.body).toEqual({ error: 'rate_limited' });
    expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(3600);
    expect(scored()).toBe(3);
  });

  test('a call one network was refused is not counted against everybody', async () => {
    const { app } = appWith({ perNetwork: 1, overall: 2 });

    await from(app, '10.0.0.1').expect(200);
    // refused for the network: these three do not use up the shared allowance
    await from(app, '10.0.0.1').expect(429);
    await from(app, '10.0.0.1').expect(429);
    await from(app, '10.0.0.1').expect(429);
    // so a second network still gets through
    await from(app, '10.0.0.2').expect(200);
    await from(app, '10.0.0.3').expect(429);
  });

  test('the allowance comes back when the window is over', async () => {
    const { app } = appWith({ perNetwork: 1, perNetworkWindowMs: 200, overall: 100 });

    await from(app, '10.0.0.1').expect(200);
    await from(app, '10.0.0.1').expect(429);
    await new Promise((resolve) => {
      setTimeout(resolve, 300);
    });
    await from(app, '10.0.0.1').expect(200);
  });
});

/**
 * The same ceilings on the scorer call the server makes itself while it saves a
 * server-marked IELTS attempt. Reaching one must not cost the student their
 * test, so nothing is refused: the request goes on, marked as "scorer busy".
 */
describe('the gate on scorer calls made while saving an attempt', () => {
  // eslint-disable-next-line global-require
  const { makeWritingScorerGate } = require('../../../src/middlewares/rateLimiter');

  const gated = (limits) => {
    const gatedApp = express();
    gatedApp.set('trust proxy', true);
    gatedApp.use(express.json());
    gatedApp.post(
      '/save',
      makeWritingScorerGate((req) => req.body.writing === true, limits),
      (req, res) => res.json({ busy: req.writingScorerBusy === true })
    );
    return gatedApp;
  };
  const save = (gatedApp, body, from = '203.0.113.5') =>
    request(gatedApp).post('/save').set('X-Forwarded-For', from).send(body);

  test('past the ceiling the save still goes through, told that the scorer is busy', async () => {
    const gatedApp = gated({ perNetwork: 2, overall: 100 });
    expect((await save(gatedApp, { writing: true })).body).toEqual({ busy: false });
    expect((await save(gatedApp, { writing: true })).body).toEqual({ busy: false });
    const third = await save(gatedApp, { writing: true });
    expect(third.status).toBe(200);
    expect(third.body).toEqual({ busy: true });
    // Another network has its own allowance.
    expect((await save(gatedApp, { writing: true }, '198.51.100.9')).body).toEqual({ busy: false });
  });

  test('a save with no writing to mark is not counted', async () => {
    const gatedApp = gated({ perNetwork: 1, overall: 100 });
    for (let i = 0; i < 5; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      expect((await save(gatedApp, { writing: false })).body).toEqual({ busy: false });
    }
    expect((await save(gatedApp, { writing: true })).body).toEqual({ busy: false });
    expect((await save(gatedApp, { writing: true })).body).toEqual({ busy: true });
  });

  test('the ceiling for everybody together holds across networks', async () => {
    const gatedApp = gated({ perNetwork: 100, overall: 2 });
    expect((await save(gatedApp, { writing: true }, '203.0.113.1')).body).toEqual({ busy: false });
    expect((await save(gatedApp, { writing: true }, '203.0.113.2')).body).toEqual({ busy: false });
    expect((await save(gatedApp, { writing: true }, '203.0.113.3')).body).toEqual({ busy: true });
  });
});
