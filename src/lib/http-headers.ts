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

import type { IncomingHttpHeaders } from 'http';

// RFC 9110 token: the only characters a header name may contain.
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Strip characters that could split an HTTP message.
 *
 * Used where headers are written straight to a socket (WebSocket 101
 * responses) and so bypass Node's own header validation.
 */
export function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n\0]/g, '');
}

export function isValidHeaderName(name: string): boolean {
  return HEADER_NAME.test(name);
}

/**
 * Build a raw HTTP/1.1 response head for writing straight to a socket.
 *
 * Applies the checks writeHead() would: header names that are not valid
 * tokens are dropped, and CR/LF/NUL are stripped from the status text and
 * values so the head cannot be split.
 */
export function buildRawResponseHead(
  statusCode: number,
  statusText: string,
  headers: Iterable<readonly [string, string]>
): string {
  let head = `HTTP/1.1 ${statusCode} ${sanitizeHeaderValue(statusText)}\r\n`;
  for (const [name, value] of headers) {
    if (isValidHeaderName(name)) {
      head += `${name}: ${sanitizeHeaderValue(value)}\r\n`;
    }
  }
  return head + '\r\n';
}

// These act on the whole host, and the sandbox doesn't stop them.
const HOST_WIDE_HEADERS = new Set([
  'set-cookie',
  'set-cookie2',
  'clear-site-data',
  'strict-transport-security',
  'public-key-pins',
  'public-key-pins-report-only',
  'expect-ct',
  'nel',
  'report-to',
  'reporting-endpoints',
  'alt-svc',
  'accept-ch',
  'critical-ch',
  'service-worker-allowed',
  'origin-trial',
  'set-login',
  'sec-session-registration',
  'sec-session-challenge',
  'proxy-authenticate',
]);

// Browsers show a password prompt for these; Bearer challenges stay for MCP clients.
const PROMPTING_AUTH_SCHEMES = new Set(['basic', 'digest', 'negotiate', 'ntlm']);

function offersPromptingScheme(challenges: string): boolean {
  // Quoted parameters may contain commas, so empty them before splitting.
  const unquoted = String(challenges).replace(/"(?:[^"\\]|\\.)*"/g, '""');
  return unquoted.split(',').some((part) => {
    const scheme = /^\s*([!#$%&'*+.^_`|~0-9A-Za-z-]+)(?:\s|$)/.exec(part)?.[1];
    return scheme !== undefined && PROMPTING_AUTH_SCHEMES.has(scheme.toLowerCase());
  });
}

/** Makes openHAB's headers safe to send on the cloud's origin. Its own policies stay, as browsers apply each one. */
export function sandboxResponseHeaders(
  headers: Record<string, string | string[]> | undefined
): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  const policies: string[] = [];
  for (const [name, value] of Object.entries(headers ?? {})) {
    // Node throws on an invalid name, which would drop the headers after it.
    if (!isValidHeaderName(name)) {
      continue;
    }
    const lowerName = name.toLowerCase();
    const values = Array.isArray(value) ? value : [value];
    if (HOST_WIDE_HEADERS.has(lowerName)) {
      continue;
    }
    if (lowerName === 'content-security-policy') {
      policies.push(...values);
    } else if (lowerName === 'x-content-type-options') {
      // Replaced with nosniff below.
    } else if (lowerName === 'www-authenticate') {
      const kept = values.filter((challenges) => !offersPromptingScheme(challenges));
      if (kept.length > 0) {
        result[name] = kept;
      }
    } else {
      result[name] = value;
    }
  }
  result['Content-Security-Policy'] = [...policies, 'sandbox'];
  result['X-Content-Type-Options'] = 'nosniff';
  return result;
}

// openHAB ties Main UI's refresh token to this cookie.
const OPENHAB_SESSION_COOKIE = 'X-OPENHAB-SESSIONID';

function extractOpenhabSessionCookie(cookieHeader: string | undefined): string | undefined {
  return cookieHeader
    ?.split(';')
    .map((pair) => pair.trim())
    .find((pair) => pair.startsWith(`${OPENHAB_SESSION_COOKIE}=`));
}

export interface OpenhabRequestHeaderOptions {
  /** Send Upgrade/Connection for a WebSocket handshake; otherwise strip them. */
  isUpgrade: boolean;
  /**
   * Keep the caller's Authorization header and drop all cookies. Only for
   * webhooks, where the caller sets Authorization for the openHAB receiver
   * rather than for the cloud.
   */
  forwardClientCredentials: boolean;
}

/**
 * Headers to forward to an openHAB instance: the client's headers minus the
 * cloud's own credentials and any client-supplied forwarding headers.
 */
export function buildOpenhabRequestHeaders(
  headers: IncomingHttpHeaders,
  options: OpenhabRequestHeaderOptions
): Record<string, string> {
  const forwarded: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === 'string') {
      forwarded[key] = value;
    }
  }

  // Cookies may carry the cloud session, so only openHAB's own is forwarded.
  delete forwarded['cookie'];
  delete forwarded['cookie2'];
  if (!options.forwardClientCredentials) {
    delete forwarded['authorization'];
    const sessionCookie = extractOpenhabSessionCookie(headers.cookie);
    if (sessionCookie) {
      forwarded['cookie'] = sessionCookie;
    }
  }
  delete forwarded['x-real-ip'];
  delete forwarded['x-forwarded-for'];
  delete forwarded['x-forwarded-proto'];
  // openHAB's REST layer prefers X-Forwarded-Host over Host when building
  // absolute URLs (sitemap subscriptions, Location headers). Drop any client
  // supplied value so the Host the caller sets is the only thing it can use.
  delete forwarded['x-forwarded-host'];

  if (options.isUpgrade) {
    forwarded['upgrade'] = 'websocket';
    forwarded['connection'] = 'Upgrade';
  } else {
    // Hop-by-hop, and a route that opted out of WebSockets must not ask
    // openHAB for one.
    delete forwarded['connection'];
    delete forwarded['upgrade'];
  }

  return forwarded;
}
