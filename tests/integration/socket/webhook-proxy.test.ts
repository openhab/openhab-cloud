/*
 * Copyright (c) 2010-2026 Contributors to the openHAB project
 *
 * See the NOTICE file(s) distributed with this work for additional
 * information.
 *
 * This program and the accompanying materials are made available under the
 * terms of the Eclipse Public License 2.0 which is available at
 * http://www.eclipse.org/legal/epl-2.0
 *
 * SPDX-License-Identifier: EPL-2.0
 */

/**
 * Webhook Proxy Tests
 *
 * Webhook responses are sandboxed and lose openHAB's host-wide headers.
 */

import { expect } from 'chai';
import supertest from 'supertest';
import { OpenHABTestClient, ProxyRequest } from '../clients';
import { TEST_FIXTURES } from '../seed-database';

const SERVER_URL = process.env['SERVER_URL'] || 'http://localhost:3000';

const OPENHAB_POLICY = "default-src 'self'";
const OPENHAB_COOKIE = 'openhab-cookie=1';

// Node joins repeated Content-Security-Policy lines with ", ".
function policies(res: supertest.Response): string[] {
  const value = res.headers['content-security-policy'] as string | undefined;
  return value ? value.split(',').map((policy) => policy.trim()) : [];
}

function cookies(res: supertest.Response): string[] {
  return (res.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
}

describe('Webhook Proxy', function () {
  this.timeout(30000);

  let openhabClient: OpenHABTestClient;
  let hookUuid: string;
  let received: ProxyRequest[];

  beforeEach(async function () {
    openhabClient = new OpenHABTestClient(
      SERVER_URL,
      TEST_FIXTURES.openhabs.primary.uuid,
      TEST_FIXTURES.openhabs.primary.secret
    );
    await openhabClient.connect();
    hookUuid = await openhabClient.registerWebhook('/sandbox-test/callback');

    received = [];
    openhabClient.onRequest((req) => {
      received.push(req);
      return {
        id: req.id,
        status: 200,
        headers: {
          'Content-Type': 'text/html',
          'content-security-policy': OPENHAB_POLICY,
          'set-cookie': OPENHAB_COOKIE,
        },
        body: '<p>hello</p>',
      };
    });
  });

  afterEach(async function () {
    await openhabClient?.disconnect();
  });

  const hookPaths: Array<[string, (uuid: string) => string]> = [
    ['the webhook path', (uuid) => `/api/hooks/${uuid}`],
    ['a path below the webhook', (uuid) => `/api/hooks/${uuid}/sub`],
    ['the well-known form', (uuid) => `/.well-known/oauth-protected-resource/api/hooks/${uuid}`],
  ];

  hookPaths.forEach(([name, path]) => {
    it(`should sandbox the response and drop openHAB's cookies on ${name}`, async function () {
      const res = await supertest(SERVER_URL).get(path(hookUuid));

      expect(res.status).to.equal(200);
      expect(received).to.have.length(1);
      expect(policies(res)).to.deep.equal([OPENHAB_POLICY, 'sandbox']);
      expect(res.headers['x-content-type-options']).to.equal('nosniff');
      expect(cookies(res).some((cookie) => cookie.startsWith('openhab-cookie='))).to.be.false;
    });
  });

  it('should keep the sandbox when a header from openHAB cannot be sent', async function () {
    openhabClient.onRequest((req) => ({
      id: req.id,
      status: 200,
      headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'self'\nimg-src *" },
      body: '<p>hello</p>',
    }));

    const res = await supertest(SERVER_URL).get(`/api/hooks/${hookUuid}`);

    expect(res.status).to.equal(200);
    expect(policies(res)).to.deep.equal(['sandbox']);
    expect(res.headers['x-content-type-options']).to.equal('nosniff');
  });

  it('should leave responses of the logged-in proxy routes as openHAB sent them', async function () {
    const res = await supertest(SERVER_URL)
      .get('/rest/items')
      .auth(TEST_FIXTURES.users.testUser.username, TEST_FIXTURES.users.testUser.password);

    expect(res.status).to.equal(200);
    expect(received).to.have.length(1);
    expect(policies(res)).to.deep.equal([OPENHAB_POLICY]);
    expect(res.headers['x-content-type-options']).to.be.undefined;
    expect(cookies(res)).to.include(OPENHAB_COOKIE);
  });
});
