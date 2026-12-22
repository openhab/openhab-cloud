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
import http from 'http';
import type { AddressInfo } from 'net';
import express from 'express';
import { Types } from 'mongoose';
import { ProxyHandler } from '../../../../src/socket/proxy-handler';
import { RequestTracker } from '../../../../src/socket/request-tracker';
import type { WebSocketTracker } from '../../../../src/socket/websocket-tracker';
import type { OpenhabSocket, ResponseHeaderData } from '../../../../src/socket/types';
import type { IOpenhab } from '../../../../src/types/models';
import type { Server as SocketIOServer } from 'socket.io';

describe('ProxyHandler WebSocket upgrade', () => {
  const uuid = 'test-uuid-1';
  const requestId = 42;

  let handler: ProxyHandler;
  let clientSocket: { write: sinon.SinonStub; [key: string]: unknown };
  let response: {
    socket: unknown;
    headersSent: boolean;
    getHeader: sinon.SinonStub;
    detachSocket: sinon.SinonStub;
    writeHead: sinon.SinonStub;
    end: sinon.SinonStub;
  };
  let trackedRequest: { openhab: IOpenhab; response: unknown; isUpgrade: boolean; headersSent: boolean };
  let openhabSocket: OpenhabSocket;
  let webSocketTracker: { add: sinon.SinonStub; remove: sinon.SinonStub };

  const upgradeData: ResponseHeaderData = {
    id: requestId,
    responseStatusCode: 101,
    responseStatusText: 'Switching Protocols',
    headers: {
      'Upgrade': 'websocket',
      'Connection': 'Upgrade',
      'Sec-WebSocket-Accept': 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=',
    },
  } as ResponseHeaderData;

  // The written 101 is a raw byte string, so assertions read it back as text.
  const writtenResponse = (): string => clientSocket.write.firstCall.args[0] as string;

  beforeEach(() => {
    clientSocket = {
      destroyed: false,
      write: sinon.stub(),
      removeAllListeners: sinon.stub(),
      setTimeout: sinon.stub(),
      setNoDelay: sinon.stub(),
      setKeepAlive: sinon.stub(),
      resume: sinon.stub(),
      on: sinon.stub(),
      destroy: sinon.stub(),
    };

    response = {
      socket: clientSocket,
      headersSent: false,
      getHeader: sinon.stub().returns(undefined),
      detachSocket: sinon.stub(),
      writeHead: sinon.stub(),
      end: sinon.stub(),
    };

    const openhab = {
      _id: new Types.ObjectId(),
      uuid,
    } as IOpenhab;

    trackedRequest = { openhab, response, isUpgrade: true, headersSent: false };

    const requestTracker = {
      has: sinon.stub().returns(true),
      get: sinon.stub().returns(trackedRequest),
      safeRemove: sinon.stub(),
      markHeadersSent: sinon.stub(),
      markFinished: sinon.stub(),
    };

    webSocketTracker = { add: sinon.stub(), remove: sinon.stub() };

    openhabSocket = {
      handshake: { uuid },
      emit: sinon.stub(),
    } as unknown as OpenhabSocket;

    handler = new ProxyHandler(
      requestTracker as unknown as RequestTracker,
      webSocketTracker as unknown as WebSocketTracker,
      {} as SocketIOServer,
      { info: sinon.stub(), warn: sinon.stub(), error: sinon.stub(), debug: sinon.stub() }
    );
  });

  afterEach(() => {
    sinon.restore();
  });

  it('carries staged cookies into the 101 response', () => {
    response.getHeader.withArgs('set-cookie').returns([
      'CloudServer=node2.internal%3A3001; Max-Age=900; Path=/; HttpOnly',
      'X-OPENHAB-AUTH-HEADER=true; Path=/',
    ]);

    handler.handleResponseHeader(openhabSocket, upgradeData);

    const raw = writtenResponse();
    expect(raw).to.contain('HTTP/1.1 101 Switching Protocols');
    expect(raw).to.contain('Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
    expect(raw).to.contain('Set-Cookie: CloudServer=node2.internal%3A3001; Max-Age=900; Path=/; HttpOnly');
    expect(raw).to.contain('Set-Cookie: X-OPENHAB-AUTH-HEADER=true; Path=/');
    expect(raw.endsWith('\r\n\r\n')).to.be.true;
    expect(webSocketTracker.add.calledOnce).to.be.true;
  });

  it('accepts a single staged cookie value', () => {
    response.getHeader.withArgs('set-cookie').returns('CloudServer=node2.internal%3A3001; Path=/');

    handler.handleResponseHeader(openhabSocket, upgradeData);

    expect(writtenResponse()).to.contain('Set-Cookie: CloudServer=node2.internal%3A3001; Path=/');
  });

  it('writes no Set-Cookie when nothing was staged', () => {
    handler.handleResponseHeader(openhabSocket, upgradeData);

    expect(writtenResponse()).to.not.contain('Set-Cookie');
  });

  it('strips CRLF from staged cookies to prevent response splitting', () => {
    response.getHeader.withArgs('set-cookie').returns([
      'CloudServer=evil\r\nX-Injected: yes',
    ]);

    handler.handleResponseHeader(openhabSocket, upgradeData);

    const raw = writtenResponse();
    expect(raw).to.contain('Set-Cookie: CloudServer=evilX-Injected: yes');
    expect(raw.split('\r\n').filter((line) => line.startsWith('X-Injected'))).to.be.empty;
  });

  it('detaches the client socket from the HTTP response', () => {
    handler.handleResponseHeader(openhabSocket, upgradeData);

    expect((clientSocket['removeAllListeners'] as sinon.SinonStub).calledWith('data')).to.be.true;
    expect(response.detachSocket.calledOnceWith(clientSocket)).to.be.true;
  });

  it('drops header names from openHAB that are not valid tokens', () => {
    handler.handleResponseHeader(openhabSocket, {
      ...upgradeData,
      headers: { ...upgradeData.headers, 'X-Bad: Injected': 'yes', 'Has Space': 'yes' },
    });

    const raw = writtenResponse();
    expect(raw).to.not.contain('Injected');
    expect(raw).to.not.contain('Has Space');
    expect(raw).to.contain('Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  });

  it('answers 502 when openHAB sends a 101 for a request that was not a handshake', () => {
    trackedRequest.isUpgrade = false;

    handler.handleResponseHeader(openhabSocket, upgradeData);

    expect(clientSocket.write.called).to.be.false;
    expect(response.detachSocket.called).to.be.false;
    expect(webSocketTracker.add.called).to.be.false;
    expect(response.writeHead.calledOnceWith(502)).to.be.true;
    expect(response.end.calledOnce).to.be.true;
    expect((openhabSocket.emit as sinon.SinonStub).calledWith('cancel', { id: requestId })).to.be.true;
  });

  it('destroys the client socket when the client half-closes', () => {
    handler.handleResponseHeader(openhabSocket, upgradeData);

    const on = clientSocket['on'] as sinon.SinonStub;
    const onEnd = on.getCalls().find((call) => call.args[0] === 'end');
    expect(onEnd).to.exist;
    (onEnd!.args[1] as () => void)();

    expect((clientSocket['destroy'] as sinon.SinonStub).calledOnce).to.be.true;
    expect(webSocketTracker.remove.calledOnceWith(requestId)).to.be.true;
    expect((openhabSocket.emit as sinon.SinonStub).calledWith('cancel', { id: requestId })).to.be.true;
  });
});

describe('ProxyHandler sandboxed responses', () => {
  const uuid = 'test-uuid-2';
  const openhab = { _id: new Types.ObjectId(), uuid } as IOpenhab;
  const openhabSocket = { handshake: { uuid }, emit: () => true } as unknown as OpenhabSocket;

  let requestTracker: RequestTracker;
  let handler: ProxyHandler;
  let server: http.Server;
  let port: number;
  let sandboxed: boolean;
  let openhabAnswer: (id: number) => void;

  before(async () => {
    requestTracker = new RequestTracker();
    handler = new ProxyHandler(
      requestTracker,
      {} as WebSocketTracker,
      {} as SocketIOServer,
      { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
    );

    const app = express();
    app.get('/', (_req, res) => {
      // Like the CloudServer cookie that ensureServer sets before proxying.
      res.cookie('CloudServer', 'node1:3000');
      // As createProxyHandlerBase does for webhook routes.
      if (sandboxed) {
        res.setHeader('Content-Security-Policy', 'sandbox');
        res.setHeader('X-Content-Type-Options', 'nosniff');
      }
      openhabAnswer(requestTracker.add(openhab, res, undefined, { sandbox: sandboxed }));
    });
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  after(() => {
    server.close();
  });

  beforeEach(() => {
    sandboxed = true;
  });

  function respondWith(headers: Record<string, string | string[]>, status = 200): void {
    openhabAnswer = (id) => {
      handler.handleResponseHeader(openhabSocket, { id, responseStatusCode: status, responseStatusText: 'OK', headers });
      handler.handleResponseContent(openhabSocket, { id, body: '<script>alert(1)</script>' });
      handler.handleResponseFinished(openhabSocket, { id });
    };
  }

  function failWith(text: string): void {
    openhabAnswer = (id) => handler.handleResponseError(openhabSocket, { id, responseStatusText: text });
  }

  // Raw lines: res.headers joins repeats into one.
  function get(): Promise<{ status: number; header: (name: string) => string[]; body: string }> {
    return new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/' }, (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          const header = (name: string): string[] => {
            const values: string[] = [];
            for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
              if (res.rawHeaders[i]!.toLowerCase() === name) {
                values.push(res.rawHeaders[i + 1]!);
              }
            }
            return values;
          };
          resolve({ status: res.statusCode!, header, body });
        });
      }).on('error', reject);
    });
  }

  it('adds a sandbox policy and nosniff to a webhook response', async () => {
    respondWith({ 'Content-Type': 'text/html' });

    const res = await get();

    expect(res.status).to.equal(200);
    expect(res.header('content-security-policy')).to.deep.equal(['sandbox']);
    expect(res.header('x-content-type-options')).to.deep.equal(['nosniff']);
    expect(res.header('content-type')).to.deep.equal(['text/html']);
    expect(res.header('set-cookie')[0]).to.match(/^CloudServer=/);
    expect(res.body).to.equal('<script>alert(1)</script>');
  });

  it("keeps openHAB's own policies in any letter case", async () => {
    respondWith({
      'Content-Type': 'text/html',
      'content-security-policy': "default-src 'self'",
      'Content-Security-Policy': "script-src 'unsafe-inline'",
      'CONTENT-SECURITY-POLICY': ['img-src *'],
    });

    expect((await get()).header('content-security-policy')).to.deep.equal([
      "default-src 'self'",
      "script-src 'unsafe-inline'",
      'img-src *',
      'sandbox',
    ]);
  });

  it('keeps the sandbox when openHAB sends content without a head', async () => {
    openhabAnswer = (id) => {
      handler.handleResponseContent(openhabSocket, { id, body: '<!DOCTYPE html><script>alert(1)</script>' });
      handler.handleResponseFinished(openhabSocket, { id });
    };

    const res = await get();

    expect(res.header('content-security-policy')).to.deep.equal(['sandbox']);
    expect(res.header('x-content-type-options')).to.deep.equal(['nosniff']);
  });

  it('drops header names that are not valid and sends the rest', async () => {
    respondWith({ 'Content-Type': 'text/html', 'Bad Name': 'x' }, 202);

    const res = await get();

    expect(res.status).to.equal(202);
    expect(res.header('content-type')).to.deep.equal(['text/html']);
    expect(res.header('content-security-policy')).to.deep.equal(['sandbox']);
  });

  it("keeps the sandbox when openHAB's own policy has an invalid character", async () => {
    respondWith({ 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'self'\nimg-src *" });

    const res = await get();

    expect(res.header('content-security-policy')).to.deep.equal(['sandbox']);
    expect(res.header('x-content-type-options')).to.deep.equal(['nosniff']);
  });

  it('keeps the sandbox when the status code from openHAB is invalid', async () => {
    respondWith({ 'Content-Type': 'text/html' }, 1000);

    const res = await get();

    expect(res.header('content-security-policy')).to.deep.equal(['sandbox']);
    expect(res.header('x-content-type-options')).to.deep.equal(['nosniff']);
  });

  it('drops the cookies openHAB sets on a webhook response, in any letter case', async () => {
    respondWith({
      'Content-Type': 'text/html',
      'Set-Cookie': 'a=1',
      'set-cookie': ['b=2', 'c=3'],
      'SET-COOKIE': 'd=4',
    });

    const cookies = (await get()).header('set-cookie');

    expect(cookies).to.have.length(1);
    expect(cookies[0]).to.match(/^CloudServer=/);
  });

  it('drops host-wide headers and login prompts and keeps the rest', async () => {
    respondWith({
      'Content-Type': 'application/json',
      'Strict-Transport-Security': 'max-age=31536000',
      'clear-site-data': '"*"',
      'WWW-Authenticate': 'Basic realm="openHAB"',
      'Mcp-Session-Id': 'session-1',
      'Location': '/next',
    });

    const res = await get();

    expect(res.header('strict-transport-security')).to.deep.equal([]);
    expect(res.header('clear-site-data')).to.deep.equal([]);
    expect(res.header('www-authenticate')).to.deep.equal([]);
    expect(res.header('mcp-session-id')).to.deep.equal(['session-1']);
    expect(res.header('location')).to.deep.equal(['/next']);
  });

  it('keeps a Bearer challenge on a webhook response', async () => {
    const challenge = 'Bearer resource_metadata="https://myopenhab.example/.well-known/oauth-protected-resource"';
    respondWith({ 'WWW-Authenticate': challenge }, 401);

    const res = await get();

    expect(res.status).to.equal(401);
    expect(res.header('www-authenticate')).to.deep.equal([challenge]);
  });

  it("sandboxes openHAB's error text", async () => {
    failWith('<script>alert(1)</script>');

    const res = await get();

    expect(res.status).to.equal(500);
    expect(res.header('content-security-policy')).to.deep.equal(['sandbox']);
    expect(res.header('x-content-type-options')).to.deep.equal(['nosniff']);
  });

  it('keeps the policy openHAB sends on other proxied responses', async () => {
    sandboxed = false;
    respondWith({ 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'self'" });

    expect((await get()).header('content-security-policy')).to.deep.equal(["default-src 'self'"]);
  });

  it('adds no policy or nosniff to other proxied responses', async () => {
    sandboxed = false;
    respondWith({ 'Content-Type': 'text/html' });

    const res = await get();

    expect(res.header('content-security-policy')).to.deep.equal([]);
    expect(res.header('x-content-type-options')).to.deep.equal([]);
  });

  it('keeps the cookies openHAB sets on other proxied responses', async () => {
    sandboxed = false;
    respondWith({ 'Content-Type': 'text/html', 'Set-Cookie': ['a=1', 'b=2'] });

    expect((await get()).header('set-cookie')).to.include.members(['a=1', 'b=2']);
  });

  it('keeps host-wide headers and login prompts on other proxied responses', async () => {
    sandboxed = false;
    respondWith({ 'Strict-Transport-Security': 'max-age=31536000', 'WWW-Authenticate': 'Basic realm="openHAB"' });

    const res = await get();

    expect(res.header('strict-transport-security')).to.deep.equal(['max-age=31536000']);
    expect(res.header('www-authenticate')).to.deep.equal(['Basic realm="openHAB"']);
  });

  it('leaves error text of other proxied requests as before', async () => {
    sandboxed = false;
    failWith('openHAB failed');

    const res = await get();

    expect(res.status).to.equal(500);
    expect(res.header('content-security-policy')).to.deep.equal([]);
  });
});
