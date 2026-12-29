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
 * Action Form Tests
 *
 * Actions that change data are POST forms with a CSRF token. Opening their
 * address, as a link on another web site would, must do nothing.
 */

import { expect } from 'chai';
import { APITestClient, OpenHABTestClient, WebTestClient } from '../clients';
import { TEST_FIXTURES } from '../seed-database';

const SERVER_URL = process.env['SERVER_URL'] || 'http://localhost:3000';
const UNKNOWN_ID = '507f1f77bcf86cd799439011';

describe('Action Forms', function () {
  this.timeout(30000);

  let webClient: WebTestClient;

  const login = async (user: { username: string; password: string }): Promise<void> => {
    webClient = new WebTestClient(SERVER_URL);
    expect(await webClient.login(user.username, user.password)).to.equal(true);
  };

  /** Actions of the forms on a page whose address contains the given text. */
  const formActions = async (path: string, text: string): Promise<string[]> => {
    const { $ } = await webClient.getPage(path);
    return $(`form[method="post"][action*="${text}"]`)
      .filter((_i, form) => Boolean($(form).find('input[name="_csrf"]').val()))
      .map((_i, form) => $(form).attr('action'))
      .get();
  };

  /** Check that only a POST with the token runs the action. */
  const expectOnlyFormRuns = async (page: string, action: string): Promise<void> => {
    expect((await webClient.getPage(action)).statusCode).to.equal(404);
    expect((await webClient.postForm(action, { _csrf: 'wrong' })).statusCode).to.equal(403);
    expect(await formActions(page, action)).to.deep.equal([action]);

    expect((await webClient.postForm(action, {})).statusCode).to.equal(302);
    expect(await formActions(page, action)).to.deep.equal([]);
  };

  it('should delete a device', async function () {
    const { username, password } = TEST_FIXTURES.users.testUser;
    const deviceId = `action-form-${Date.now()}`;
    const registration = await new APITestClient(SERVER_URL)
      .withBasicAuth(username, password)
      .registerAndroidDevice(deviceId, { deviceId, deviceModel: deviceId });
    expect(registration.status).to.equal(200);

    await login(TEST_FIXTURES.users.testUser);
    const { $ } = await webClient.getPage('/devices');
    const devicePage = $('a.nav-link').filter((_i, a) => $(a).text() === deviceId).attr('href')!;

    await expectOnlyFormRuns(devicePage, `${devicePage}/delete`);
  });

  it('should delete a webhook', async function () {
    const { uuid, secret } = TEST_FIXTURES.openhabs.primary;
    const openhabClient = new OpenHABTestClient(SERVER_URL, uuid, secret);
    await openhabClient.connect();
    try {
      await openhabClient.registerWebhook('/action-form');
      await login(TEST_FIXTURES.users.testUser);
      const [action] = await formActions('/webhooks', '/delete');

      await expectOnlyFormRuns('/webhooks', action!);
    } finally {
      await openhabClient.disconnect();
    }
  });

  it('should delete a user', async function () {
    const username = `action-form-${Date.now()}@example.com`;
    await login(TEST_FIXTURES.users.masterUser);
    await webClient.getPage('/users/add');
    await webClient.postForm('/users/add', {
      username, password: 'ActionPass123!', password1: 'ActionPass123!', role: 'user',
    });
    const { $ } = await webClient.getPage('/users');
    const userPage = $('a.nav-link').filter((_i, a) => $(a).text().trim() === username).attr('href')!;

    await expectOnlyFormRuns(userPage, userPage.replace('/users/', '/users/delete/'));
  });

  it('should resend and delete an invitation', async function () {
    const email = `action-form-${Date.now()}@example.com`;
    const list = `/staff/invitations?email=${email}`;
    await login(TEST_FIXTURES.users.staffUser);
    await webClient.getPage('/invitations');
    await webClient.postForm('/invitations', { inviteemail: email });
    const [resend] = await formActions(list, '/staff/resendinvitation/');
    expect((await webClient.postForm(resend!, {})).statusCode).to.equal(302);
    expect((await webClient.getPage(list)).html).to.include('Invitation was resent!');

    await expectOnlyFormRuns(list, resend!.replace('resend', 'delete'));
  });

  for (const action of [
    `/devices/${UNKNOWN_ID}/delete`,
    `/applications/${UNKNOWN_ID}/delete`,
    `/webhooks/${UNKNOWN_ID}/delete`,
    `/users/delete/${UNKNOWN_ID}`,
    `/staff/processenroll/${UNKNOWN_ID}`,
    `/staff/resendinvitation/${UNKNOWN_ID}`,
    `/staff/deleteinvitation/${UNKNOWN_ID}`,
  ]) {
    it(`should not accept ${action} as a GET or without a token`, async function () {
      await login(TEST_FIXTURES.users.staffUser);

      expect((await webClient.getPage(action)).statusCode).to.equal(404);
      expect((await webClient.postForm(action, { _csrf: 'wrong' })).statusCode).to.equal(403);
    });
  }
});
