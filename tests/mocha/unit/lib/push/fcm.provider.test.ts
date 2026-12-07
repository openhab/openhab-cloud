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
import { Types } from 'mongoose';
import { FCMProvider } from '../../../../../src/lib/push/fcm.provider';
import type { INotification } from '../../../../../src/types/models';

const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};

function buildData(payload: Record<string, unknown>, userId: Types.ObjectId): Record<string, string> {
  const provider = new FCMProvider(null, logger as never);
  const notification = {
    _id: new Types.ObjectId(),
    user: userId,
    payload,
    created: new Date(),
  } as unknown as INotification;
  // buildMessage is private; access it directly to inspect the FCM data payload
  const message = (provider as unknown as {
    buildMessage: (tokens: string[], n: INotification) => { data: Record<string, string> };
  }).buildMessage(['token'], notification);
  return message.data;
}

describe('FCMProvider message data', () => {
  it('includes the id of the receiving cloud user', () => {
    const userId = new Types.ObjectId();
    const data = buildData({ message: 'hello' }, userId);
    expect(data['userId']).to.equal(userId.toString());
    expect(data['message']).to.equal('hello');
  });

  it('overrides a sender supplied userId with the receiving cloud user id', () => {
    const userId = new Types.ObjectId();
    const data = buildData({ message: 'hello', userId: 'someone@example.com' }, userId);
    expect(data['userId']).to.equal(userId.toString());
  });
});
