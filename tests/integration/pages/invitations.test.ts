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

/**
 * Invitation Page Tests
 */

import { expect } from 'chai';
import { WebTestClient } from '../clients';
import { TEST_FIXTURES } from '../seed-database';

const SERVER_URL = process.env['SERVER_URL'] || 'http://localhost:3000';

describe('Invitation Page', function () {
  this.timeout(30000);

  it('should send an invitation with the fields of the form', async function () {
    const { username, password } = TEST_FIXTURES.users.testUser;
    const webClient = new WebTestClient(SERVER_URL);
    expect(await webClient.login(username, password)).to.equal(true);

    const { $ } = await webClient.getPage('/invitations');
    const field = $('form[action="/invitations"] input[type="email"]').attr('name')!;
    await webClient.postForm('/invitations', { [field]: `invitee-${Date.now()}@example.com` });

    const page = await webClient.getPage('/invitations');
    expect(page.html).to.include('Invitation sent!');
  });
});
