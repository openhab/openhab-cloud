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
import type { Socket } from 'net';
import type { ILogger } from '../types/notification';

// TCP keepalive on tunnel sockets, so a peer that vanished without a FIN or
// RST is noticed instead of holding the tunnel open.
const TUNNEL_KEEPALIVE_MS = 30_000;

// A /ws/ handshake that has not produced a 101 by now is dropped. Leaves room
// for the internal hop between cloud nodes (10s to first byte, one retry).
export const UPGRADE_HANDSHAKE_TIMEOUT_MS = 30_000;

const upgradedSockets = new WeakSet<Socket>();

export function isUpgraded(socket: Socket): boolean {
  return upgradedSockets.has(socket);
}

/**
 * Detach the client socket from its HTTP response so it can carry WebSocket
 * frames. Returns null if the client has already gone.
 */
export function takeOverSocket(res: http.ServerResponse): Socket | null {
  const socket = res.socket;
  if (!socket || socket.destroyed) {
    return null;
  }
  // When the upgrade arrived as a plain request (a reverse proxy stripped the
  // hop-by-hop headers), the HTTP parser is still reading and would treat
  // WebSocket frames as HTTP.
  socket.removeAllListeners('data');
  res.detachSocket(socket);
  upgradedSockets.add(socket);
  return socket;
}

export function prepareTunnelSocket(socket: Socket): void {
  socket.setTimeout(0);
  socket.setNoDelay(true);
  socket.setKeepAlive(true, TUNNEL_KEEPALIVE_MS);
}

/**
 * Handler for the HTTP server's 'upgrade' event.
 *
 * /ws/ handshakes run through the Express app (auth, openHAB lookup, proxy)
 * with a ServerResponse bound to the socket. Socket.IO's path is left to
 * engine.io. Anything else is dropped: engine.io's own catch-all is turned
 * off (see SocketServer), so this handler owns every other upgrade.
 */
export function createUpgradeHandler(
  app: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  socketIoPath: string,
  logger: Pick<ILogger, 'debug'>,
  handshakeTimeoutMs = UPGRADE_HANDSHAKE_TIMEOUT_MS
): (req: http.IncomingMessage, socket: Socket, head: Buffer) => void {
  const socketIoPrefix = socketIoPath.replace(/\/$/, '') + '/';

  return (req, socket, head) => {
    // Node drops its own 'error' listener before emitting 'upgrade'. Without
    // one, a client reset is an uncaught exception, which exits the process.
    socket.on('error', (err) => logger.debug(`Upgrade socket error on ${req.url}: ${err.message}`));

    const url = req.url ?? '';
    if (url.startsWith(socketIoPrefix)) {
      return;
    }
    if (!url.startsWith('/ws/')) {
      socket.destroy();
      return;
    }

    const res = new http.ServerResponse(req);
    res.assignSocket(socket);

    // Anything other than a 101 (401, 404, 502, ...) ends the exchange.
    res.on('finish', () => {
      if (!isUpgraded(socket) && !socket.destroyed) {
        res.detachSocket(socket);
        socket.destroy();
      }
    });

    const handshakeTimer = setTimeout(() => {
      if (!isUpgraded(socket)) {
        socket.destroy();
      }
    }, handshakeTimeoutMs);
    handshakeTimer.unref();
    socket.once('close', () => clearTimeout(handshakeTimer));

    if (head.length > 0) {
      socket.unshift(head);
    }

    app(req, res);
  };
}
