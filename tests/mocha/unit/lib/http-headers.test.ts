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
import {
  buildOpenhabRequestHeaders,
  buildRawResponseHead,
  isValidHeaderName,
} from '../../../../src/lib/http-headers';

describe('http-headers', () => {
  describe('isValidHeaderName', () => {
    it('accepts RFC 9110 tokens', () => {
      expect(isValidHeaderName('Sec-WebSocket-Accept')).to.be.true;
      expect(isValidHeaderName("X-!#$%&'*+.^_`|~1")).to.be.true;
    });

    it('rejects separators, whitespace and control characters', () => {
      for (const name of ['', 'Has Space', 'X-Bad:', 'X\r\nInjected', 'X(1)', 'X"y"']) {
        expect(isValidHeaderName(name), JSON.stringify(name)).to.be.false;
      }
    });
  });

  describe('buildRawResponseHead', () => {
    it('writes the status line and headers in order, keeping duplicates', () => {
      const head = buildRawResponseHead(101, 'Switching Protocols', [
        ['Upgrade', 'websocket'],
        ['Set-Cookie', 'a=1'],
        ['Set-Cookie', 'b=2'],
      ]);

      expect(head).to.equal(
        'HTTP/1.1 101 Switching Protocols\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Set-Cookie: a=1\r\n'
        + 'Set-Cookie: b=2\r\n'
        + '\r\n'
      );
    });

    it('strips CR, LF and NUL from the status text and values', () => {
      const head = buildRawResponseHead(101, 'OK\r\nX-Injected: 1', [
        ['Set-Cookie', 'a=1\r\nX-Injected: 2\0'],
      ]);

      expect(head.split('\r\n').filter((line) => line.startsWith('X-Injected'))).to.be.empty;
      expect(head).to.contain('Set-Cookie: a=1X-Injected: 2\r\n');
    });

    it('drops headers whose names are not valid tokens', () => {
      const head = buildRawResponseHead(101, 'Switching Protocols', [
        ['X-Bad: Injected', 'yes'],
        ['X-Good', 'yes'],
      ]);

      expect(head).to.not.contain('Injected');
      expect(head).to.contain('X-Good: yes\r\n');
    });
  });

  describe('buildOpenhabRequestHeaders', () => {
    const clientHeaders = {
      accept: 'text/html',
      cookie: 'connect.sid=s%3Asession',
      cookie2: '$Version=1',
      authorization: 'Basic dXNlcjpwYXNz',
      'x-real-ip': '1.2.3.4',
      'x-forwarded-for': '1.2.3.4',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'evil.example',
      upgrade: 'websocket',
      connection: 'Upgrade',
    };

    it('drops cloud credentials and client-supplied forwarding headers', () => {
      const headers = buildOpenhabRequestHeaders(clientHeaders, {
        isUpgrade: false,
        forwardClientCredentials: false,
      });

      expect(headers).to.deep.equal({ accept: 'text/html' });
    });

    it('keeps Authorization, but not cookies, when forwarding client credentials', () => {
      const headers = buildOpenhabRequestHeaders(clientHeaders, {
        isUpgrade: false,
        forwardClientCredentials: true,
      });

      expect(headers['authorization']).to.equal('Basic dXNlcjpwYXNz');
      expect(headers).to.not.have.property('cookie');
      expect(headers).to.not.have.property('cookie2');
    });

    it('sets the upgrade headers for a handshake, even if a proxy stripped them', () => {
      const headers = buildOpenhabRequestHeaders(
        { 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-version': '13' },
        { isUpgrade: true, forwardClientCredentials: false }
      );

      expect(headers['upgrade']).to.equal('websocket');
      expect(headers['connection']).to.equal('Upgrade');
    });

    it('strips client upgrade headers when the route does not allow WebSockets', () => {
      const headers = buildOpenhabRequestHeaders(clientHeaders, {
        isUpgrade: false,
        forwardClientCredentials: false,
      });

      expect(headers).to.not.have.property('upgrade');
      expect(headers).to.not.have.property('connection');
    });

    it('skips headers that are not single strings', () => {
      const headers = buildOpenhabRequestHeaders(
        { 'x-multi': ['a', 'b'], 'x-single': 'c' },
        { isUpgrade: false, forwardClientCredentials: false }
      );

      expect(headers).to.deep.equal({ 'x-single': 'c' });
    });
  });
});
