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
  sandboxResponseHeaders,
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

    it("forwards only openHAB's session cookie", () => {
      const headers = buildOpenhabRequestHeaders(
        { cookie: 'connect.sid=s%3Asession; X-OPENHAB-SESSIONID=abc-123; CloudServer=10.0.0.1' },
        { isUpgrade: false, forwardClientCredentials: false }
      );

      expect(headers).to.deep.equal({ cookie: 'X-OPENHAB-SESSIONID=abc-123' });
    });

    it('ignores cookies whose name or value only contains the session cookie name', () => {
      const headers = buildOpenhabRequestHeaders(
        { cookie: 'a=X-OPENHAB-SESSIONID=1; NOT-X-OPENHAB-SESSIONID=2; X-OPENHAB-SESSIONID2=3' },
        { isUpgrade: false, forwardClientCredentials: false }
      );

      expect(headers).to.not.have.property('cookie');
    });

    it("drops openHAB's session cookie when forwarding client credentials", () => {
      const headers = buildOpenhabRequestHeaders(
        { cookie: 'X-OPENHAB-SESSIONID=abc-123' },
        { isUpgrade: false, forwardClientCredentials: true }
      );

      expect(headers).to.not.have.property('cookie');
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

  describe('sandboxResponseHeaders', () => {
    it('adds a sandbox policy and nosniff and keeps the other headers', () => {
      const kept = {
        'Content-Type': 'application/json',
        'Mcp-Session-Id': 'session-1',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate',
        'Cache-Control': 'no-store',
        'ETag': '"abc"',
        'Location': 'https://example.com/next',
      };

      expect(sandboxResponseHeaders(kept)).to.deep.equal({
        ...kept,
        'Content-Security-Policy': ['sandbox'],
        'X-Content-Type-Options': 'nosniff',
      });
    });

    it("keeps openHAB's own policies under any letter case", () => {
      const headers = sandboxResponseHeaders({
        'content-security-policy': "default-src 'self'",
        'CONTENT-SECURITY-POLICY': ['img-src *', "script-src 'unsafe-inline'"],
        'Content-Type': 'text/html',
      });

      expect(headers['Content-Security-Policy']).to.deep.equal([
        "default-src 'self'",
        'img-src *',
        "script-src 'unsafe-inline'",
        'sandbox',
      ]);
    });

    it("replaces openHAB's X-Content-Type-Options under any letter case", () => {
      const headers = sandboxResponseHeaders({ 'x-content-type-options': 'none', 'Content-Type': 'text/html' });

      expect(headers).to.deep.equal({
        'Content-Type': 'text/html',
        'Content-Security-Policy': ['sandbox'],
        'X-Content-Type-Options': 'nosniff',
      });
    });

    it('drops header names that are not valid', () => {
      const headers = sandboxResponseHeaders({ 'Bad Name': 'x', 'X-Bad:': 'y', 'X-Good': 'z' });

      expect(headers).to.deep.equal({
        'X-Good': 'z',
        'Content-Security-Policy': ['sandbox'],
        'X-Content-Type-Options': 'nosniff',
      });
    });

    const hostWide: Array<[string, Record<string, string | string[]>]> = [
      ['cookies and site data', { 'Set-Cookie': 'a=1', 'set-cookie': ['b=2'], 'SET-COOKIE2': 'c=3', 'Clear-Site-Data': '"*"' }],
      ['transport settings', { 'Strict-Transport-Security': 'max-age=31536000', 'alt-svc': 'h3=":443"' }],
      ['reporting', {
        'NEL': '{"report_to":"r","max_age":60}',
        'Report-To': '{"group":"r","max_age":60,"endpoints":[{"url":"https://r.example"}]}',
        'reporting-endpoints': 'r="https://r.example"',
      }],
      ['client hints', { 'Accept-CH': 'Sec-CH-UA-Model', 'critical-ch': 'Sec-CH-UA-Model' }],
      ['service worker scope, origin trials and login status', {
        'Service-Worker-Allowed': '/',
        'Origin-Trial': 'token',
        'Set-Login': 'logged-in',
      }],
      ['certificate pinning and transparency', {
        'Public-Key-Pins': 'pin-sha256="x"; max-age=60',
        'public-key-pins-report-only': 'pin-sha256="x"; max-age=60',
        'Expect-CT': 'max-age=60, enforce',
      }],
      ['device-bound sessions and proxy logins', {
        'Sec-Session-Registration': '(ES256);path="/reg";challenge="c"',
        'sec-session-challenge': '"c";id="s"',
        'Proxy-Authenticate': 'Basic realm="proxy"',
      }],
    ];

    hostWide.forEach(([group, dropped]) => {
      it(`drops headers for ${group} under any letter case`, () => {
        const headers = sandboxResponseHeaders({ 'Content-Type': 'text/html', ...dropped });

        expect(Object.keys(headers)).to.deep.equal(['Content-Type', 'Content-Security-Policy', 'X-Content-Type-Options']);
      });
    });

    it('keeps a Bearer challenge for MCP clients', () => {
      const challenge = 'Bearer resource_metadata="https://myopenhab.example/.well-known/oauth-protected-resource/api/hooks/x"';

      expect(sandboxResponseHeaders({ 'WWW-Authenticate': challenge })['WWW-Authenticate']).to.deep.equal([challenge]);
    });

    it('keeps a Bearer challenge whose quoted parameter holds a comma', () => {
      const challenge = 'Bearer realm="a, Basic b", error="invalid_token"';

      expect(sandboxResponseHeaders({ 'www-authenticate': challenge })['www-authenticate']).to.deep.equal([challenge]);
    });

    ['Basic realm="openHAB"', 'digest realm="x", nonce="y"', 'Negotiate', 'NTLM TlRMTVNTUAABAAAAB4IIogAAAA=='].forEach(
      (challenge) => {
        it(`drops a challenge browsers prompt for: ${challenge}`, () => {
          expect(sandboxResponseHeaders({ 'WWW-Authenticate': challenge })).to.not.have.property('WWW-Authenticate');
        });
      }
    );

    it('drops a value that offers Basic next to Bearer', () => {
      const headers = sandboxResponseHeaders({ 'WWW-Authenticate': 'Bearer realm="x", Basic realm="y"' });

      expect(headers).to.not.have.property('WWW-Authenticate');
    });

    it('checks each value of a repeated WWW-Authenticate header', () => {
      const headers = sandboxResponseHeaders({ 'WWW-Authenticate': ['Bearer realm="x"', 'Basic realm="y"'] });

      expect(headers['WWW-Authenticate']).to.deep.equal(['Bearer realm="x"']);
    });

    it('works without headers', () => {
      expect(sandboxResponseHeaders(undefined)).to.deep.equal({
        'Content-Security-Policy': ['sandbox'],
        'X-Content-Type-Options': 'nosniff',
      });
    });
  });
});
