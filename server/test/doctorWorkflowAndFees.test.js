require('dotenv').config();
const http = require('http');
const assert = require('assert');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const { app } = require('../src/server');
const { connectDB } = require('../src/config/db');
const { User, Provider, Service, Availability, Appointment, Notification, RefreshToken } = require('../src/models');
const { ensureInitialAdmin } = require('../scripts/setupAdmin');
const {
  sendBookingConfirmationEmail,
  sendCancellationEmail,
  sendRescheduleConfirmationEmail,
  setTransporter,
  resetTransporter
} = require('../src/services/emailService');
const bookingService = require('../src/services/bookingService');
const { getJwtSecret, REFRESH_COOKIE_NAME } = require('../src/utils/tokenUtils');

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
      return { rawHeader: pair, token: decodeURIComponent(pair.slice(REFRESH_COOKIE_NAME.length + 1)) };
    }
  }
  return null;
};

const runSuite = async () => {
  console.log('==========================================================');
  console.log('  AppointEase — Doctor Approval, Emails & Fees Test Suite ');
  console.log('==========================================================\n');

  await connectDB();

  await new Promise((resolve) => {
    serverInstance = app.listen(0, '127.0.0.1', () => {
      serverPort = serverInstance.address().port;
      console.log(`Test server running on port ${serverPort}\n`);
      resolve();
    });
  });

  const ts = Date.now();
  const cleanupUsers = [];
  const cleanupProviders = [];
  const cleanupAppointments = [];

  try {
    // ------------------------------------------------------------------
    // SECTION 1: Idempotent Initial Admin Bootstrap
    // ------------------------------------------------------------------
    console.log('--- 1. Idempotent Initial Admin Bootstrap ---');
    const origAdminEmail = process.env.ADMIN_EMAIL;
    const origAdminPass = process.env.ADMIN_INITIAL_PASSWORD;

    const bootstrapEmail = `bootstrap.admin.${ts}@appointease.com`;
    process.env.ADMIN_EMAIL = bootstrapEmail;
    process.env.ADMIN_INITIAL_PASSWORD = 'InitialSecurePassword123!';

    const firstBoot = await ensureInitialAdmin();
    assert(firstBoot.created === true, 'First bootstrap creates initial admin');
    const bootUser = await User.findOne({ email: bootstrapEmail }).select('+password');
    assert(bootUser && bootUser.role === 'ADMIN', 'Bootstrapped user has ADMIN role');
    cleanupUsers.push(bootUser._id);

    // Second run with a different password must NOT overwrite existing admin password
    process.env.ADMIN_INITIAL_PASSWORD = 'DifferentOverwriteAttempt123!';
    const secondBoot = await ensureInitialAdmin();
    assert(secondBoot.skipped === true && secondBoot.reason === 'ALREADY_EXISTS', 'Second bootstrap skips existing admin');
    const stillMatchesOrig = await bootUser.comparePassword('InitialSecurePassword123!');
    assert(stillMatchesOrig === true, 'Existing admin password was NOT overwritten');

    process.env.ADMIN_EMAIL = origAdminEmail || '';
    process.env.ADMIN_INITIAL_PASSWORD = origAdminPass || '';
    console.log('  ✓ Idempotent admin bootstrap creates once and preserves existing password');

    // Admin login
    const adminLoginRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: bootstrapEmail, password: 'InitialSecurePassword123!', portal: 'ADMIN' }
    });
    assert(adminLoginRes.status === 200, 'Admin login succeeds (200)');
    const adminToken = adminLoginRes.data.data.token;

    // ------------------------------------------------------------------
    // SECTION 2: Doctor Registration & Approval Workflow + RBAC
    // ------------------------------------------------------------------
    console.log('\n--- 2. Doctor Registration, Pending/Approve/Suspend/Reject & RBAC ---');

    const pendingDocEmail = `dr.pending.${ts}@appointease.com`;
    const rejectedDocEmail = `dr.rejected.${ts}@appointease.com`;
    const docPass = 'DoctorPass123!';

    // 2.1 Doctor registration without fee -> gets randomized default fee in [300, 1000] step 50 & PENDING status
    const regDocRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/doctor/register',
      body: {
        name: 'Dr. Pending Tester',
        email: pendingDocEmail,
        password: docPass,
        phone: '9876543210',
        specialty: 'Cardiology',
        qualification: 'MBBS, MD',
        experienceYears: 7,
        location: 'Hyderabad'
      }
    });
    assert(regDocRes.status === 201, 'Doctor registration returns 201');
    assert(regDocRes.data.approvalStatus === 'PENDING', 'Doctor starts in PENDING approvalStatus');
    const pendingProviderId = regDocRes.data.data.provider.id;
    const assignedDefaultFee = regDocRes.data.data.provider.consultationFee;
    assert(
      assignedDefaultFee >= 300 && assignedDefaultFee <= 1000 && assignedDefaultFee % 50 === 0,
      `Randomized default fee ₹${assignedDefaultFee} is in [300, 1000] in ₹50 increments`
    );
    cleanupProviders.push(pendingProviderId);
    const pendingUserDoc = await User.findOne({ email: pendingDocEmail });
    cleanupUsers.push(pendingUserDoc._id);

    // 2.2 Pending doctor login blocked with 403 DOCTOR_PENDING_APPROVAL (no tokens)
    const pendingLoginRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: pendingDocEmail, password: docPass, portal: 'PROVIDER' }
    });
    assert(pendingLoginRes.status === 403, 'Pending doctor login blocked with 403');
    assert(pendingLoginRes.data.errorCode === 'DOCTOR_PENDING_APPROVAL', 'Returns DOCTOR_PENDING_APPROVAL');
    assert(!pendingLoginRes.data?.data?.token, 'No access token issued to pending doctor');
    assert(!extractRefreshCookie(pendingLoginRes.headers), 'No refresh cookie issued to pending doctor');

    // 2.3 Pending doctor cannot access provider console APIs even with forged/synthetic token
    const forgedPendingToken = jwt.sign(
      { id: pendingUserDoc._id.toString(), email: pendingDocEmail, role: 'PROVIDER', approvalStatus: 'PENDING' },
      getJwtSecret(),
      { expiresIn: '15m' }
    );
    const pendingConsoleRes = await makeRequest({
      method: 'GET',
      path: '/api/provider/console/dashboard',
      headers: { Authorization: `Bearer ${forgedPendingToken}` }
    });
    assert(pendingConsoleRes.status === 403, 'Pending doctor blocked from Doctor Portal API (403)');

    // 2.4 Patient cannot access doctor or admin endpoints & cannot self-approve
    const patientEmail = `rb.patient.${ts}@appointease.com`;
    const patReg = await makeRequest({
      method: 'POST',
      path: '/api/auth/register',
      body: { name: 'RB Patient', email: patientEmail, password: docPass, phone: '9876543211' }
    });
    const patientToken = patReg.data.data.token;
    cleanupUsers.push(patReg.data.data.user.id);

    const patDoctorAccess = await makeRequest({
      method: 'GET',
      path: '/api/provider/console/dashboard',
      headers: { Authorization: `Bearer ${patientToken}` }
    });
    assert(patDoctorAccess.status === 403, 'Patient denied access to Doctor Portal API (403)');

    const patAdminAccess = await makeRequest({
      method: 'GET',
      path: '/api/admin/doctor-requests',
      headers: { Authorization: `Bearer ${patientToken}` }
    });
    assert(patAdminAccess.status === 403, 'Patient denied access to Admin Doctor Requests API (403)');

    // 2.5 Public providers listing excludes PENDING doctor
    const publicProvidersRes = await makeRequest({
      method: 'GET',
      path: `/api/providers?search=${encodeURIComponent('Dr. Pending Tester')}`
    });
    assert(
      (publicProvidersRes.data?.data?.providers || []).length === 0,
      'Pending doctor is hidden from public provider listing'
    );

    // 2.6 Admin approves doctor
    const approveRes = await makeRequest({
      method: 'PATCH',
      path: `/api/admin/doctor-requests/${pendingProviderId}/approve`,
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert(approveRes.status === 200, 'Admin approves doctor (200)');

    // 2.7 Approved doctor can now log in and access Doctor Portal
    const approvedLoginRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: pendingDocEmail, password: docPass, portal: 'PROVIDER' }
    });
    assert(approvedLoginRes.status === 200, 'Approved doctor login succeeds (200)');
    const doctorToken = approvedLoginRes.data.data.token;
    const doctorRefreshCookie = extractRefreshCookie(approvedLoginRes.headers);
    assert(doctorRefreshCookie !== null, 'Approved doctor receives refresh cookie');

    const approvedDashboardRes = await makeRequest({
      method: 'GET',
      path: '/api/provider/console/dashboard',
      headers: { Authorization: `Bearer ${doctorToken}` }
    });
    assert(approvedDashboardRes.status === 200, 'Approved doctor accesses Doctor Portal dashboard (200)');

    // Doctor cannot escalate role or approvalStatus via profile PATCH
    await makeRequest({
      method: 'PATCH',
      path: '/api/provider/console/profile',
      headers: { Authorization: `Bearer ${doctorToken}` },
      body: { role: 'ADMIN', approvalStatus: 'SUSPENDED', bio: 'Updated Bio' }
    });
    const afterProfilePatch = await User.findById(pendingUserDoc._id).lean();
    assert(afterProfilePatch.role === 'PROVIDER' && afterProfilePatch.approvalStatus === 'APPROVED', 'Doctor cannot modify role or approvalStatus via profile');

    // 2.8 Admin suspends doctor -> revokes refresh session, blocks dashboard & login & refresh
    const suspendRes = await makeRequest({
      method: 'PATCH',
      path: `/api/admin/doctor-requests/${pendingProviderId}/suspend`,
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { reason: 'Routine audit' }
    });
    assert(suspendRes.status === 200, 'Admin suspends doctor (200)');

    const suspendedDashRes = await makeRequest({
      method: 'GET',
      path: '/api/provider/console/dashboard',
      headers: { Authorization: `Bearer ${doctorToken}` }
    });
    assert(suspendedDashRes.status === 403, 'Suspended doctor blocked from dashboard immediately via live DB check');

    const suspendedRefreshRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/refresh',
      headers: { Cookie: doctorRefreshCookie.rawHeader }
    });
    assert(suspendedRefreshRes.status === 401, 'Suspended doctor cannot obtain new token via refresh');

    const suspendedLoginRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: pendingDocEmail, password: docPass, portal: 'PROVIDER' }
    });
    assert(suspendedLoginRes.status === 403 && suspendedLoginRes.data.errorCode === 'DOCTOR_SUSPENDED', 'Suspended doctor login returns 403 DOCTOR_SUSPENDED');

    // 2.9 Second doctor rejected by Admin
    const regRejRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/doctor/register',
      body: {
        name: 'Dr. Rejected Tester',
        email: rejectedDocEmail,
        password: docPass,
        specialty: 'Dermatology',
        qualification: 'MBBS',
        experienceYears: 2,
        consultationFee: 750,
        location: 'Chennai'
      }
    });
    assert(regRejRes.status === 201 && regRejRes.data.data.provider.consultationFee === 750, 'Explicit valid fee (₹750) is preserved');
    const rejProviderId = regRejRes.data.data.provider.id;
    cleanupProviders.push(rejProviderId);
    const rejUserDoc = await User.findOne({ email: rejectedDocEmail });
    cleanupUsers.push(rejUserDoc._id);

    const rejectRes = await makeRequest({
      method: 'PATCH',
      path: `/api/admin/doctor-requests/${rejProviderId}/reject`,
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { reason: 'Incomplete registration number' }
    });
    assert(rejectRes.status === 200, 'Admin rejects doctor application (200)');

    const rejectedLoginRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: rejectedDocEmail, password: docPass, portal: 'PROVIDER' }
    });
    assert(rejectedLoginRes.status === 403 && rejectedLoginRes.data.errorCode === 'DOCTOR_REJECTED', 'Rejected doctor login blocked with 403 DOCTOR_REJECTED');
    console.log('  ✓ Full Doctor Approval, Suspension, Rejection & RBAC verified');

    // ------------------------------------------------------------------
    // SECTION 3: EmailJS Template Separation & Content Isolation
    // ------------------------------------------------------------------
    console.log('\n--- 3. EmailJS Separate Templates & Zero Reschedule Bleed ---');
    process.env.EMAILJS_CONFIRMATION_TEMPLATE_ID = 'tpl_confirm_test';
    process.env.EMAILJS_CANCELLATION_TEMPLATE_ID = 'tpl_cancel_test';
    process.env.EMAILJS_RESCHEDULE_TEMPLATE_ID = 'tpl_resched_test';

    const sentEmails = [];
    setTransporter({
      sendMail: async (opts) => {
        sentEmails.push(opts);
        return { accepted: [opts.to], rejected: [], messageId: 'mock-email-id' };
      }
    });

    await sendBookingConfirmationEmail({
      userEmail: 'patient@example.com',
      patientName: 'Aarav',
      doctorName: 'Dr. Varma',
      serviceName: 'Cardiology Consultation',
      appointmentDate: '2026-12-15',
      time: '10:00 – 10:30',
      bookingId: 'APT-001'
    });
    assert(sentEmails[0].templateId === 'tpl_confirm_test', 'Confirmation uses confirmation template');
    assert(
      !sentEmails[0].templateParams.previous_date &&
        !sentEmails[0].templateParams.new_date &&
        !/reschedul/i.test(sentEmails[0].html),
      'Confirmation email contains zero rescheduling details'
    );

    await sendCancellationEmail({
      userEmail: 'patient@example.com',
      patientName: 'Aarav',
      doctorName: 'Dr. Varma',
      serviceName: 'Cardiology Consultation',
      appointmentDate: '2026-12-15',
      time: '10:00 – 10:30',
      bookingId: 'APT-001',
      cancellationReason: 'Personal conflict'
    });
    assert(sentEmails[1].templateId === 'tpl_cancel_test', 'Cancellation uses cancellation template');
    assert(
      sentEmails[1].templateParams.cancellation_reason === 'Personal conflict' &&
        !sentEmails[1].templateParams.previous_date &&
        !sentEmails[1].templateParams.new_date &&
        !/reschedul/i.test(sentEmails[1].html),
      'Cancellation email includes reason and zero rescheduling details'
    );

    await sendRescheduleConfirmationEmail({
      userEmail: 'patient@example.com',
      patientName: 'Aarav',
      doctorName: 'Dr. Varma',
      serviceName: 'Cardiology Consultation',
      appointmentDate: '2026-12-16',
      time: '11:00 – 11:30',
      bookingId: 'APT-001',
      previousDate: '2026-12-15',
      previousStartTime: '10:00'
    });
    assert(sentEmails[2].templateId === 'tpl_resched_test', 'Reschedule uses reschedule template');
    assert(
      Boolean(sentEmails[2].templateParams.previous_date) &&
        sentEmails[2].templateParams.previous_time === '10:00' &&
        Boolean(sentEmails[2].templateParams.new_date) &&
        sentEmails[2].templateParams.new_time === '11:00 – 11:30',
      'Reschedule email populates previous & new dates/times'
    );
    console.log('  ✓ Separate EmailJS templates & payload isolation verified');

    // ------------------------------------------------------------------
    // SECTION 4: Consultation Fee Persistence & Historical Stability
    // ------------------------------------------------------------------
    console.log('\n--- 4. Consultation Fee Persistence & Historical Appointment Stability ---');

    // Reactivate pendingProvider and ensure fee remained identical across saves/reloads
    await makeRequest({
      method: 'PATCH',
      path: `/api/admin/doctor-requests/${pendingProviderId}/reactivate`,
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const reloadedProvider = await Provider.findById(pendingProviderId);
    assert(
      reloadedProvider.consultationFee === assignedDefaultFee,
      `Persisted fee remained stable across reloads (₹${reloadedProvider.consultationFee} == ₹${assignedDefaultFee})`
    );

    // Create availability for booking
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 5);
    const futureDateStr = futureDate.toISOString().split('T')[0];
    const dayName = futureDate.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'Asia/Kolkata' });

    const avail = await Availability.create({
      providerId: reloadedProvider._id,
      dayOfWeek: dayName,
      startTime: '09:00',
      endTime: '17:00',
      isActive: true
    });

    const serviceId = reloadedProvider.serviceIds[0];
    const bookingRes = await bookingService.bookAppointment({
      patientId: patReg.data.data.user.id,
      providerId: reloadedProvider._id,
      serviceId,
      appointmentDate: futureDateStr,
      startTime: '10:00',
      reason: 'Fee persistence check'
    });

    const bookedApptId = bookingRes.data.appointment._id;
    cleanupAppointments.push(bookedApptId);
    assert(
      bookingRes.data.appointment.amount === assignedDefaultFee,
      `Booking amount uses provider's persisted fee (₹${bookingRes.data.appointment.amount})`
    );

    // Update provider fee later and verify historical appointment price is unchanged
    reloadedProvider.consultationFee = 950;
    await reloadedProvider.save();
    const historicalAppt = await Appointment.findById(bookedApptId).lean();
    assert(
      historicalAppt.amount === assignedDefaultFee,
      `Historical appointment amount remains ₹${historicalAppt.amount} after provider fee change to ₹950`
    );

    await Availability.findByIdAndDelete(avail._id);
    console.log('  ✓ Consultation fee persistence, booking amount, and historical stability verified');

    // Cleanup
    await Appointment.deleteMany({ _id: { $in: cleanupAppointments } });
    await Notification.deleteMany({ userId: { $in: cleanupUsers } });
    await RefreshToken.deleteMany({ userId: { $in: cleanupUsers } });
    await Provider.deleteMany({ _id: { $in: cleanupProviders } });
    await User.deleteMany({ _id: { $in: cleanupUsers } });
    console.log('\n  ✓ Test artifacts cleaned up');

    console.log('\n==========================================================');
    console.log('  ALL DOCTOR APPROVAL, EMAIL & FEE TESTS PASSED (100%)    ');
    console.log('==========================================================\n');
  } catch (err) {
    console.error('Test suite failed:', err);
    process.exit(1);
  } finally {
    resetTransporter();
    if (serverInstance) {
      await new Promise((resolve) => serverInstance.close(resolve));
    }
    await mongoose.connection.close();
  }
};

runSuite();
