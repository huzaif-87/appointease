require('dotenv').config();
const http = require('http');
const assert = require('assert');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const { app } = require('../src/server');
const { connectDB } = require('../src/config/db');
const { User, Provider, Service, Availability, Appointment } = require('../src/models');
const {
  parseSchedulingIntentWithOpenRouter,
  validateAndNormalizeConstraints,
  setAiClient,
  resetAiClient,
  getKolkataDateInfo
} = require('../src/services/openRouterService');
const {
  parseSchedulingIntentWithRules,
  getSmartTimeRecommendations
} = require('../src/services/aiRecommendationService');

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

const runSuite = async () => {
  console.log('====================================================');
  console.log('  AppointEase — OpenRouter AI & Admin Auth Suite    ');
  console.log('====================================================\n');

  await connectDB();

  // Spin up test server
  await new Promise((resolve) => {
    serverInstance = app.listen(0, '127.0.0.1', () => {
      serverPort = serverInstance.address().port;
      console.log(`Test server running on port ${serverPort}\n`);
      resolve();
    });
  });

  const testAdminEmail = `admin.test.${Date.now()}@appointease.com`;
  const testPatientEmail = `patient.test.${Date.now()}@appointease.com`;
  const testProviderEmail = `dr.provider.${Date.now()}@appointease.com`;
  const plainAdminPassword = 'AdminPassword123!';
  const plainPatientPassword = 'PatientPassword123!';

  let adminUser = null;
  let patientUser = null;
  let providerUser = null;

  try {
    // ----------------------------------------------------
    // SECTION 1: OpenRouter AI Intent Extraction & Resilience
    // ----------------------------------------------------
    console.log('--- SECTION 1: OpenRouter AI Intent Extraction & Resilience ---');

    // 1.1 Successful AI extraction using custom mock client
    setAiClient({
      chat: {
        completions: {
          create: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    specialty: 'Cardiology',
                    dateFrom: '2026-10-15',
                    dateTo: '2026-10-15',
                    timeAfter: '10:00',
                    timeBefore: '13:00',
                    preferredPeriod: 'MORNING',
                    sortPreference: 'earliest'
                  })
                }
              }
            ]
          })
        }
      }
    });

    const mockAiSuccess = await parseSchedulingIntentWithOpenRouter('Find a cardiologist tomorrow morning');
    assert(mockAiSuccess.success === true, 'Mock OpenRouter extraction returns success: true');
    assert(mockAiSuccess.constraints.specialty === 'Cardiology', 'Extracts Cardiology specialty');
    assert(mockAiSuccess.constraints.timeAfter === '10:00', 'Extracts timeAfter 10:00');
    assert(mockAiSuccess.constraints.timeBefore === '13:00', 'Extracts timeBefore 13:00');
    assert(mockAiSuccess.constraints.preferredPeriod === 'MORNING', 'Extracts MORNING period');
    console.log('  ✓ 1.1 Successful OpenRouter response parsing verified');

    // 1.2 Malformed AI output (wrapped in markdown fences or extra text)
    setAiClient(async () => {
      return '```json\n{"specialty": "Dermatology", "timeAfter": "16:00", "preferredPeriod": "AFTERNOON"}\n```';
    });

    const malformedJsonRes = await parseSchedulingIntentWithOpenRouter('Dermatologist after 4 PM');
    assert(malformedJsonRes.success === true, 'Handles markdown-wrapped JSON gracefully');
    assert(malformedJsonRes.constraints.specialty === 'Dermatology', 'Normalizes Dermatology specialty');
    assert(malformedJsonRes.constraints.timeAfter === '16:00', 'Normalizes timeAfter 16:00');
    console.log('  ✓ 1.2 Markdown-fenced AI response cleaned and parsed successfully');

    // 1.3 Model / Client error handling
    setAiClient(async () => {
      const err = new Error('OpenRouter API error (HTTP 429): Rate limit exceeded');
      err.status = 429;
      throw err;
    });

    const rateLimitRes = await parseSchedulingIntentWithOpenRouter('Find a doctor');
    assert(rateLimitRes.success === false, 'Rate limit error caught safely without throwing');
    assert(rateLimitRes.constraints === null, 'Returns constraints: null on rate limit');
    console.log('  ✓ 1.3 HTTP 429 Rate limit handled safely with clean fallback readiness');

    // 1.4 Unconfigured environment fallback behavior
    resetAiClient();
    const originalKey = process.env.OPENROUTER_API_KEY;
    delete process.env.OPENROUTER_API_KEY;

    const unconfiguredRes = await parseSchedulingIntentWithOpenRouter('Find a doctor');
    assert(unconfiguredRes.success === false, 'Returns success: false when API key is missing');
    assert(unconfiguredRes.reason === 'OPENROUTER_API_KEY_NOT_CONFIGURED', 'Identifies missing key reason');
    console.log('  ✓ 1.4 Unconfigured credentials handled safely without crashing');

    // Restore key
    if (originalKey) process.env.OPENROUTER_API_KEY = originalKey;

    // ----------------------------------------------------
    // SECTION 2: Natural-Language Understanding in Fallback Engine
    // ----------------------------------------------------
    console.log('\n--- SECTION 2: Natural-Language Understanding in Rule-Based Fallback ---');

    const dateInfo = getKolkataDateInfo();

    // Query 1: "Find a cardiologist tomorrow morning"
    const q1 = parseSchedulingIntentWithRules('Find a cardiologist tomorrow morning');
    assert(q1.specialty === 'Cardiology', 'Q1 extracts Cardiology');
    assert(q1.dateFrom === dateInfo.tomorrow, 'Q1 dateFrom is tomorrow');
    assert(q1.preferredPeriod === 'MORNING', 'Q1 preferredPeriod is MORNING');
    assert(q1.timeBefore === '12:00', 'Q1 sets morning cutoff timeBefore to 12:00');
    console.log('  ✓ Q1: "Find a cardiologist tomorrow morning" -> Cardiology | Tomorrow | Morning');

    // Query 2: "I need a dermatologist next Monday after 4 PM"
    const q2 = parseSchedulingIntentWithRules('I need a dermatologist next Monday after 4 PM');
    assert(q2.specialty === 'Dermatology', 'Q2 extracts Dermatology');
    assert(q2.timeAfter === '16:00', 'Q2 extracts timeAfter 16:00 (4 PM)');
    assert(q2.preferredDays.includes('Monday'), 'Q2 preferredDays includes Monday');
    console.log('  ✓ Q2: "I need a dermatologist next Monday after 4 PM" -> Dermatology | Monday | 16:00');

    // Query 3: "Find a dentist this weekend"
    const q3 = parseSchedulingIntentWithRules('Find a dentist this weekend');
    assert(q3.specialty === 'Dentistry', 'Q3 extracts Dentistry');
    assert(q3.preferredDays.includes('Saturday') && q3.preferredDays.includes('Sunday'), 'Q3 preferredDays includes Saturday & Sunday');
    assert(q3.dateFrom === dateInfo.thisWeekendStart, 'Q3 dateFrom is Saturday');
    assert(q3.dateTo === dateInfo.thisWeekendEnd, 'Q3 dateTo is Sunday');
    console.log('  ✓ Q3: "Find a dentist this weekend" -> Dentistry | Saturday–Sunday');

    // Query 4: "Book a general physician tomorrow between 10 AM and 1 PM"
    const q4 = parseSchedulingIntentWithRules('Book a general physician tomorrow between 10 AM and 1 PM');
    assert(q4.specialty === 'General Medicine', 'Q4 extracts General Medicine');
    assert(q4.dateFrom === dateInfo.tomorrow, 'Q4 dateFrom is tomorrow');
    assert(q4.timeAfter === '10:00', 'Q4 timeAfter is 10:00');
    assert(q4.timeBefore === '13:00', 'Q4 timeBefore is 13:00 (1 PM)');
    console.log('  ✓ Q4: "Book a general physician tomorrow between 10 AM and 1 PM" -> General Medicine | 10:00 - 13:00');

    // Query 5: "Show available doctors for skin problems"
    const q5 = parseSchedulingIntentWithRules('Show available doctors for skin problems');
    assert(q5.specialty === 'Dermatology', 'Q5 maps "skin problems" to Dermatology');
    console.log('  ✓ Q5: "Show available doctors for skin problems" -> Dermatology');

    // Query 6: "I need a doctor for a heart-related problem"
    const q6 = parseSchedulingIntentWithRules('I need a doctor for a heart-related problem');
    assert(q6.specialty === 'Cardiology', 'Q6 maps "heart-related problem" to Cardiology');
    console.log('  ✓ Q6: "I need a doctor for a heart-related problem" -> Cardiology');

    // Query 7: "Find a physician on Friday evening"
    const q7 = parseSchedulingIntentWithRules('Find a physician on Friday evening');
    assert(q7.specialty === 'General Medicine', 'Q7 maps "physician" to General Medicine');
    assert(q7.preferredPeriod === 'EVENING', 'Q7 preferredPeriod is EVENING');
    assert(q7.timeAfter === '17:00', 'Q7 timeAfter is 17:00 (5 PM)');
    assert(q7.preferredDays.includes('Friday'), 'Q7 preferredDays includes Friday');
    console.log('  ✓ Q7: "Find a physician on Friday evening" -> General Medicine | Friday | Evening');

    // Query 8: "Show available doctors tomorrow"
    const q8 = parseSchedulingIntentWithRules('Show available doctors tomorrow');
    assert(q8.dateFrom === dateInfo.tomorrow, 'Q8 dateFrom is tomorrow');
    assert(q8.sortPreference === 'EARLIEST', 'Q8 sortPreference is EARLIEST');
    console.log('  ✓ Q8: "Show available doctors tomorrow" -> Tomorrow | Earliest');

    // Emergency Query Check: Medical safety disclaimer
    const qEmergency = parseSchedulingIntentWithRules('I think I am having a heart attack with severe chest pain');
    assert(qEmergency.isMedicalAdviceQuery === true, 'Flags life-threatening medical query for triage safety');
    console.log('  ✓ Emergency query flagged for non-clinical administrative safety guidance');

    // ----------------------------------------------------
    // SECTION 3: Admin Authentication & RBAC Enforcement
    // ----------------------------------------------------
    console.log('\n--- SECTION 3: Admin Authentication & RBAC Enforcement ---');

    // Create test accounts
    adminUser = await User.create({
      name: 'System Admin',
      email: testAdminEmail,
      password: plainAdminPassword,
      role: 'ADMIN',
      phone: '9876543210'
    });

    patientUser = await User.create({
      name: 'Test Patient',
      email: testPatientEmail,
      password: plainPatientPassword,
      role: 'PATIENT',
      phone: '9876543211'
    });

    providerUser = await User.create({
      name: 'Dr. Test Provider',
      email: testProviderEmail,
      password: 'ProviderPass123!',
      role: 'PROVIDER',
      phone: '9876543212'
    });

    // 3.1 Valid Admin Login
    const adminLoginRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: {
        email: testAdminEmail,
        password: plainAdminPassword,
        portal: 'ADMIN'
      }
    });
    assert(adminLoginRes.status === 200, 'Valid admin login returns 200 OK');
    assert(adminLoginRes.data?.data?.user?.role === 'ADMIN', 'Returned user role is ADMIN');
    assert(typeof adminLoginRes.data?.data?.token === 'string', 'Returns signed JWT bearer token');
    const adminToken = adminLoginRes.data.data.token;
    console.log('  ✓ 3.1 Valid admin login returns 200 OK with ADMIN token');

    // 3.2 Invalid Admin Password
    const invalidAdminLogin = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: {
        email: testAdminEmail,
        password: 'WrongPassword123!',
        portal: 'ADMIN'
      }
    });
    assert(invalidAdminLogin.status === 401, 'Invalid admin password returns 401 Unauthorized');
    assert(invalidAdminLogin.data?.errorCode === 'INVALID_CREDENTIALS', 'Returns errorCode: INVALID_CREDENTIALS');
    console.log('  ✓ 3.2 Invalid admin credentials rejected with 401');

    // 3.3 Patient Role cannot login via Admin Portal
    const patientAdminPortalLogin = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: {
        email: testPatientEmail,
        password: plainPatientPassword,
        portal: 'ADMIN'
      }
    });
    assert(patientAdminPortalLogin.status === 403, 'Patient attempting admin portal login receives 403 Forbidden');
    assert(patientAdminPortalLogin.data?.errorCode === 'ADMIN_PORTAL_FORBIDDEN', 'Returns errorCode: ADMIN_PORTAL_FORBIDDEN');
    console.log('  ✓ 3.3 Patient role blocked from Admin Portal with 403 Forbidden');

    // 3.4 Patient token cannot access Admin API endpoint
    const patientLoginRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: {
        email: testPatientEmail,
        password: plainPatientPassword,
        portal: 'PATIENT'
      }
    });
    const patientToken = patientLoginRes.data?.data?.token;

    const patientAdminAccess = await makeRequest({
      method: 'GET',
      path: '/api/admin/overview',
      headers: { Authorization: `Bearer ${patientToken}` }
    });
    assert(patientAdminAccess.status === 403, 'Patient token accessing /api/admin/overview receives 403');
    console.log('  ✓ 3.4 Patient role denied access to admin APIs (403)');

    // 3.5 Provider token cannot access Admin API endpoint
    const providerLoginRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: {
        email: testProviderEmail,
        password: 'ProviderPass123!',
        portal: 'PROVIDER'
      }
    });
    const providerToken = providerLoginRes.data?.data?.token;

    const providerAdminAccess = await makeRequest({
      method: 'GET',
      path: '/api/admin/overview',
      headers: { Authorization: `Bearer ${providerToken}` }
    });
    assert(providerAdminAccess.status === 403, 'Provider token accessing /api/admin/overview receives 403');
    console.log('  ✓ 3.5 Provider role denied access to admin APIs (403)');

    // 3.6 Admin token accesses Admin API endpoint
    const adminApiAccess = await makeRequest({
      method: 'GET',
      path: '/api/admin/overview',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert(adminApiAccess.status === 200, 'Admin token successfully accesses /api/admin/overview (200 OK)');
    assert(adminApiAccess.data?.success === true, 'Overview data returned successfully');
    console.log('  ✓ 3.6 Admin token authorized on /api/admin/overview (200 OK)');

    // 3.7 Expired / Malformed JWT handling
    const malformedTokenAccess = await makeRequest({
      method: 'GET',
      path: '/api/admin/overview',
      headers: { Authorization: 'Bearer this.is.an.invalid.token' }
    });
    assert(malformedTokenAccess.status === 401, 'Malformed JWT token returns 401 Unauthorized');
    console.log('  ✓ 3.7 Malformed or expired JWT token returns 401');

    // 3.8 Anonymous access blocked
    const anonymousAdminAccess = await makeRequest({
      method: 'GET',
      path: '/api/admin/overview'
    });
    assert(anonymousAdminAccess.status === 401, 'Anonymous access to admin API returns 401');
    console.log('  ✓ 3.8 Anonymous access blocked with 401');

    // ----------------------------------------------------
    // SECTION 4: End-to-End Smart Search API Execution
    // ----------------------------------------------------
    console.log('\n--- SECTION 4: End-to-End Smart Recommendations API ---');

    // Set mock OpenRouter response to return verified clinical search parameters
    setAiClient(async () => {
      return JSON.stringify({
        specialty: 'Cardiology',
        timeAfter: '09:00',
        timeBefore: '18:00',
        sortPreference: 'earliest'
      });
    });

    const smartSearchRes = await makeRequest({
      method: 'POST',
      path: '/api/ai/time-recommendations',
      headers: { Authorization: `Bearer ${patientToken}` },
      body: { query: 'Cardiologist appointment as soon as possible' }
    });

    assert(smartSearchRes.status === 200, 'POST /api/ai/time-recommendations returns 200 OK');
    assert(smartSearchRes.data?.success === true, 'Smart recommendation response is success: true');
    assert(Array.isArray(smartSearchRes.data?.data?.recommendations), 'Returns recommendations array');
    console.log('  ✓ 4.1 End-to-end Smart Search API executes cleanly with authenticated patient');

    // Cleanup test users
    await User.deleteMany({ _id: { $in: [adminUser._id, patientUser._id, providerUser._id] } });
    console.log('\n  ✓ Test records cleaned up');

    console.log('\n====================================================');
    console.log('  ALL OPENROUTER & ADMIN AUTH TESTS PASSED (100%)   ');
    console.log('====================================================\n');
  } catch (err) {
    console.error('Test suite failed:', err);
    process.exit(1);
  } finally {
    resetAiClient();
    if (serverInstance) {
      await new Promise((resolve) => serverInstance.close(resolve));
    }
    await mongoose.connection.close();
  }
};

runSuite();
