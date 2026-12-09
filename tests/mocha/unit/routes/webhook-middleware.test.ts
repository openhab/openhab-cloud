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

import { expect } from 'chai';
import sinon from 'sinon';
import { EventEmitter } from 'events';
import http from 'http';
import type { AddressInfo } from 'net';
import { Types } from 'mongoose';
import express from 'express';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import {
  createSetOpenhabForWebhook,
  createBodySizeLimit,
  requireWellKnownDoc,
  appendWellKnownPath,
} from '../../../../src/routes/middleware';
import type {
  IWebhookRepositoryForMiddleware,
  IOpenhabRepositoryForMiddleware,
} from '../../../../src/routes/middleware';

describe('Webhook Middleware', () => {
  let mockRedis: { get: sinon.SinonStub };
  let mockLogger: {
    debug: sinon.SinonStub;
    info: sinon.SinonStub;
    warn: sinon.SinonStub;
    error: sinon.SinonStub;
  };

  beforeEach(() => {
    mockRedis = { get: sinon.stub() };
    mockLogger = {
      debug: sinon.stub(),
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
    };
  });

  afterEach(() => {
    sinon.restore();
  });

  describe('createSetOpenhabForWebhook', () => {
    let webhookRepo: { findByUuid: sinon.SinonStub };
    let openhabRepo: { findById: sinon.SinonStub };

    beforeEach(() => {
      webhookRepo = { findByUuid: sinon.stub() };
      openhabRepo = { findById: sinon.stub() };
    });

    function createMiddleware() {
      return createSetOpenhabForWebhook(
        webhookRepo as IWebhookRepositoryForMiddleware,
        openhabRepo as IOpenhabRepositoryForMiddleware,
        mockRedis as any,
        mockLogger as any
      );
    }

    it('should return 400 when uuid param is missing', async () => {
      const middleware = createMiddleware();
      const req = { params: {} } as unknown as Request;
      const statusStub = sinon.stub().returnsThis();
      const jsonStub = sinon.stub();
      const res = { status: statusStub, json: jsonStub } as unknown as Response;
      const next = sinon.spy();

      await middleware(req, res, next);

      expect(statusStub.calledWith(400)).to.be.true;
      expect(jsonStub.calledWithMatch({ error: 'Missing webhook UUID' })).to.be.true;
      expect(next.called).to.be.false;
    });

    it('should return 404 when webhook is not found', async () => {
      const middleware = createMiddleware();
      webhookRepo.findByUuid.resolves(null);

      const req = { params: { uuid: 'non-existent-uuid' } } as unknown as Request;
      const statusStub = sinon.stub().returnsThis();
      const jsonStub = sinon.stub();
      const res = { status: statusStub, json: jsonStub } as unknown as Response;
      const next = sinon.spy();

      await middleware(req, res, next);

      expect(statusStub.calledWith(404)).to.be.true;
      expect(jsonStub.calledWithMatch({ error: 'Webhook not found or expired' })).to.be.true;
      expect(next.called).to.be.false;
    });

    it('should return 404 when webhook is expired', async () => {
      const middleware = createMiddleware();
      webhookRepo.findByUuid.resolves({
        _id: new Types.ObjectId(),
        uuid: 'expired-uuid',
        openhab: new Types.ObjectId(),
        localPath: '/rest/hooks/test',
        createdAt: new Date(Date.now() - 86400000),
        expiresAt: new Date(Date.now() - 1000), // expired 1 second ago
      });

      const req = { params: { uuid: 'expired-uuid' } } as unknown as Request;
      const statusStub = sinon.stub().returnsThis();
      const jsonStub = sinon.stub();
      const res = { status: statusStub, json: jsonStub } as unknown as Response;
      const next = sinon.spy();

      await middleware(req, res, next);

      expect(statusStub.calledWith(404)).to.be.true;
      expect(jsonStub.calledWithMatch({ error: 'Webhook not found or expired' })).to.be.true;
      expect(next.called).to.be.false;
    });

    it('should return 404 when openhab instance is not found', async () => {
      const middleware = createMiddleware();
      const openhabId = new Types.ObjectId();
      webhookRepo.findByUuid.resolves({
        _id: new Types.ObjectId(),
        uuid: 'valid-uuid',
        openhab: openhabId,
        localPath: '/rest/hooks/test',
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 86400000),
      });
      openhabRepo.findById.resolves(null);

      const req = { params: { uuid: 'valid-uuid' } } as unknown as Request;
      const statusStub = sinon.stub().returnsThis();
      const jsonStub = sinon.stub();
      const res = { status: statusStub, json: jsonStub } as unknown as Response;
      const next = sinon.spy();

      await middleware(req, res, next);

      expect(statusStub.calledWith(404)).to.be.true;
      expect(jsonStub.calledWithMatch({ error: 'openHAB instance not found' })).to.be.true;
    });

    it('should return 502 when openhab instance is offline', async () => {
      const middleware = createMiddleware();
      const openhabId = new Types.ObjectId();
      webhookRepo.findByUuid.resolves({
        _id: new Types.ObjectId(),
        uuid: 'valid-uuid',
        openhab: openhabId,
        localPath: '/rest/hooks/test',
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 86400000),
      });
      openhabRepo.findById.resolves({
        _id: openhabId,
        uuid: 'openhab-uuid',
      });
      mockRedis.get.resolves(null); // offline

      const req = { params: { uuid: 'valid-uuid' } } as unknown as Request;
      const statusStub = sinon.stub().returnsThis();
      const jsonStub = sinon.stub();
      const res = { status: statusStub, json: jsonStub } as unknown as Response;
      const next = sinon.spy();

      await middleware(req, res, next);

      expect(statusStub.calledWith(502)).to.be.true;
      expect(jsonStub.calledWithMatch({ error: 'openHAB instance is offline' })).to.be.true;
    });

    it('should set req.openhab and req.webhookLocalPath on success', async () => {
      const middleware = createMiddleware();
      const openhabId = new Types.ObjectId();
      const mockOpenhab = { _id: openhabId, uuid: 'openhab-uuid' };

      webhookRepo.findByUuid.resolves({
        _id: new Types.ObjectId(),
        uuid: 'valid-uuid',
        openhab: openhabId,
        localPath: '/rest/hooks/test',
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 86400000),
      });
      openhabRepo.findById.resolves(mockOpenhab);
      mockRedis.get.resolves(JSON.stringify({
        serverAddress: 'server1:3000',
        connectionId: 'conn-1',
      }));

      const req = { params: { uuid: 'valid-uuid' } } as unknown as Request;
      const statusStub = sinon.stub().returnsThis();
      const jsonStub = sinon.stub();
      const res = { status: statusStub, json: jsonStub } as unknown as Response;
      const next = sinon.spy();

      await middleware(req, res, next);

      expect(next.calledOnce).to.be.true;
      expect((req as any).openhab).to.equal(mockOpenhab);
      expect((req as any).webhookLocalPath).to.equal('/rest/hooks/test');
      expect((req as any).connectionInfo).to.deep.include({
        serverAddress: 'server1:3000',
      });
    });

    it('should append multi-segment subpath to webhookLocalPath', async () => {
      const middleware = createMiddleware();
      const openhabId = new Types.ObjectId();
      const mockOpenhab = { _id: openhabId, uuid: 'openhab-uuid' };

      webhookRepo.findByUuid.resolves({
        _id: new Types.ObjectId(),
        uuid: 'valid-uuid',
        openhab: openhabId,
        localPath: '/rest/hooks/test',
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 86400000),
      });
      openhabRepo.findById.resolves(mockOpenhab);
      mockRedis.get.resolves(JSON.stringify({
        serverAddress: 'server1:3000',
        connectionId: 'conn-1',
      }));

      // Express 5 {*subpath} returns an array of path segments
      const req = {
        params: { uuid: 'valid-uuid', subpath: ['twilio:phone:main:15551234567', 'sms'] },
      } as unknown as Request;
      const statusStub = sinon.stub().returnsThis();
      const jsonStub = sinon.stub();
      const res = { status: statusStub, json: jsonStub } as unknown as Response;
      const next = sinon.spy();

      await middleware(req, res, next);

      expect(next.calledOnce).to.be.true;
      expect((req as any).webhookLocalPath).to.equal(
        '/rest/hooks/test/twilio:phone:main:15551234567/sms'
      );
    });

    describe('webhook paths', () => {
      async function forward(localPath: string, subpath?: string[]) {
        const openhabId = new Types.ObjectId();
        webhookRepo.findByUuid.resolves({
          _id: new Types.ObjectId(),
          uuid: 'valid-uuid',
          openhab: openhabId,
          localPath,
          createdAt: new Date(),
          expiresAt: new Date(Date.now() + 86400000),
        });
        openhabRepo.findById.resolves({ _id: openhabId, uuid: 'openhab-uuid' });
        mockRedis.get.resolves(JSON.stringify({ serverAddress: 'server1:3000', connectionId: 'conn-1' }));

        const req = { params: { uuid: 'valid-uuid', subpath } } as unknown as Request;
        const status = sinon.stub().returnsThis();
        const json = sinon.stub();
        const next = sinon.spy();
        await createMiddleware()(req, { status, json } as unknown as Response, next);
        return { req, status, json, next };
      }

      const forwarded: Array<[string, string[] | undefined, string]> = [
        ['/twilio/callback', ['twilio:phone:main:15551234567'], '/twilio/callback/twilio:phone:main:15551234567'],
        ['/twilio/callback', ['media', 'c0ffee-1234'], '/twilio/callback/media/c0ffee-1234'],
        ['/plivo/callback', ['plivo:account:home', 'sms'], '/plivo/callback/plivo:account:home/sms'],
        ['/rachio/webhook/cloud/7d3f0c1e-1b2a-4c5d-8e9f-0a1b2c3d4e5f', undefined,
          '/rachio/webhook/cloud/7d3f0c1e-1b2a-4c5d-8e9f-0a1b2c3d4e5f'],
        ['/netatmo/webhook/home/2b6e1a40-9f3c-4d2e-a1b0-5c6d7e8f9a0b', undefined,
          '/netatmo/webhook/home/2b6e1a40-9f3c-4d2e-a1b0-5c6d7e8f9a0b'],
        ['/mcp', ['.well-known', 'oauth-protected-resource'], '/mcp/.well-known/oauth-protected-resource'],
        ['/mcp/', ['oauth', 'token'], '/mcp/oauth/token'],
        ['/twilio/callback', ['sms', ''], '/twilio/callback/sms/'],
        ['/twilio/callback', ['a?b'], '/twilio/callback/a%3Fb'],
        ['/twilio/callback', ['a#b'], '/twilio/callback/a%23b'],
        ['/twilio/callback', ['a b'], '/twilio/callback/a%20b'],
        ['/twilio/callback', ['€'], '/twilio/callback/%E2%82%AC'],
        ['/twilio/callback', ["a@b$c&d+e,f=g!h'i(j)k*l~m"], "/twilio/callback/a@b$c&d+e,f=g!h'i(j)k*l~m"],
        ['/' + 'a'.repeat(511), undefined, '/' + 'a'.repeat(511)],
      ];

      forwarded.forEach(([localPath, subpath, expected]) => {
        it(`should forward ${JSON.stringify(subpath ?? [])} under ${localPath} as ${expected}`, async () => {
          const { req, next, status } = await forward(localPath, subpath);

          expect(status.called).to.be.false;
          expect(next.calledOnce).to.be.true;
          expect(req.webhookLocalPath).to.equal(expected);
        });
      });

      const refusedSubpaths: string[][] = [
        ['..'],
        ['..', '..', 'x'],
        ['sms', '..'],
        ['.', 'sms'],
        ['', 'sms'],
        ['sms', '', 'x'],
        ['../x'],
        ['..\\x'],
        ['..;', 'x'],
        ['sms;x=1'],
        ['%2e%2e', 'x'],
        ['%3F'],
        ['a\u0000b'],
        ['a\r\nb'],
        ['a\tb'],
        ['a\u007fb'],
        ['a\u0085b'],
      ];

      it('should refuse a sub-path given as a single string containing a slash', async () => {
        const { status, next } = await forward('/twilio/callback', 'sms/x' as unknown as string[]);

        expect(status.calledWith(400)).to.be.true;
        expect(next.called).to.be.false;
      });

      refusedSubpaths.forEach((subpath) => {
        it(`should refuse sub-path ${JSON.stringify(subpath)}`, async () => {
          const { status, json, next } = await forward('/twilio/callback', subpath);

          expect(status.calledWith(400)).to.be.true;
          expect(json.calledWithMatch({ error: 'Invalid webhook path' })).to.be.true;
          expect(next.called).to.be.false;
          expect(webhookRepo.findByUuid.called).to.be.false;
        });
      });

      const refusedLocalPaths = [
        'twilio/callback',
        '/',
        '//twilio',
        '/twilio//callback',
        '/twilio/./callback',
        '/twilio/../x',
        '/twilio/..',
        '/twilio\\callback',
        '/twilio;x/callback',
        '/twilio/%2e%2e',
        '/twilio?x=1',
        '/twilio#x',
        '/twilio callback',
        '/twilio\u0000',
        '/twilio/caf\u00e9',
        '/' + 'a'.repeat(512),
      ];

      refusedLocalPaths.forEach((localPath) => {
        it(`should refuse a stored localPath of ${JSON.stringify(localPath)}`, async () => {
          const { req, status, json, next } = await forward(localPath, ['sms']);

          expect(status.calledWith(400)).to.be.true;
          expect(json.calledWithMatch({ error: 'Invalid webhook path' })).to.be.true;
          expect(next.called).to.be.false;
          expect(req.webhookLocalPath).to.be.undefined;
        });
      });
    });

    describe('webhook paths as Express decodes them', () => {
      let server: http.Server;
      let port: number;

      before(async () => {
        const app = express();
        const middleware = createSetOpenhabForWebhook(
          {
            findByUuid: async () => ({
              _id: new Types.ObjectId(),
              uuid: 'hook-uuid',
              openhab: new Types.ObjectId(),
              localPath: '/twilio/callback',
              createdAt: new Date(),
              expiresAt: new Date(Date.now() + 86400000),
            }),
          },
          { findById: async (id) => ({ _id: new Types.ObjectId(id), uuid: 'openhab-uuid' }) as any },
          { get: async () => JSON.stringify({ serverAddress: 'server1:3000' }) } as any,
          { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as any
        );
        const respond: RequestHandler = (req, res) => {
          res.json({ path: req.webhookLocalPath, query: req.query });
        };
        app.all('/api/hooks/:uuid', middleware, respond);
        app.all('/api/hooks/:uuid/{*subpath}', middleware, respond);

        server = http.createServer(app);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        port = (server.address() as AddressInfo).port;
      });

      after(() => {
        server.close();
      });

      // Uses http.request because it sends the path exactly as given.
      function send(path: string): Promise<{ status: number; body: any }> {
        return new Promise((resolve, reject) => {
          const req = http.request({ host: '127.0.0.1', port, path, method: 'POST' }, (res) => {
            let data = '';
            res.on('data', (chunk) => (data += chunk));
            res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(data) }));
          });
          req.on('error', reject);
          req.end();
        });
      }

      const forwarded: Array<[string, string]> = [
        ['/api/hooks/hook-uuid', '/twilio/callback'],
        ['/api/hooks/hook-uuid/', '/twilio/callback'],
        ['/api/hooks/hook-uuid/twilio:phone:main/sms', '/twilio/callback/twilio:phone:main/sms'],
        ['/api/hooks/hook-uuid/twilio%3Aphone%3Amain', '/twilio/callback/twilio:phone:main'],
        ['/api/hooks/hook-uuid/sms/', '/twilio/callback/sms/'],
        ['/api/hooks/hook-uuid/a%3Fb', '/twilio/callback/a%3Fb'],
        ['/api/hooks/hook-uuid/a%23b', '/twilio/callback/a%23b'],
        ['/api/hooks/hook-uuid/a%20b', '/twilio/callback/a%20b'],
        ['/api/hooks/hook-uuid/.well-known/oauth-protected-resource',
          '/twilio/callback/.well-known/oauth-protected-resource'],
      ];

      forwarded.forEach(([path, expected]) => {
        it(`should forward ${path} as ${expected}`, async () => {
          const { status, body } = await send(path);

          expect(status).to.equal(200);
          expect(body.path).to.equal(expected);
        });
      });

      it('should keep the query separate from the path', async () => {
        const { status, body } = await send('/api/hooks/hook-uuid/sms?From=%2B15551234567&Body=a%2Fb%3Fc');

        expect(status).to.equal(200);
        expect(body.path).to.equal('/twilio/callback/sms');
        expect(body.query).to.deep.equal({ From: '+15551234567', Body: 'a/b?c' });
      });

      [
        '/api/hooks/hook-uuid/../x',
        '/api/hooks/hook-uuid/./sms',
        '/api/hooks/hook-uuid/%2e%2e/x',
        '/api/hooks/hook-uuid/%2E%2E/x',
        '/api/hooks/hook-uuid/.%2e/x',
        '/api/hooks/hook-uuid/%2e/sms',
        '/api/hooks/hook-uuid/..%2fx',
        '/api/hooks/hook-uuid/sms%2fx',
        '/api/hooks/hook-uuid/..%5cx',
        '/api/hooks/hook-uuid/..;/x',
        '/api/hooks/hook-uuid/..%3b/x',
        '/api/hooks/hook-uuid/%252e%252e/x',
        '/api/hooks/hook-uuid/sms%25',
        '/api/hooks/hook-uuid//sms',
        '/api/hooks/hook-uuid/sms//x',
        '/api/hooks/hook-uuid/a%00b',
        '/api/hooks/hook-uuid/a%0d%0ab',
      ].forEach((path) => {
        it(`should refuse ${path}`, async () => {
          const { status, body } = await send(path);

          expect(status).to.equal(400);
          expect(body).to.deep.equal({ error: 'Invalid webhook path' });
        });
      });
    });

    it('should return 500 on unexpected error', async () => {
      const middleware = createMiddleware();
      webhookRepo.findByUuid.rejects(new Error('DB failure'));

      const req = { params: { uuid: 'some-uuid' } } as unknown as Request;
      const statusStub = sinon.stub().returnsThis();
      const jsonStub = sinon.stub();
      const res = { status: statusStub, json: jsonStub } as unknown as Response;
      const next = sinon.spy();

      await middleware(req, res, next);

      expect(statusStub.calledWith(500)).to.be.true;
      expect(jsonStub.calledWithMatch({ error: 'Internal server error' })).to.be.true;
    });
  });

  describe('createBodySizeLimit', () => {
    it('should reject when Content-Length exceeds limit', () => {
      const middleware = createBodySizeLimit(1024);

      const req = {
        headers: { 'content-length': '2048' },
        on: sinon.stub(),
      } as unknown as Request;
      const statusStub = sinon.stub().returnsThis();
      const jsonStub = sinon.stub();
      const res = { status: statusStub, json: jsonStub } as unknown as Response;
      const next = sinon.spy();

      middleware(req, res, next);

      expect(statusStub.calledWith(413)).to.be.true;
      expect(jsonStub.calledWithMatch({ error: 'Request body too large' })).to.be.true;
      expect(next.called).to.be.false;
    });

    it('should allow requests within Content-Length limit', () => {
      const middleware = createBodySizeLimit(1024);

      const req = new EventEmitter() as unknown as Request;
      (req as any).headers = { 'content-length': '512' };
      const statusStub = sinon.stub().returnsThis();
      const jsonStub = sinon.stub();
      const res = { status: statusStub, json: jsonStub } as unknown as Response;
      const next = sinon.spy();

      middleware(req, res, next);

      expect(next.calledOnce).to.be.true;
      expect(statusStub.called).to.be.false;
    });

    it('should reject when streamed data exceeds limit', () => {
      const middleware = createBodySizeLimit(10);

      const req = new EventEmitter() as unknown as Request;
      (req as any).headers = {};
      (req as any).destroy = sinon.stub();
      const statusStub = sinon.stub().returnsThis();
      const jsonStub = sinon.stub();
      const res = {
        status: statusStub,
        json: jsonStub,
        headersSent: false,
      } as unknown as Response;
      const next = sinon.spy();

      middleware(req, res, next);
      expect(next.calledOnce).to.be.true;

      // Emit data that exceeds the limit
      (req as any).emit('data', Buffer.alloc(15));

      expect((req as any).destroy.calledOnce).to.be.true;
      expect(statusStub.calledWith(413)).to.be.true;
    });

    it('should allow requests without Content-Length header', () => {
      const middleware = createBodySizeLimit(1024);

      const req = new EventEmitter() as unknown as Request;
      (req as any).headers = {};
      const next = sinon.spy();

      middleware(req, {} as Response, next);

      expect(next.calledOnce).to.be.true;
    });
  });
  describe('well-known OAuth metadata routing', () => {
    function reqWith(doc: string, localPath?: string): Request {
      return { params: { doc }, webhookLocalPath: localPath } as unknown as Request;
    }

    ['oauth-authorization-server', 'oauth-protected-resource', 'openid-configuration'].forEach((doc) => {
      it(`should pass ${doc} through`, () => {
        const next = sinon.spy();

        requireWellKnownDoc(reqWith(doc), {} as Response, next);

        expect(next.calledOnceWithExactly()).to.be.true;
      });
    });

    it('should skip the route for an unknown document', () => {
      const next = sinon.spy();

      requireWellKnownDoc(reqWith('jwks.json'), {} as Response, next);

      expect(next.calledOnceWithExactly('route')).to.be.true;
    });

    it('should skip the route when no document is given', () => {
      const next = sinon.spy();

      requireWellKnownDoc({ params: {} } as unknown as Request, {} as Response, next);

      expect(next.calledOnceWithExactly('route')).to.be.true;
    });

    it('should not allow path traversal out of the webhook path', () => {
      const next = sinon.spy();

      requireWellKnownDoc(reqWith('../../rest/items'), {} as Response, next);

      expect(next.calledOnceWithExactly('route')).to.be.true;
    });

    it('should append the document to the resolved webhook path', () => {
      const req = reqWith('oauth-authorization-server', '/mcp');
      const next = sinon.spy();

      appendWellKnownPath(req, {} as Response, next);

      expect(req.webhookLocalPath).to.equal('/mcp/.well-known/oauth-authorization-server');
      expect(next.calledOnceWithExactly()).to.be.true;
    });

    it('should append to a nested webhook path', () => {
      const req = reqWith('oauth-protected-resource', '/rest/hooks/test');
      const next = sinon.spy();

      appendWellKnownPath(req, {} as Response, next);

      expect(req.webhookLocalPath).to.equal('/rest/hooks/test/.well-known/oauth-protected-resource');
      expect(next.calledOnceWithExactly()).to.be.true;
    });

    it('should not double up the separator when localPath ends in a slash', () => {
      const req = reqWith('oauth-authorization-server', '/mcp/');
      const next = sinon.spy();

      appendWellKnownPath(req, {} as Response, next);

      expect(req.webhookLocalPath).to.equal('/mcp/.well-known/oauth-authorization-server');
      expect(next.calledOnceWithExactly()).to.be.true;
    });

    it('should skip the route when reused without a resolved webhook path', () => {
      const req = reqWith('oauth-authorization-server');
      const next = sinon.spy();

      appendWellKnownPath(req, {} as Response, next);

      expect(req.webhookLocalPath).to.be.undefined;
      expect(next.calledOnceWithExactly('route')).to.be.true;
    });

    it('should skip the route when reused without requireWellKnownDoc', () => {
      const req = reqWith('../../rest/items', '/mcp');
      const next = sinon.spy();

      appendWellKnownPath(req, {} as Response, next);

      expect(req.webhookLocalPath).to.equal('/mcp');
      expect(next.calledOnceWithExactly('route')).to.be.true;
    });
  });
});
