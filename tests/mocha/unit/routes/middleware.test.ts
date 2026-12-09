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

import { EventEmitter } from 'events';
import http from 'http';
import net from 'net';
import type { AddressInfo } from 'net';
import { expect } from 'chai';
import sinon from 'sinon';
import type { Request, Response, NextFunction } from 'express';
import {
  createMiddleware,
  invalidateConnectionCache,
} from '../../../../src/routes/middleware';
import type { MiddlewareDependencies } from '../../../../src/routes/middleware';
import { openhabCache, invalidateOpenhabCache } from '../../../../src/lib/lookup-caches';
import { createUpgradeHandler } from '../../../../src/lib/websocket-upgrade';

describe('Route Middleware', () => {
  let deps: MiddlewareDependencies;
  let mockRedis: {
    get: sinon.SinonStub;
  };
  let mockLogger: {
    debug: sinon.SinonStub;
    info: sinon.SinonStub;
    warn: sinon.SinonStub;
    error: sinon.SinonStub;
  };
  let mockSystemConfig: MiddlewareDependencies['systemConfig'];

  beforeEach(() => {
    mockRedis = {
      get: sinon.stub(),
    };

    mockLogger = {
      debug: sinon.stub(),
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
    };

    mockSystemConfig = {
      getInternalAddress: () => 'server1.internal:3000',
      getBaseURL: () => 'https://localhost',
      getHost: () => 'localhost',
      getPort: () => 3000,
      getProxyHost: () => 'proxy.local',
      getProxyPort: () => 8080,
      getProxyURL: () => 'https://proxy.local',
      getBrowserProxyHost: () => undefined,
      getBrowserProxyURL: () => undefined,
    };

    deps = {
      redis: mockRedis as unknown as MiddlewareDependencies['redis'],
      logger: mockLogger as unknown as MiddlewareDependencies['logger'],
      systemConfig: mockSystemConfig,
    };

    // Clear connection cache before each test
    // We'll invalidate a known key to ensure clean state
    invalidateConnectionCache('test-openhab-id');
  });

  afterEach(() => {
    sinon.restore();
  });

  describe('Connection Cache', () => {
    it('should cache connection info on first lookup', async () => {
      const middleware = createMiddleware(deps);
      const openhabId = 'cache-test-' + Date.now();

      // Mock Redis returning connection info
      const connectionInfo = {
        serverAddress: 'server1.internal',
        connectionId: 'conn-123',
        openhabVersion: '4.1.0',
      };
      mockRedis.get.resolves(JSON.stringify(connectionInfo));

      const mockOpenhab = {
        _id: { toString: () => openhabId },
        uuid: 'test-uuid',
        last_online: new Date(),
      };

      const mockUser = {
        getOpenhab: sinon.stub().resolves(mockOpenhab),
      };

      const mockReq = {
        isAuthenticated: () => true,
        user: mockUser,
      } as unknown as Request;

      const mockRes = {
        locals: {},
        status: sinon.stub().returnsThis(),
        json: sinon.stub(),
      } as unknown as Response;

      const nextSpy = sinon.spy();

      // First call - should hit Redis
      await new Promise<void>((resolve) => {
        middleware.setOpenhab(mockReq, mockRes, (() => {
          nextSpy();
          resolve();
        }) as NextFunction);
      });

      expect(mockRedis.get.calledOnce).to.be.true;
      expect(nextSpy.calledOnce).to.be.true;

      // Second call - should hit cache
      const mockReq2 = {
        isAuthenticated: () => true,
        user: mockUser,
      } as unknown as Request;

      const mockRes2 = {
        locals: {},
        status: sinon.stub().returnsThis(),
        json: sinon.stub(),
      } as unknown as Response;

      const nextSpy2 = sinon.spy();

      await new Promise<void>((resolve) => {
        middleware.setOpenhab(mockReq2, mockRes2, (() => {
          nextSpy2();
          resolve();
        }) as NextFunction);
      });

      // Redis should still only have been called once (cached)
      expect(mockRedis.get.calledOnce).to.be.true;
      expect(nextSpy2.calledOnce).to.be.true;
    });

    it('should invalidate cache when invalidateConnectionCache is called', async () => {
      const middleware = createMiddleware(deps);
      const openhabId = 'invalidate-test-' + Date.now();

      const connectionInfo = {
        serverAddress: 'server1.internal',
        connectionId: 'conn-123',
        openhabVersion: '4.1.0',
      };
      mockRedis.get.resolves(JSON.stringify(connectionInfo));

      const mockOpenhab = {
        _id: { toString: () => openhabId },
        uuid: 'test-uuid',
        last_online: new Date(),
      };

      const mockUser = {
        getOpenhab: sinon.stub().resolves(mockOpenhab),
      };

      const createMockReq = () =>
        ({
          isAuthenticated: () => true,
          user: mockUser,
        }) as unknown as Request;

      const createMockRes = () =>
        ({
          locals: {},
          status: sinon.stub().returnsThis(),
          json: sinon.stub(),
        }) as unknown as Response;

      // First call - populates cache
      await new Promise<void>((resolve) => {
        middleware.setOpenhab(createMockReq(), createMockRes(), resolve as NextFunction);
      });

      expect(mockRedis.get.calledOnce).to.be.true;

      // Invalidate the cache
      invalidateConnectionCache(openhabId);

      // Third call - should hit Redis again (cache was invalidated)
      await new Promise<void>((resolve) => {
        middleware.setOpenhab(createMockReq(), createMockRes(), resolve as NextFunction);
      });

      // Redis should have been called twice now
      expect(mockRedis.get.calledTwice).to.be.true;
    });

    it('should cache offline status (null connection info)', async () => {
      const middleware = createMiddleware(deps);
      const openhabId = 'offline-cache-test-' + Date.now();

      // Mock Redis returning null (offline)
      mockRedis.get.resolves(null);

      const mockOpenhab = {
        _id: { toString: () => openhabId },
        uuid: 'test-uuid',
        last_online: new Date(),
      };

      const mockUser = {
        getOpenhab: sinon.stub().resolves(mockOpenhab),
      };

      const createMockReq = () =>
        ({
          isAuthenticated: () => true,
          user: mockUser,
        }) as unknown as Request;

      const createMockRes = () =>
        ({
          locals: {},
          status: sinon.stub().returnsThis(),
          json: sinon.stub(),
        }) as unknown as Response;

      // First call
      let res1 = createMockRes();
      await new Promise<void>((resolve) => {
        middleware.setOpenhab(createMockReq(), res1, resolve as NextFunction);
      });

      expect(mockRedis.get.calledOnce).to.be.true;
      expect(res1.locals['openhabstatus']).to.equal('offline');

      // Second call - should hit cache
      let res2 = createMockRes();
      await new Promise<void>((resolve) => {
        middleware.setOpenhab(createMockReq(), res2, resolve as NextFunction);
      });

      // Redis should still only have been called once
      expect(mockRedis.get.calledOnce).to.be.true;
      expect(res2.locals['openhabstatus']).to.equal('offline');
    });

    it('should not cache Redis errors', async () => {
      const middleware = createMiddleware(deps);
      const openhabId = 'error-cache-test-' + Date.now();

      // First call - Redis error
      mockRedis.get.rejects(new Error('Redis connection failed'));

      const mockOpenhab = {
        _id: { toString: () => openhabId },
        uuid: 'test-uuid',
        last_online: new Date(),
      };

      const mockUser = {
        getOpenhab: sinon.stub().resolves(mockOpenhab),
      };

      const createMockReq = () =>
        ({
          isAuthenticated: () => true,
          user: mockUser,
        }) as unknown as Request;

      const createMockRes = () =>
        ({
          locals: {},
          status: sinon.stub().returnsThis(),
          json: sinon.stub(),
        }) as unknown as Response;

      // First call - error
      await new Promise<void>((resolve) => {
        middleware.setOpenhab(createMockReq(), createMockRes(), resolve as NextFunction);
      });

      expect(mockRedis.get.calledOnce).to.be.true;

      // Second call - should try Redis again (error not cached)
      mockRedis.get.resolves(null);
      await new Promise<void>((resolve) => {
        middleware.setOpenhab(createMockReq(), createMockRes(), resolve as NextFunction);
      });

      // Redis should have been called twice
      expect(mockRedis.get.calledTwice).to.be.true;
    });

  });

  describe('openHAB Lookup Cache', () => {
    const connectionInfo = {
      serverAddress: 'server1.internal',
      connectionId: 'conn-123',
      openhabVersion: '4.1.0',
    };

    const createMockRes = () =>
      ({
        locals: {},
        status: sinon.stub().returnsThis(),
        json: sinon.stub(),
      }) as unknown as Response;

    const runSetOpenhab = (
      middleware: ReturnType<typeof createMiddleware>,
      user: unknown
    ): Promise<Response> => {
      const res = createMockRes();
      const req = {
        isAuthenticated: () => true,
        user,
      } as unknown as Request;

      return new Promise<Response>((resolve) => {
        middleware.setOpenhab(req, res, (() => resolve(res)) as NextFunction);
      });
    };

    beforeEach(() => {
      openhabCache.clear();
      mockRedis.get.resolves(JSON.stringify(connectionInfo));
    });

    it('looks up the openHAB only once for repeated requests', async () => {
      const middleware = createMiddleware(deps);
      const accountId = 'account-' + Date.now();
      const getOpenhab = sinon.stub().resolves({
        _id: { toString: () => 'openhab-1' },
        uuid: 'test-uuid',
        last_online: new Date(),
      });
      const user = { account: accountId, getOpenhab };

      await runSetOpenhab(middleware, user);
      await runSetOpenhab(middleware, user);
      await runSetOpenhab(middleware, user);

      expect(getOpenhab.calledOnce).to.be.true;
    });

    it('still populates req.openhab and locals from the cache', async () => {
      const middleware = createMiddleware(deps);
      const accountId = 'account-locals-' + Date.now();
      const openhab = {
        _id: { toString: () => 'openhab-2' },
        uuid: 'cached-uuid',
        last_online: new Date(),
      };
      const user = { account: accountId, getOpenhab: sinon.stub().resolves(openhab) };

      await runSetOpenhab(middleware, user);
      const res = await runSetOpenhab(middleware, user);

      expect(res.locals['openhab']).to.equal(openhab);
      expect(res.locals['openhabstatus']).to.equal('online');
    });

    it('shares one entry between users on the same account', async () => {
      const middleware = createMiddleware(deps);
      const accountId = 'account-shared-' + Date.now();
      const openhab = {
        _id: { toString: () => 'openhab-3' },
        uuid: 'test-uuid',
        last_online: new Date(),
      };
      const firstUser = { account: accountId, getOpenhab: sinon.stub().resolves(openhab) };
      const secondUser = { account: accountId, getOpenhab: sinon.stub().resolves(openhab) };

      await runSetOpenhab(middleware, firstUser);
      await runSetOpenhab(middleware, secondUser);

      expect(secondUser.getOpenhab.called).to.be.false;
    });

    it('looks up again after the account is invalidated', async () => {
      const middleware = createMiddleware(deps);
      const accountId = 'account-invalidate-' + Date.now();
      const getOpenhab = sinon.stub().resolves({
        _id: { toString: () => 'openhab-4' },
        uuid: 'test-uuid',
        last_online: new Date(),
      });
      const user = { account: accountId, getOpenhab };

      await runSetOpenhab(middleware, user);
      invalidateOpenhabCache(accountId);
      await runSetOpenhab(middleware, user);

      expect(getOpenhab.calledTwice).to.be.true;
    });

    it('does not cache across different accounts', async () => {
      const middleware = createMiddleware(deps);
      const stamp = Date.now();
      const openhab = {
        _id: { toString: () => 'openhab-5' },
        uuid: 'test-uuid',
        last_online: new Date(),
      };
      const firstUser = { account: 'account-a-' + stamp, getOpenhab: sinon.stub().resolves(openhab) };
      const secondUser = { account: 'account-b-' + stamp, getOpenhab: sinon.stub().resolves(openhab) };

      await runSetOpenhab(middleware, firstUser);
      await runSetOpenhab(middleware, secondUser);

      expect(secondUser.getOpenhab.calledOnce).to.be.true;
    });

    it('does not cache a missing openHAB', async () => {
      const middleware = createMiddleware(deps);
      const accountId = 'account-missing-' + Date.now();
      const getOpenhab = sinon.stub().resolves(null);
      const user = { account: accountId, getOpenhab };

      const res = createMockRes();
      const req = { isAuthenticated: () => true, user } as unknown as Request;
      middleware.setOpenhab(req, res, sinon.spy() as NextFunction);
      await new Promise((resolve) => setImmediate(resolve));

      expect(openhabCache.get(accountId)).to.be.undefined;
    });

    it('issues one lookup for a burst of concurrent requests', async () => {
      const middleware = createMiddleware(deps);
      const accountId = 'account-burst-' + Date.now();
      let resolveLookup: (value: unknown) => void = () => {};
      const getOpenhab = sinon.stub().callsFake(
        () => new Promise((resolve) => { resolveLookup = resolve; })
      );
      const user = { account: accountId, getOpenhab };

      // 90 assets arriving together on a cold cache, as HTTP/2 delivers them
      const burst = Promise.all(
        Array.from({ length: 90 }, () => runSetOpenhab(middleware, user))
      );
      resolveLookup({
        _id: { toString: () => 'openhab-burst' },
        uuid: 'test-uuid',
        last_online: new Date(),
      });
      await burst;

      expect(getOpenhab.calledOnce).to.be.true;
    });

    it('falls back to a lookup when the user has no account', async () => {
      const middleware = createMiddleware(deps);
      const getOpenhab = sinon.stub().resolves({
        _id: { toString: () => 'openhab-6' },
        uuid: 'test-uuid',
        last_online: new Date(),
      });
      const user = { getOpenhab };

      await runSetOpenhab(middleware, user);
      await runSetOpenhab(middleware, user);

      expect(getOpenhab.calledTwice).to.be.true;
    });
  });

  describe('ensureServer', () => {
    it('should return offline error when no server address', () => {
      const middleware = createMiddleware(deps);

      const mockReq = {
        connectionInfo: {},
      } as unknown as Request;

      const writeHeadStub = sinon.stub();
      const endStub = sinon.stub();
      const mockRes = {
        writeHead: writeHeadStub,
        end: endStub,
      } as unknown as Response;

      const nextSpy = sinon.spy();

      middleware.ensureServer(mockReq, mockRes, nextSpy);

      expect(writeHeadStub.calledWith(500, 'openHAB is offline')).to.be.true;
      expect(endStub.calledWith('openHAB is offline')).to.be.true;
      expect(nextSpy.called).to.be.false;
    });

    it('should internal-proxy to correct server when on wrong server', () => {
      const middleware = createMiddleware(deps);

      const mockReq = {
        connectionInfo: {
          serverAddress: 'server2.internal:3001',
        },
        originalUrl: '/rest/items?type=Switch',
        path: '/rest/items',
        method: 'GET',
        headers: { host: 'myopenhab.org' },
        rawBody: undefined,
      } as unknown as Request;

      const mockRes = { on: sinon.stub() } as unknown as Response;
      const nextSpy = sinon.spy();

      const mockProxyReq = {
        on: sinon.stub().returnsThis(),
        end: sinon.stub(),
      };
      const requestStub = sinon.stub(http, 'request').returns(
        mockProxyReq as unknown as http.ClientRequest
      );

      middleware.ensureServer(mockReq, mockRes, nextSpy);

      expect(requestStub.calledOnce).to.be.true;
      const opts = requestStub.firstCall.args[0] as http.RequestOptions;
      expect(opts.hostname).to.equal('server2.internal');
      expect(opts.port).to.equal(3001);
      expect(opts.path).to.equal('/rest/items?type=Switch');
      expect(opts.method).to.equal('GET');
      expect(mockProxyReq.end.calledOnce).to.be.true;
      expect(nextSpy.called).to.be.false;
    });

    it('should send body when rawBody is present', () => {
      const middleware = createMiddleware(deps);

      const mockReq = {
        connectionInfo: {
          serverAddress: 'server2.internal:3001',
        },
        originalUrl: '/rest/items/Switch1',
        path: '/rest/items/Switch1',
        method: 'POST',
        headers: { host: 'myopenhab.org', 'content-type': 'text/plain' },
        rawBody: 'ON',
      } as unknown as Request;

      const mockRes = { on: sinon.stub() } as unknown as Response;
      const nextSpy = sinon.spy();

      const mockProxyReq = {
        on: sinon.stub().returnsThis(),
        end: sinon.stub(),
      };
      sinon.stub(http, 'request').returns(
        mockProxyReq as unknown as http.ClientRequest
      );

      middleware.ensureServer(mockReq, mockRes, nextSpy);

      expect(mockProxyReq.end.calledWith('ON')).to.be.true;
    });

    it('should set CloudServer cookie and call next when on correct server', () => {
      const middleware = createMiddleware(deps);

      const mockReq = {
        connectionInfo: {
          serverAddress: 'server1.internal:3000',
        },
        path: '/rest/items',
      } as unknown as Request;

      const cookieStub = sinon.stub();
      const mockRes = {
        cookie: cookieStub,
      } as unknown as Response;

      const nextSpy = sinon.spy();

      middleware.ensureServer(mockReq, mockRes, nextSpy);

      expect(cookieStub.calledWith('CloudServer', 'server1.internal:3000')).to.be.true;
      expect(nextSpy.calledOnce).to.be.true;
    });
  });

  describe('ensureServer WebSocket upgrades', () => {
    const HANDSHAKE =
      'GET /ws/foo HTTP/1.1\r\n'
      + 'Host: myopenhab.org\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
      + 'Sec-WebSocket-Version: 13\r\n\r\n';

    const UPGRADE_RESPONSE =
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + 'Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n';

    interface Node {
      port: number;
      // Server-side sockets, in the order the server accepted them
      sockets: net.Socket[];
    }

    let servers: http.Server[] = [];
    let serverSockets: net.Socket[] = [];

    const listen = (server: http.Server): Promise<Node> => {
      const sockets: net.Socket[] = [];
      servers.push(server);
      server.on('connection', (socket: net.Socket) => {
        sockets.push(socket);
        serverSockets.push(socket);
      });
      return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          resolve({ port: (server.address() as AddressInfo).port, sockets });
        });
      });
    };

    const whenClosed = (socket: net.Socket): Promise<void> =>
      new Promise((resolve) => {
        if (socket.destroyed) {
          resolve();
        } else {
          socket.once('close', () => resolve());
        }
      });

    // The front node is done with a target socket once it sends FIN or
    // closes. Target sockets allow half-open, so 'end' alone may be all
    // the target sees.
    const whenReleased = (socket: net.Socket): Promise<void> =>
      new Promise((resolve) => {
        if (socket.destroyed || socket.readableEnded) {
          resolve();
        } else {
          socket.once('end', () => resolve());
          socket.once('close', () => resolve());
        }
      });

    const waitFor = async (check: () => boolean): Promise<void> => {
      while (!check()) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };

    // Echoes back whatever the tunnel carries, so the test can prove both
    // directions are wired up.
    const echoFrames = (socket: net.Socket) => {
      socket.on('data', (chunk: Buffer) => {
        socket.write(Buffer.concat([Buffer.from('echo:'), chunk]));
      });
    };

    // Node holding the openHAB connection: hands each upgrade socket to respond.
    const startTargetNode = (respond: (socket: net.Socket) => void): Promise<Node> => {
      const server = http.createServer();
      server.on('upgrade', (_req, socket) => {
        socket.on('error', () => undefined);
        respond(socket as net.Socket);
      });
      return listen(server);
    };

    // Front node with no openHAB connection, so ensureServer proxies onwards.
    // Wired like app.ts: plain requests go straight to the middleware, upgrades
    // through createUpgradeHandler.
    const startFrontNode = (targetPort: number): Promise<Node> => {
      const middleware = createMiddleware(deps);
      const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
        (req as unknown as Request).connectionInfo = {
          serverAddress: `127.0.0.1:${targetPort}`,
        };
        middleware.ensureServer(
          req as unknown as Request,
          res as unknown as Response,
          (() => {}) as NextFunction
        );
      };
      const server = http.createServer(handler);
      server.on('upgrade', createUpgradeHandler(handler, '/socket.io', mockLogger));
      return listen(server);
    };

    // Sends a raw request, waits for the 101, then round-trips a frame.
    const openTunnel = (port: number, request: string): Promise<string> =>
      new Promise((resolve, reject) => {
        const client = net.connect(port, '127.0.0.1');
        let received = '';
        let sentFrame = false;

        client.on('data', (chunk: Buffer) => {
          received += chunk.toString();
          if (!sentFrame && received.includes('\r\n\r\n')) {
            sentFrame = true;
            client.write('hello');
          } else if (sentFrame && received.includes('echo:hello')) {
            client.destroy();
            resolve(received);
          }
        });
        client.on('error', reject);
        client.on('close', () => reject(new Error(`socket closed early: ${received}`)));
        client.write(request);
      });

    // Sends a raw request and resolves with everything received once the
    // server closes the connection.
    const exchange = (port: number, request: string): Promise<string> =>
      new Promise((resolve, reject) => {
        const client = net.connect(port, '127.0.0.1');
        let received = '';
        client.on('data', (chunk: Buffer) => {
          received += chunk.toString();
        });
        client.on('close', () => resolve(received));
        client.on('error', reject);
        client.write(request);
      });

    // Upgraded sockets are no longer tracked by their server, so
    // closeAllConnections() would not reach a tunnel that failed to tear
    // itself down. Destroy every accepted socket directly.
    afterEach(() => {
      for (const socket of serverSockets) {
        socket.destroy();
      }
      for (const server of servers) {
        server.close();
      }
      servers = [];
      serverSockets = [];
    });

    it('tunnels an upgrade that arrives on the HTTP upgrade event', async () => {
      const target = await startTargetNode((socket) => {
        socket.write(UPGRADE_RESPONSE);
        echoFrames(socket);
      });
      const front = await startFrontNode(target.port);

      const received = await openTunnel(front.port, HANDSHAKE);

      expect(received).to.contain('101 Switching Protocols');
      expect(received).to.contain('Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
      expect(received).to.contain('echo:hello');
    });

    it('tunnels an upgrade whose hop-by-hop headers were stripped', async () => {
      // No Upgrade/Connection headers, so both nodes see a plain request and
      // detect the upgrade from the sec-websocket-* headers instead.
      const targetServer = http.createServer((_req, res) => {
        const socket = res.socket as net.Socket;
        socket.removeAllListeners('data');
        res.detachSocket(socket);
        socket.write(UPGRADE_RESPONSE);
        echoFrames(socket);
      });
      const target = await listen(targetServer);
      const front = await startFrontNode(target.port);

      const received = await openTunnel(
        front.port,
        'GET /ws/foo HTTP/1.1\r\n'
        + 'Host: myopenhab.org\r\n'
        + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
        + 'Sec-WebSocket-Version: 13\r\n\r\n'
      );

      expect(received).to.contain('101 Switching Protocols');
      expect(received).to.contain('echo:hello');
    });

    it('relays the target node\'s Set-Cookie so affinity is corrected', async () => {
      const target = await startTargetNode((socket) => {
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\n'
          + 'Upgrade: websocket\r\n'
          + 'Connection: Upgrade\r\n'
          + 'Set-Cookie: CloudServer=node2.internal%3A3001; Path=/; HttpOnly\r\n'
          + 'Set-Cookie: X-OPENHAB-AUTH-HEADER=true; Path=/\r\n\r\n'
        );
        echoFrames(socket);
      });
      const front = await startFrontNode(target.port);

      const received = await openTunnel(front.port, HANDSHAKE);

      // Both must survive — rawHeaders keeps duplicates that .headers collapses
      expect(received).to.contain('Set-Cookie: CloudServer=node2.internal%3A3001; Path=/; HttpOnly');
      expect(received).to.contain('Set-Cookie: X-OPENHAB-AUTH-HEADER=true; Path=/');
    });

    it('passes on frames the target sends in the same packet as its 101', async () => {
      const target = await startTargetNode((socket) => {
        socket.write(UPGRADE_RESPONSE + 'EARLY');
      });
      const front = await startFrontNode(target.port);

      const received = await new Promise<string>((resolve, reject) => {
        const client = net.connect(front.port, '127.0.0.1');
        let data = '';
        client.on('data', (chunk: Buffer) => {
          data += chunk.toString();
          if (data.includes('\r\n\r\nEARLY')) {
            client.destroy();
            resolve(data);
          }
        });
        client.on('error', reject);
        client.write(HANDSHAKE);
      });

      expect(received).to.match(/^HTTP\/1\.1 101 /);
    });

    it('passes a refused handshake through and closes the connection', async () => {
      const target = await startTargetNode((socket) => {
        socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      });
      const front = await startFrontNode(target.port);

      const received = await exchange(front.port, HANDSHAKE);

      expect(received).to.match(/^HTTP\/1\.1 401 /);
      expect(mockLogger.info.calledWithMatch('Internal WebSocket proxy established')).to.be.false;
    });

    it('tears down both sockets when the client closes gracefully', async () => {
      const target = await startTargetNode((socket) => {
        socket.write(UPGRADE_RESPONSE);
        echoFrames(socket);
      });
      const front = await startFrontNode(target.port);

      // Half-close the client the way a browser does after a close frame: FIN
      // only. These sockets allow half-open, so without an 'end' teardown the
      // front node keeps its side writable, the client never sees a FIN back,
      // and this never resolves.
      await new Promise<void>((resolve, reject) => {
        const client = net.connect(front.port, '127.0.0.1');
        client.on('data', () => client.end());
        client.on('close', () => resolve());
        client.on('error', reject);
        client.write(HANDSHAKE);
      });

      await whenReleased(target.sockets[0]!);
    });

    it('closes the front node\'s side when the target node goes away', async () => {
      const target = await startTargetNode((socket) => {
        socket.write(UPGRADE_RESPONSE);
        socket.destroy();
      });
      const front = await startFrontNode(target.port);

      // allowHalfOpen: the client does not answer the FIN, so only the front
      // node's own teardown can close its socket.
      const client = net.connect({ port: front.port, host: '127.0.0.1', allowHalfOpen: true });
      let received = '';
      client.on('data', (chunk: Buffer) => {
        received += chunk.toString();
      });
      const ended = new Promise((resolve) => client.on('end', resolve));
      client.write(HANDSHAKE);

      await ended;
      await whenClosed(front.sockets[0]!);
      expect(received).to.contain('101 Switching Protocols');
      client.destroy();
    });

    it('does not retry when the client leaves mid-handshake', async () => {
      // Never answers, like an openHAB that is slow to accept the WebSocket
      const target = await startTargetNode(() => undefined);
      // A retry would find the same node again
      mockRedis.get.resolves(JSON.stringify({ serverAddress: `127.0.0.1:${target.port}` }));
      const front = await startFrontNode(target.port);

      const client = net.connect(front.port, '127.0.0.1');
      client.on('error', () => undefined);
      client.write(HANDSHAKE);
      await waitFor(() => target.sockets.length === 1);

      client.resetAndDestroy();
      await whenReleased(target.sockets[0]!);
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(target.sockets).to.have.length(1);
      expect(mockLogger.warn.calledWithMatch('retrying')).to.be.false;
    });

    it('closes the target\'s socket if the client is gone when the 101 arrives', async () => {
      const target = await startTargetNode((socket) => socket.write(UPGRADE_RESPONSE));
      const middleware = createMiddleware(deps);

      // The client socket died, but the response's 'close' has not fired yet
      const clientSocket = { destroyed: true, write: sinon.stub() };
      const res = Object.assign(new EventEmitter(), { socket: clientSocket, headersSent: false });
      const req = {
        method: 'GET',
        originalUrl: '/ws/foo',
        headers: {
          host: 'myopenhab.org',
          upgrade: 'websocket',
          connection: 'Upgrade',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'sec-websocket-version': '13',
        },
        connectionInfo: { serverAddress: `127.0.0.1:${target.port}` },
      };

      middleware.ensureServer(
        req as unknown as Request,
        res as unknown as Response,
        (() => {}) as NextFunction
      );
      await waitFor(() => target.sockets.length === 1);
      await whenReleased(target.sockets[0]!);

      expect(clientSocket.write.called).to.be.false;
    });
  });
});
