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

export interface OpenhabRequestHeaderOptions {
  /** Send Upgrade/Connection for a WebSocket handshake; otherwise strip them. */
  isUpgrade: boolean;
  /**
   * Keep the caller's Authorization header. Only for webhooks, where the
   * caller sets it for the openHAB receiver rather than for the cloud.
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

  // Cookies may carry the cloud session.
  delete forwarded['cookie'];
  delete forwarded['cookie2'];
  if (!options.forwardClientCredentials) {
    delete forwarded['authorization'];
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
