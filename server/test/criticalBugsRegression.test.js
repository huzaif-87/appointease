require('dotenv').config();
process.env.NODE_ENV = 'test';

const assert = require('assert');
const http = require('http');
const mongoose = require('mongoose');
const { connectDB } = require('../src/config/db');
const { app } = require('../src/server');
const { User, Provider, Service, Availability, Appointment, Notification, RefreshToken } = require('../src/models');
const emailService = require('../src/services/emailService');

let server;
let baseUrl;

const makeRequest = async ({ method = 'GET', path, body = null, headers = {} }) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
};

const runTests = async () => {
  const cleanupUsers = [];
  const cleanupProviders = [];
  const cleanupServices = [];
  const cleanupAvailabilities = [];
  const cleanupAppointments = [];

  try {
    console.log('\n==========================================================');
    console.log('  AppointEase — Critical Bugs Regression Test Suite       ');
    console.log('==========================================================\n');

    await connectDB();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;

    const ts = Date.now();

    // Create Admin & Patient for test isolation
    const adminUser = await User.create({
      name: 'Regression Admin',
      email: `reg.admin.${ts}@example.com`,
      password: 'Password@123',
      role: 'ADMIN',
      approvalStatus: 'APPROVED',
      phone: '9876543210'
    });
    cleanupUsers.push(adminUser._id);

    const adminLogin = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: adminUser.email, password: 'Password@123', portal: 'ADMIN' }
    });
    assert.strictEqual(adminLogin.status, 200, 'Admin login must succeed');
    const adminToken = adminLogin.data.data.token;

    const patientUser = await User.create({
      name: 'Regression Patient',
      email: `reg.patient.${ts}@example.com`,
      password: 'Password@123',
      role: 'PATIENT',
      approvalStatus: 'APPROVED',
      phone: '9876543211'
    });
    cleanupUsers.push(patientUser._id);

    const patientLogin = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: patientUser.email, password: 'Password@123' }
    });
    assert.strictEqual(patientLogin.status, 200, 'Patient login must succeed');
    const patientToken = patientLogin.data.data.token;

    // ------------------------------------------------------------------
    // 1. EMAIL TEMPLATE & PAYLOAD ISOLATION TESTS
    // ------------------------------------------------------------------
    console.log('--- 1. Email Template & Rescheduling Section Isolation ---');
    process.env.EMAILJS_TEMPLATE_ID = 'template_default_test';
    process.env.EMAILJS_CONFIRMATION_TEMPLATE_ID = 'template_confirm_test';
    process.env.EMAILJS_CANCELLATION_TEMPLATE_ID = 'template_cancel_test';
    process.env.EMAILJS_RESCHEDULE_TEMPLATE_ID = 'template_resched_test';

    const captured = [];
    emailService.setTransporter({
      sendMail: async (payload) => {
        captured.push(payload);
        return { accepted: [payload.to], rejected: [], messageId: `<reg-${captured.length}>` };
      }
    });

    await emailService.sendBookingConfirmationEmail({
      userEmail: 'patient@example.com',
      patientName: 'Aarav',
      doctorName: 'Dr. Test',
      serviceName: 'Cardiology Checkup',
      appointmentDate: '2026-12-20',
      time: '10:00 – 10:30',
      bookingId: 'APT-REG-001',
      amount: 750
    });

    await emailService.sendCancellationEmail({
      userEmail: 'patient@example.com',
      patientName: 'Aarav',
      doctorName: 'Dr. Test',
      serviceName: 'Cardiology Checkup',
      appointmentDate: '2026-12-20',
      time: '10:00 – 10:30',
      bookingId: 'APT-REG-001',
      cancellationReason: 'Personal conflict'
    });

    await emailService.sendRescheduleConfirmationEmail({
      userEmail: 'patient@example.com',
      patientName: 'Aarav',
      doctorName: 'Dr. Test',
      serviceName: 'Cardiology Checkup',
      appointmentDate: '2026-12-22',
      time: '14:00',
      bookingId: 'APT-REG-001',
      previousDate: '2026-12-20',
      previousStartTime: '10:00'
    });

    emailService.resetTransporter();

    const [confirmMail, cancelMail, reschedMail] = captured;
    assert.strictEqual(confirmMail.templateId, 'template_confirm_test');
    assert(!confirmMail.html.includes('Rescheduling Details'), 'Confirmation HTML must exclude Rescheduling Details');
    assert(!('previous_date' in confirmMail.templateParams), 'Confirmation params must exclude previous_date');
    assert(!('new_date' in confirmMail.templateParams), 'Confirmation params must exclude new_date');
    assert(confirmMail.html.includes('₹750'), 'Confirmation HTML should include booking fee when provided');

    assert.strictEqual(cancelMail.templateId, 'template_cancel_test');
    assert(!cancelMail.html.includes('Rescheduling Details'), 'Cancellation HTML must exclude Rescheduling Details');
    assert(!('previous_date' in cancelMail.templateParams), 'Cancellation params must exclude previous_date');
    assert(!('new_date' in cancelMail.templateParams), 'Cancellation params must exclude new_date');
    assert(cancelMail.html.includes('Personal conflict'), 'Cancellation HTML must include reason');

    assert.strictEqual(reschedMail.templateId, 'template_resched_test');
    assert(reschedMail.html.includes('Rescheduling Details'), 'Reschedule HTML must include Rescheduling Details');
    assert(reschedMail.templateParams.previous_time === '10:00', 'Reschedule params must include previous_time');
    assert(reschedMail.templateParams.new_time === '14:00', 'Reschedule params must include new_time');
    console.log('  ✓ Email template IDs & rescheduling isolation verified');

    // ------------------------------------------------------------------
    // 2. DOCTOR APPROVAL WORKFLOW TESTS
    // ------------------------------------------------------------------
    console.log('\n--- 2. Doctor Registration & Admin Approval Visibility ---');

    const docEmail = `reg.doctor.${ts}@example.com`;
    const regRes = await makeRequest({
      method: 'POST',
      path: '/api/auth/doctor/register',
      body: {
        name: 'Dr. Regression Test',
        email: docEmail,
        password: 'Password@123',
        phone: '9876543212',
        specialty: 'Cardiology',
        qualification: 'MBBS, MD',
        experienceYears: 8,
        consultationFee: 650,
        location: 'Hyderabad'
      }
    });
    assert.strictEqual(regRes.status, 201, 'Doctor registration should return 201');
    const docProviderId = regRes.data.data.provider.id;
    cleanupProviders.push(docProviderId);
    const docUser = await User.findOne({ email: docEmail });
    cleanupUsers.push(docUser._id);

    // Pending doctor visible in Admin overview & doctor-requests
    const overviewRes = await makeRequest({
      method: 'GET',
      path: '/api/admin/overview',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.strictEqual(overviewRes.status, 200);
    assert(overviewRes.data.data.kpis.pendingDoctorRequests >= 1, 'Overview KPI must count pending doctor requests');

    const listPendingRes = await makeRequest({
      method: 'GET',
      path: '/api/admin/doctor-requests?status=PENDING',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.strictEqual(listPendingRes.status, 200);
    assert(
      listPendingRes.data.data.requests.some((r) => String(r._id) === docProviderId),
      'Pending doctor must appear in GET /api/admin/doctor-requests?status=PENDING'
    );

    // Pending doctor cannot log in or access portal APIs
    const pendingLogin = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: docEmail, password: 'Password@123', portal: 'PROVIDER' }
    });
    assert.strictEqual(pendingLogin.status, 403, 'Pending doctor login must be rejected with 403');

    // Admin approves doctor -> status persists and portal access succeeds
    const approveRes = await makeRequest({
      method: 'PATCH',
      path: `/api/admin/doctor-requests/${docProviderId}/approve`,
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.strictEqual(approveRes.status, 200);
    assert.strictEqual(approveRes.data.data.provider.approvalStatus, 'APPROVED');

    const approvedLogin = await makeRequest({
      method: 'POST',
      path: '/api/auth/login',
      body: { email: docEmail, password: 'Password@123', portal: 'PROVIDER' }
    });
    assert.strictEqual(approvedLogin.status, 200, 'Approved doctor must be able to log in');
    const docToken = approvedLogin.data.data.token;

    const dashApproved = await makeRequest({
      method: 'GET',
      path: '/api/provider/console/dashboard',
      headers: { Authorization: `Bearer ${docToken}` }
    });
    assert.strictEqual(dashApproved.status, 200, 'Approved doctor must access provider dashboard');

    // Admin rejects doctor -> status persists and portal access is blocked
    const rejectRes = await makeRequest({
      method: 'PATCH',
      path: `/api/admin/doctor-requests/${docProviderId}/reject`,
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { reason: 'Incomplete license' }
    });
    assert.strictEqual(rejectRes.status, 200);
    assert.strictEqual(rejectRes.data.data.provider.approvalStatus, 'REJECTED');

    const dashRejected = await makeRequest({
      method: 'GET',
      path: '/api/provider/console/dashboard',
      headers: { Authorization: `Bearer ${docToken}` }
    });
    assert.strictEqual(dashRejected.status, 403, 'Rejected doctor must be blocked from provider dashboard');
    console.log('  ✓ Doctor approval visibility, persistence, and portal RBAC verified');

    // ------------------------------------------------------------------
    // 3. CONSULTATION PRICING CONSISTENCY TESTS
    // ------------------------------------------------------------------
    console.log('\n--- 3. Consultation Price Consistency & Authoritative Snapshot ---');

    // Reactivate doctor for booking tests
    await makeRequest({
      method: 'PATCH',
      path: `/api/admin/doctor-requests/${docProviderId}/reactivate`,
      headers: { Authorization: `Bearer ${adminToken}` }
    });

    // Admin creates a service with explicit price 450 (must NOT become ₹1)
    const createSrvRes = await makeRequest({
      method: 'POST',
      path: '/api/admin/services',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        name: `Regression Cardiology ${ts}`,
        category: 'Cardiology',
        durationMinutes: 30,
        price: 450,
        status: 'ACTIVE'
      }
    });
    assert.strictEqual(createSrvRes.status, 201, 'Admin service creation should succeed');
    assert.strictEqual(createSrvRes.data.data.service.price, 450, 'Service price must persist as 450, not ₹1');
    const srvId = createSrvRes.data.data.service._id;
    cleanupServices.push(srvId);

    // Admin updates service price to 550
    const updSrvRes = await makeRequest({
      method: 'PATCH',
      path: `/api/admin/services/${srvId}`,
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { price: 550 }
    });
    assert.strictEqual(updSrvRes.status, 200);
    assert.strictEqual(updSrvRes.data.data.service.price, 550, 'Updated service price must persist as 550');

    // Admin updates provider fee to 800 & links service
    const updProvRes = await makeRequest({
      method: 'PATCH',
      path: `/api/admin/providers/${docProviderId}`,
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { consultationFee: 800, serviceIds: [srvId] }
    });
    assert.strictEqual(updProvRes.status, 200);
    assert.strictEqual(updProvRes.data.data.provider.consultationFee, 800);

    // Provider listing & detail show updated fee (800)
    const provDetail = await makeRequest({ method: 'GET', path: `/api/providers/${docProviderId}` });
    assert.strictEqual(provDetail.status, 200);
    assert.strictEqual(provDetail.data.data.consultationFee, 800);

    const provList = await makeRequest({ method: 'GET', path: `/api/providers?search=${encodeURIComponent(docEmail.split('@')[0])}` });
    assert.strictEqual(provList.status, 200);

    // Add availability for future date
    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 6);
    const futureDateStr = futureDate.toISOString().split('T')[0];
    const dayName = futureDate.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'Asia/Kolkata' });

    const avail = await Availability.create({
      providerId: docProviderId,
      dayOfWeek: dayName,
      startTime: '09:00',
      endTime: '17:00',
      isActive: true
    });
    cleanupAvailabilities.push(avail._id);

    // Patient books appointment while passing manipulated client-side amount=1 -> server ignores and stores 800
    const book1Res = await makeRequest({
      method: 'POST',
      path: '/api/appointments',
      headers: { Authorization: `Bearer ${patientToken}` },
      body: {
        providerId: docProviderId,
        serviceId: srvId,
        appointmentDate: futureDateStr,
        startTime: '10:00',
        amount: 1,
        price: 1,
        consultationFee: 1,
        reason: 'Price tamper test'
      }
    });
    assert.strictEqual(book1Res.status, 201, `Booking 1 should succeed: ${JSON.stringify(book1Res.data)}`);
    assert.strictEqual(book1Res.data.data.appointment.amount, 800, 'Booking must ignore manipulated client price and use 800');
    const apt1Id = book1Res.data.data.appointment._id;
    cleanupAppointments.push(apt1Id);

    // Admin updates provider fee to 950 -> future booking uses 950, historical booking retains 800
    await makeRequest({
      method: 'PATCH',
      path: `/api/admin/providers/${docProviderId}`,
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { consultationFee: 950 }
    });

    const book2Res = await makeRequest({
      method: 'POST',
      path: '/api/appointments',
      headers: { Authorization: `Bearer ${patientToken}` },
      body: {
        providerId: docProviderId,
        serviceId: srvId,
        appointmentDate: futureDateStr,
        startTime: '11:00',
        reason: 'Updated fee booking'
      }
    });
    assert.strictEqual(book2Res.status, 201);
    assert.strictEqual(book2Res.data.data.appointment.amount, 950, 'Future booking must use updated fee 950');
    cleanupAppointments.push(book2Res.data.data.appointment._id);

    const historicalApt = await Appointment.findById(apt1Id).lean();
    assert.strictEqual(historicalApt.amount, 800, 'Historical booking must retain original fee snapshot 800');

    // Missing/invalid fee on BOTH provider and service returns explicit 400 error, NOT ₹1
    await Provider.updateOne({ _id: docProviderId }, { $set: { consultationFee: null } });
    await Service.updateOne({ _id: srvId }, { $set: { price: 1, priceInPaise: 100 } });

    const missingFeeBook = await makeRequest({
      method: 'POST',
      path: '/api/appointments',
      headers: { Authorization: `Bearer ${patientToken}` },
      body: {
        providerId: docProviderId,
        serviceId: srvId,
        appointmentDate: futureDateStr,
        startTime: '12:00',
        reason: 'Missing fee test'
      }
    });
    assert.strictEqual(missingFeeBook.status, 400, 'Missing fee must return explicit 400 error');
    assert.strictEqual(missingFeeBook.data.errorCode, 'CONSULTATION_FEE_NOT_CONFIGURED');

    console.log('  ✓ Consultation pricing consistency, tamper resistance & missing-fee guard verified');

    console.log('\n==========================================================');
    console.log('  ALL CRITICAL BUGS REGRESSION TESTS PASSED (100% GREEN)  ');
    console.log('==========================================================\n');
  } finally {
    await Appointment.deleteMany({ _id: { $in: cleanupAppointments } }).catch(() => {});
    await Availability.deleteMany({ _id: { $in: cleanupAvailabilities } }).catch(() => {});
    await Service.deleteMany({ _id: { $in: cleanupServices } }).catch(() => {});
    await Notification.deleteMany({ userId: { $in: cleanupUsers } }).catch(() => {});
    await RefreshToken.deleteMany({ userId: { $in: cleanupUsers } }).catch(() => {});
    await Provider.deleteMany({ _id: { $in: cleanupProviders } }).catch(() => {});
    await User.deleteMany({ _id: { $in: cleanupUsers } }).catch(() => {});
    if (server) server.close();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.close();
    }
  }
};

runTests().catch((err) => {
  console.error('Regression suite failed:', err);
  process.exit(1);
});
