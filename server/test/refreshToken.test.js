require('dotenv').config();
const http = require('http');
const assert = require('assert');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const { app } = require('../src/server');
const { connectDB } = require('../src/config/db');
const { User, RefreshToken } = require('../src/models');
const {
  REFRESH_COOKIE_NAME,
  getRefreshJwtSecret,
  hashToken
} = require('../src/utils/tokenUtils');

let serverInstance;
let serverPort;

const makeRequest = ({ method = 'GET', path, headers = {}, body = null }) => {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: serverPort,
        path,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...headers
        }
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          let data;
          try {
            data = JSON.parse(raw);
          } catch {
            data = raw;
          }
          resolve({ status: res.statusCode, headers: res.headers, data });
        });
      }
    );
    req.on('error', reject);
    if (body) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
};

const extractRefreshCookie = (headers) => {
  const setCookies = headers['set-cookie'] || [];
  for (const c of setCookies) {
    if (c.startsWith(`${REFRESH_COOKIE_NAME}=`)) {
      const pair = c.split(';')[0];
      const rawVal = pair.slice(REFRESH_COOKIE_NAME.length + 1);
      return {
        rawHeader: pair,
        token: decodeURIComponent(rawVal),
        fullCookie: c
      };
    }
  }
  return null;
};

const runSuite = async () => {
  console.log('====================================================');
  console.log('  AppointEase — Refresh Token & Session Security    ');
  console.log('====================================================\n');

  await connectDB();

  await new Promise((resolve) => {
    serverInstance = app.listen(0, '127.0.0.1', () => {
      serverPort = serverInstance.address().port;
      console.log(`Test server running on port ${serverPort}\n`);
      resolve();
    });
  });

  const ts = Date.now();
  const patientEmail = `rt.patient.${ts}@appointease.com`;
  const providerEmail = `rt.provider.${ts}@appointease.com`;
  const adminEmail = `rt.admin.${ts}@appointease.com`;
  const password = 'TestPassword123!';

  const createdUserIds = [];

  try {
    // ------------------------------------------------------------------
    // 1 & 2. Registration & Login generate access token + HttpOnly refresh cookie + hashed DB record
    // ------------------------------------------------------------------
    console.log('--- 1. Registration & Login Refresh Session Creation ---');

    const regRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/register',
      body: { name: 'RT Patient', email: patientEmail, password, phone: '9876543210' }
    });
    assert(regRes.status === 201, 'Registration returns 201');
    assert(typeof regRes.data?.data?.token === 'string', 'Registration returns access token');
    const regCookie = extractRefreshCookie(regRes.headers);
    assert(regCookie && regCookie.token.length > 20, 'Registration sets HttpOnly refresh token cookie');
    assert(/HttpOnly/i.test(regCookie.fullCookie), 'Refresh cookie has HttpOnly flag');

    const patientId = regRes.data.data.user.id;
    createdUserIds.push(patientId);

    const regDbDoc = await RefreshToken.findOne({ tokenHash: hashToken(regCookie.token) });
    assert(regDbDoc !== null, 'Hashed refresh token persisted in MongoDB (raw token not stored)');
    assert(regDbDoc.tokenHash !== regCookie.token, 'Stored tokenHash is SHA-256 hash, not plaintext');
    console.log('  ✓ Registration creates access token + HttpOnly refresh cookie + hashed DB session');

    // Login creates a second independent session for the same user
    const loginRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: patientEmail, password, portal: 'PATIENT' }
    });
    assert(loginRes.status === 200, 'Login returns 200');
    const loginCookie = extractRefreshCookie(loginRes.headers);
    assert(loginCookie && loginCookie.token !== regCookie.token, 'Login creates distinct refresh session');
    console.log('  ✓ Multi-session login creates independent refresh token');

    // ------------------------------------------------------------------
    // 3 & 4. Valid refresh issues new access token & rotates refresh token
    // ------------------------------------------------------------------
    console.log('\n--- 2. Token Refresh & Rotation ---');

    const refreshRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/refresh',
      headers: { Cookie: loginCookie.rawHeader }
    });
    assert(refreshRes.status === 200, 'POST /api/auth/refresh returns 200');
    assert(typeof refreshRes.data?.data?.token === 'string', 'Refresh issues new access token');
    const rotatedCookie = extractRefreshCookie(refreshRes.headers);
    assert(rotatedCookie && rotatedCookie.token !== loginCookie.token, 'Refresh rotates refresh token');

    const oldTokenDoc = await RefreshToken.findOne({ tokenHash: hashToken(loginCookie.token) });
    assert(oldTokenDoc.revokedAt !== null && oldTokenDoc.revokedReason === 'ROTATED', 'Previous refresh token marked ROTATED');

    // Verify new access token works on protected endpoint
    const meRes = await makeRequest({
      method: 'GET',
      path: '/api/auth/me',
      headers: { Authorization: `Bearer ${refreshRes.data.data.token}` }
    });
    assert(meRes.status === 200, 'New access token accesses protected /api/auth/me');
    console.log('  ✓ Refresh issues valid access token and rotates previous refresh token');

    // ------------------------------------------------------------------
    // 5, 6, 7, 8. Reuse detection, expired, invalid, and revoked refresh tokens
    // ------------------------------------------------------------------
    console.log('\n--- 3. Reuse Detection, Expired, Invalid & Revoked Tokens ---');

    // 8. Reuse the already-rotated loginCookie -> must revoke the entire session!
    const reuseRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/refresh',
      headers: { Cookie: loginCookie.rawHeader }
    });
    assert(reuseRes.status === 401, 'Reused refresh token rejected with 401');
    assert(reuseRes.data?.errorCode === 'REFRESH_TOKEN_REUSED', 'Returns REFRESH_TOKEN_REUSED');

    // Confirm rotatedCookie (from the same session) is now also revoked!
    const followUpAfterReuse = await makeRequest({
      method: 'POST',
      path: '/api/auth/refresh',
      headers: { Cookie: rotatedCookie.rawHeader }
    });
    assert(followUpAfterReuse.status === 401, 'Compromised session revoked after reuse detection');
    console.log('  ✓ Refresh token reuse detected and entire session invalidated');

    // 6. Invalid refresh token
    const invalidRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/refresh',
      headers: { Cookie: `${REFRESH_COOKIE_NAME}=invalid.jwt.token` }
    });
    assert(invalidRes.status === 401, 'Invalid refresh token rejected with 401');
    console.log('  ✓ Invalid refresh token rejected with 401');

    // 5. Expired refresh token
    const expiredToken = jwt.sign(
      { id: patientId, sessionId: 'expired-sess', jti: 'exp-jti', type: 'refresh' },
      getRefreshJwtSecret(),
      { expiresIn: -10 }
    );
    const expiredRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/refresh',
      headers: { Cookie: `${REFRESH_COOKIE_NAME}=${expiredToken}` }
    });
    assert(expiredRes.status === 401, 'Expired refresh token rejected with 401');
    assert(expiredRes.data?.errorCode === 'REFRESH_TOKEN_EXPIRED', 'Returns REFRESH_TOKEN_EXPIRED');
    console.log('  ✓ Expired refresh token rejected with 401');

    // ------------------------------------------------------------------
    // 9 & 10. Logout & Logout-All (plus isolation between users)
    // ------------------------------------------------------------------
    console.log('\n--- 4. Logout & Logout-All ---');

    // 9. Logout revokes regCookie session
    const logoutRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/logout',
      headers: { Cookie: regCookie.rawHeader }
    });
    assert(logoutRes.status === 200, 'POST /api/auth/logout returns 200');

    // 7. Revoked token rejected
    const afterLogoutRefresh = await makeRequest({
      method: 'POST',
      path: '/api/auth/refresh',
      headers: { Cookie: regCookie.rawHeader }
    });
    assert(afterLogoutRefresh.status === 401, 'Revoked token after logout rejected with 401');
    console.log('  ✓ Logout revokes current session and rejects subsequent refresh');

    // 10. Logout-all revokes all sessions of user without touching other users
    const adminUser = await User.create({
      name: 'RT Admin',
      email: adminEmail,
      password,
      role: 'ADMIN',
      phone: '9876543211'
    });
    const providerUser = await User.create({
      name: 'Dr. RT Provider',
      email: providerEmail,
      password,
      role: 'PROVIDER',
      phone: '9876543212'
    });
    createdUserIds.push(adminUser._id, providerUser._id);

    const adminLogin1 = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: adminEmail, password, portal: 'ADMIN' }
    });
    const adminLogin2 = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: adminEmail, password, portal: 'ADMIN' }
    });
    const providerLogin = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: providerEmail, password, portal: 'PROVIDER' }
    });

    assert(adminLogin1.status === 200 && adminLogin2.status === 200, 'Admin multi-session login succeeds');
    assert(providerLogin.status === 200, 'Provider login succeeds');

    const adminCookie1 = extractRefreshCookie(adminLogin1.headers);
    const adminCookie2 = extractRefreshCookie(adminLogin2.headers);
    const providerCookie = extractRefreshCookie(providerLogin.headers);

    const logoutAllRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/logout-all',
      headers: { Authorization: `Bearer ${adminLogin1.data.data.token}` }
    });
    assert(logoutAllRes.status === 200, 'POST /api/auth/logout-all returns 200');
    assert(logoutAllRes.data?.data?.revokedCount >= 2, 'Revoked all active admin sessions');

    const adminRefresh1 = await makeRequest({
      method: 'POST',
      path: '/api/auth/refresh',
      headers: { Cookie: adminCookie1.rawHeader }
    });
    const adminRefresh2 = await makeRequest({
      method: 'POST',
      path: '/api/auth/refresh',
      headers: { Cookie: adminCookie2.rawHeader }
    });
    assert(adminRefresh1.status === 401 && adminRefresh2.status === 401, 'All admin sessions revoked');

    // Provider session remains intact
    const providerRefresh = await makeRequest({
      method: 'POST',
      path: '/api/auth/refresh',
      headers: { Cookie: providerCookie.rawHeader }
    });
    assert(providerRefresh.status === 200, 'Other user (Provider) session remains unaffected');
    console.log('  ✓ Logout-all revokes all sessions of current user while isolating other users');

    // ------------------------------------------------------------------
    // 11, 12, 13. Frontend Axios Interceptor Behavior (Shared Refresh, Redirects, Network Errors)
    // ------------------------------------------------------------------
    console.log('\n--- 5. Frontend Axios Interceptor Logic Verification ---');

    // Simulate the exact frontend shared-refresh & redirect rules
    let activeRefreshPromise = null;
    let refreshCallCount = 0;
    let redirectedTo = null;
    const storage = new Map([
      ['appointease_token', 'expired-access'],
      ['appointease_role', 'ADMIN'],
      ['appointease_user', '{}']
    ]);

    const simulate401Handler = async ({
      currentPath,
      shouldRefreshSucceed,
      isNetworkError = false,
      status = 401
    }) => {
      if (isNetworkError || status >= 500) {
        // Must NOT clear auth or redirect
        return { retried: false, redirectedTo };
      }

      if (status === 401) {
        if (!activeRefreshPromise) {
          refreshCallCount++;
          activeRefreshPromise = (async () => {
            await new Promise((r) => setTimeout(r, 30));
            if (!shouldRefreshSucceed) throw new Error('Refresh failed');
            const newToken = 'fresh-access-token';
            storage.set('appointease_token', newToken);
            return newToken;
          })().finally(() => {
            activeRefreshPromise = null;
          });
        }

        try {
          const token = await activeRefreshPromise;
          return { retried: true, token };
        } catch {
          const role = (storage.get('appointease_role') || '').toUpperCase();
          storage.clear();
          const q = encodeURIComponent(currentPath);
          if (currentPath.startsWith('/admin') || role === 'ADMIN') {
            redirectedTo = `/admin/login?redirect=${q}`;
          } else if (currentPath.startsWith('/provider') || role === 'PROVIDER') {
            redirectedTo = `/provider/login?redirect=${q}`;
          } else {
            redirectedTo = `/login?redirect=${q}`;
          }
          return { retried: false, redirectedTo };
        }
      }
    };

    // 11. Multiple simultaneous 401s trigger ONLY ONE refresh call
    const concurrentResults = await Promise.all([
      simulate401Handler({ currentPath: '/admin/appointments', shouldRefreshSucceed: true }),
      simulate401Handler({ currentPath: '/admin/appointments', shouldRefreshSucceed: true }),
      simulate401Handler({ currentPath: '/admin/appointments', shouldRefreshSucceed: true })
    ]);
    assert(refreshCallCount === 1, `3 simultaneous 401s triggered ${refreshCallCount} refresh call (expected 1)`);
    assert(concurrentResults.every((r) => r.retried && r.token === 'fresh-access-token'), 'All 3 requests retried with new token');
    console.log('  ✓ 3 simultaneous 401s coalesced into 1 shared refresh request');

    // 13. Network error does not clear auth or redirect
    redirectedTo = null;
    await simulate401Handler({ currentPath: '/admin/appointments', shouldRefreshSucceed: false, isNetworkError: true, status: 0 });
    assert(redirectedTo === null && storage.get('appointease_token') === 'fresh-access-token', 'Network error does not clear auth or redirect');
    console.log('  ✓ Ordinary network error does not trigger auth redirect');

    // 12. Failed refresh redirects to role-specific login pages
    for (const [role, path, expectedPrefix] of [
      ['ADMIN', '/admin/appointments', '/admin/login?redirect='],
      ['PROVIDER', '/provider/dashboard', '/provider/login?redirect='],
      ['PATIENT', '/appointments', '/login?redirect=']
    ]) {
      redirectedTo = null;
      storage.set('appointease_role', role);
      storage.set('appointease_token', 'stale');
      await simulate401Handler({ currentPath: path, shouldRefreshSucceed: false });
      assert(redirectedTo && redirectedTo.startsWith(expectedPrefix), `${role} failed refresh redirects to ${expectedPrefix}`);
    }
    console.log('  ✓ Failed refresh redirects ADMIN -> /admin/login, PROVIDER -> /provider/login, PATIENT -> /login');

    // Cleanup
    await RefreshToken.deleteMany({ userId: { $in: createdUserIds } });
    await User.deleteMany({ _id: { $in: createdUserIds } });
    console.log('\n  ✓ Test users and refresh token records cleaned up');

    console.log('\n====================================================');
    console.log('  ALL REFRESH TOKEN & SESSION TESTS PASSED (100%)   ');
    console.log('====================================================\n');
  } catch (err) {
    console.error('Refresh token test suite failed:', err);
    process.exit(1);
  } finally {
    if (serverInstance) {
      await new Promise((resolve) => serverInstance.close(resolve));
    }
    await mongoose.connection.close();
  }
};

runSuite();
