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

import http from 'http';
import net from 'net';
import type { AddressInfo } from 'net';
import { expect } from 'chai';
import sinon from 'sinon';
import {
  createUpgradeHandler,
  isUpgraded,
  takeOverSocket,
} from '../../../../src/lib/websocket-upgrade';
import { SocketServer } from '../../../../src/socket/socket-server';
import type {
  IUserRepositoryForSocket,
  IOpenhabRepositoryForSocket,
  IEventRepositoryForSocket,
  IWebhookRepositoryForSocket,
} from '../../../../src/socket/socket-server';
import type { ISocketSystemConfig } from '../../../../src/socket/types';
import type { INotificationService } from '../../../../src/types/notification';
import type { ConnectionManager } from '../../../../src/socket/connection-manager';

const UPGRADE_RESPONSE = 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n';

const HANDSHAKE =
  'Host: myopenhab.org\r\n'
  + 'Upgrade: websocket\r\n'
  + 'Connection: Upgrade\r\n'
  + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
  + 'Sec-WebSocket-Version: 13\r\n\r\n';

describe('websocket-upgrade', () => {
  describe('takeOverSocket', () => {
    it('detaches a live socket from its response and marks it upgraded', () => {
      const socket = new net.Socket();
      const res = {
        socket,
        detachSocket: sinon.stub(),
      } as unknown as http.ServerResponse;
      socket.on('data', () => undefined);

      expect(takeOverSocket(res)).to.equal(socket);
      expect(socket.listenerCount('data')).to.equal(0);
      expect((res.detachSocket as sinon.SinonStub).calledOnceWith(socket)).to.be.true;
      expect(isUpgraded(socket)).to.be.true;
      socket.destroy();
    });

    it('returns null once the client has gone', () => {
      const socket = new net.Socket();
      socket.destroy();
      const res = { socket, detachSocket: sinon.stub() } as unknown as http.ServerResponse;

      expect(takeOverSocket(res)).to.be.null;
      expect(isUpgraded(socket)).to.be.false;
    });
  });

  describe('createUpgradeHandler', () => {
    let server: http.Server;
    let serverSockets: net.Socket[];
    const logger = { debug: sinon.stub() };

    // Each test sets the app the handler hands /ws/ upgrades to.
    let app: (req: http.IncomingMessage, res: http.ServerResponse) => void;

    const start = async (handshakeTimeoutMs?: number): Promise<number> => {
      server = http.createServer();
      server.on('connection', (socket: net.Socket) => serverSockets.push(socket));
      server.on('upgrade', createUpgradeHandler((req, res) => app(req, res), '/socket.io', logger, handshakeTimeoutMs));
      return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
      });
    };

    // Collects everything the client receives and resolves when the server closes it.
    const connect = (port: number, path: string): { client: net.Socket; closed: Promise<string> } => {
      const client = net.connect(port, '127.0.0.1');
      client.on('error', () => undefined);
      let received = '';
      client.on('data', (chunk: Buffer) => {
        received += chunk.toString();
      });
      const closed = new Promise<string>((resolve) => client.on('close', () => resolve(received)));
      client.write(`GET ${path} HTTP/1.1\r\n${HANDSHAKE}`);
      return { client, closed };
    };

    const serverSocketClosed = (index = 0): Promise<void> =>
      new Promise((resolve) => {
        const socket = serverSockets[index]!;
        if (socket.destroyed) {
          resolve();
        } else {
          socket.on('close', () => resolve());
        }
      });

    beforeEach(() => {
      serverSockets = [];
      logger.debug.resetHistory();
      app = () => undefined;
    });

    // Upgraded sockets are no longer tracked by the server, so close them here.
    afterEach(() => {
      for (const socket of serverSockets) {
        socket.destroy();
      }
      server.close();
    });

    it('survives a client reset during a /ws/ handshake', async () => {
      const handshakeStarted = new Promise<void>((resolve) => {
        app = () => resolve(); // never answers, like a slow openHAB
      });
      const port = await start();
      const { client } = connect(port, '/ws/foo');
      await handshakeStarted;

      client.resetAndDestroy();
      await serverSocketClosed();
    });

    it('drops upgrades on other paths', async () => {
      const appSpy = sinon.spy();
      app = appSpy;
      const port = await start();

      const { closed } = connect(port, '/anything');
      expect(await closed).to.equal('');
      expect(appSpy.called).to.be.false;
    });

    it('leaves the Socket.IO path to engine.io', async () => {
      const appSpy = sinon.spy();
      app = appSpy;
      const port = await start();

      connect(port, '/socket.io/?EIO=4&transport=websocket');
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(appSpy.called).to.be.false;
      expect(serverSockets[0]!.destroyed).to.be.false;
    });

    it('closes the socket when the handshake ends without a 101', async () => {
      app = (_req, res) => {
        res.writeHead(401, { 'content-length': '0' });
        res.end();
      };
      const port = await start();

      const { closed } = connect(port, '/ws/foo');
      expect(await closed).to.match(/^HTTP\/1\.1 401 /);
    });

    it('drops a handshake that does not complete in time', async () => {
      const port = await start(50);

      const { closed } = connect(port, '/ws/foo');
      expect(await closed).to.equal('');
    });

    it('keeps an upgraded socket past the handshake timeout', async () => {
      app = (_req, res) => {
        const socket = takeOverSocket(res)!;
        socket.write(UPGRADE_RESPONSE);
        socket.on('data', (chunk: Buffer) => socket.write(Buffer.concat([Buffer.from('echo:'), chunk])));
      };
      const port = await start(50);
      const { client } = connect(port, '/ws/foo');

      await new Promise((resolve) => setTimeout(resolve, 100));
      const echoed = new Promise<string>((resolve) => {
        client.on('data', (chunk: Buffer) => {
          if (chunk.toString().includes('echo:')) resolve(chunk.toString());
        });
      });
      client.write('hello');

      expect(await echoed).to.contain('echo:hello');
      client.destroy();
    });
  });

  describe('with Socket.IO attached', () => {
    it('does not cut off a /ws/ handshake that takes over a second', async function () {
      this.timeout(5000);
      const logger = { error: sinon.stub(), warn: sinon.stub(), info: sinon.stub(), debug: sinon.stub() };
      const socketServer = new SocketServer(
        {} as ConnectionManager,
        {} as IUserRepositoryForSocket,
        {} as IOpenhabRepositoryForSocket,
        {} as IEventRepositoryForSocket,
        {} as IWebhookRepositoryForSocket,
        {} as INotificationService,
        { getInternalAddress: () => 'localhost:3000' } as ISocketSystemConfig,
        logger
      );
      const server = http.createServer();
      const serverSockets: net.Socket[] = [];
      server.on('connection', (socket: net.Socket) => serverSockets.push(socket));
      socketServer.initialize(server);
      // Engine.IO used to end any non-Socket.IO upgrade that was silent for 1s
      server.on('upgrade', createUpgradeHandler((_req, res) => {
        setTimeout(() => takeOverSocket(res)?.write(UPGRADE_RESPONSE), 1200);
      }, socketServer.getIO()!.path(), logger));
      const port = await new Promise<number>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
      });

      try {
        const received = await new Promise<string>((resolve, reject) => {
          const client = net.connect(port, '127.0.0.1');
          client.on('data', (chunk: Buffer) => {
            client.destroy();
            resolve(chunk.toString());
          });
          client.on('close', () => reject(new Error('closed before the 101')));
          client.on('error', reject);
          client.write(`GET /ws/foo HTTP/1.1\r\n${HANDSHAKE}`);
        });

        expect(received).to.match(/^HTTP\/1\.1 101 /);
      } finally {
        await socketServer.shutdown();
        for (const socket of serverSockets) {
          socket.destroy();
        }
        socketServer.getIO()!.close();
      }
    });
  });
});
