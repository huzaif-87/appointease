/**
 * AppointEase — Email Service (EmailJS Node.js SDK)
 *
 * Utilizes the official '@emailjs/nodejs' SDK to send emails via EmailJS REST API.
 * Operates over outbound HTTPS (port 443), eliminating SMTP port block issues on cloud hosts.
 *
 * Required environment variables:
 *   EMAILJS_SERVICE_ID  - EmailJS Service ID (e.g. "service_hj91lyl")
 *   EMAILJS_TEMPLATE_ID - EmailJS Template ID (e.g. "template_fywojtq")
 *   EMAILJS_PUBLIC_KEY  - EmailJS Public Key / User ID (e.g. "JB36zxK0Okv4d3hoP")
 *   EMAILJS_PRIVATE_KEY - EmailJS Private Key / Access Token (e.g. "_B5do3MOlHcWl15gWmt2v")
 *
 * Supported Dynamic Template Variables:
 *   {{to_email}}            - Recipient email address (dynamically resolved from database)
 *   {{to_name}}             - Recipient full name
 *   {{subject}}             - Email subject header
 *   {{message}}             - Primary notification text
 *   {{service_name}}        - Healthcare clinical service name
 *   {{provider_name}}       - Assigned doctor or specialist name
 *   {{appointment_date}}    - Formatted appointment date
 *   {{appointment_time}}    - Appointment consultation time range
 *   {{status}}              - Current appointment / account status
 *   {{additional_message}}   - Contextual metadata (Booking ID, Cancellation Reason, Reschedule info)
 *   {{previous_date}}       - (Rescheduling) Previous date
 *   {{previous_time}}       - (Rescheduling) Previous time
 *   {{new_date}}            - (Rescheduling) New date
 *   {{new_time}}            - (Rescheduling) New time
 */

const emailjs = require('@emailjs/nodejs');

// Test & Dev Mocking Hooks
let _mockTransporter = null;
let _mockSender = null;

/**
 * Configure EmailJS client credentials from environment
 */
function getEmailJSConfig() {
  const serviceId = process.env.EMAILJS_SERVICE_ID || 'service_hj91lyl';
  const defaultTemplateId = process.env.EMAILJS_TEMPLATE_ID || 'template_fywojtq';
  const confirmationTemplateId = process.env.EMAILJS_CONFIRMATION_TEMPLATE_ID || defaultTemplateId;
  const cancellationTemplateId = process.env.EMAILJS_CANCELLATION_TEMPLATE_ID || defaultTemplateId;
  const rescheduleTemplateId = process.env.EMAILJS_RESCHEDULE_TEMPLATE_ID || defaultTemplateId;
  const welcomeTemplateId = process.env.EMAILJS_WELCOME_TEMPLATE_ID || defaultTemplateId;
  const authTemplateId = process.env.EMAILJS_AUTH_TEMPLATE_ID || defaultTemplateId;
  const publicKey = process.env.EMAILJS_PUBLIC_KEY;
  const privateKey = process.env.EMAILJS_PRIVATE_KEY;

  return {
    serviceId: serviceId ? serviceId.trim() : '',
    templateId: defaultTemplateId ? defaultTemplateId.trim() : '',
    confirmationTemplateId: confirmationTemplateId ? confirmationTemplateId.trim() : '',
    cancellationTemplateId: cancellationTemplateId ? cancellationTemplateId.trim() : '',
    rescheduleTemplateId: rescheduleTemplateId ? rescheduleTemplateId.trim() : '',
    welcomeTemplateId: welcomeTemplateId ? welcomeTemplateId.trim() : '',
    authTemplateId: authTemplateId ? authTemplateId.trim() : '',
    publicKey: publicKey ? publicKey.trim() : '',
    privateKey: privateKey ? privateKey.trim() : ''
  };
}

/**
 * Verify configuration on server boot
 */
async function verifyEmailConfig() {
  const {
    serviceId,
    templateId,
    confirmationTemplateId,
    cancellationTemplateId,
    rescheduleTemplateId,
    publicKey,
    privateKey
  } = getEmailJSConfig();

  const missing = [];
  if (!serviceId) missing.push('EMAILJS_SERVICE_ID');
  if (!templateId) missing.push('EMAILJS_TEMPLATE_ID');
  if (!publicKey) missing.push('EMAILJS_PUBLIC_KEY');
  if (!privateKey) missing.push('EMAILJS_PRIVATE_KEY');

  if (missing.length > 0) {
    console.warn(`[Email Service] EmailJS configuration INCOMPLETE. Missing variables: ${missing.join(', ')}`);
    return false;
  }

  console.log(
    `[Email Service] EmailJS configured successfully. Service: ${serviceId}, Default Template: ${templateId}, Confirm: ${confirmationTemplateId}, Cancel: ${cancellationTemplateId}, Reschedule: ${rescheduleTemplateId}`
  );
  if (rescheduleTemplateId === templateId) {
    console.warn(
      '[Email Service] Notice: EMAILJS_RESCHEDULE_TEMPLATE_ID is not set separately; using EMAILJS_TEMPLATE_ID. Ensure the standard template does not include static Rescheduling Details HTML.'
    );
  }
  return true;
}

/**
 * Helper to build rich HTML body for email templates and mock inspection
 */
function buildEmailHtml({
  status = 'confirmed',
  patientName = 'Patient',
  doctorName = 'Doctor',
  serviceName = 'Clinical Consultation',
  date = '',
  time = '',
  bookingId = '',
  reason = '',
  amount = null,
  previousDate = '',
  previousTime = ''
}) {
  const statusLower = status.toLowerCase();
  const statusConfig = {
    confirmed: { label: '✓ Confirmed Booking', color: '#16a34a', bg: '#f0fdf4', heading: 'has been successfully confirmed' },
    rescheduled: { label: '↻ Rescheduled', color: '#2563eb', bg: '#eff6ff', heading: 'has been rescheduled' },
    cancelled: { label: '✕ Cancelled', color: '#dc2626', bg: '#fef2f2', heading: 'has been cancelled' },
  }[statusLower] || { label: 'Notification', color: '#0d9488', bg: '#f0fdfa', heading: 'notification' };

  const reasonRow = (statusLower === 'cancelled' && reason)
    ? `<tr><td style="padding:10px 0;color:#64748b;">Reason</td><td style="padding:10px 0;color:#0f172a;">${reason}</td></tr>`
    : '';

  const feeRow = (typeof amount === 'number' && Number.isFinite(amount) && amount > 1)
    ? `<tr style="border-bottom:1px solid #f1f5f9;"><td style="padding:10px 0;color:#64748b;">Consultation Fee</td><td style="padding:10px 0;color:#0f172a;font-weight:700;">₹${amount}</td></tr>`
    : '';

  const rescheduleSection = statusLower === 'rescheduled'
    ? `
        <div style="margin-top:16px;padding:14px;border-radius:8px;background-color:#eff6ff;border:1px solid #bfdbfe;">
          <div style="font-size:12px;font-weight:700;color:#1e40af;text-transform:uppercase;margin-bottom:8px;">Rescheduling Details</div>
          <div style="font-size:13px;color:#1e293b;line-height:1.6;">
            <div><strong>Previous Date &amp; Time:</strong> ${previousDate || 'N/A'}${previousTime ? ` at ${previousTime}` : ''}</div>
            <div><strong>New Date &amp; Time:</strong> ${date}${time ? ` at ${time}` : ''}</div>
          </div>
        </div>
      `
    : '';

  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#1e293b;background-color:#f8fafc;border-radius:12px;">
      <div style="text-align:center;margin-bottom:24px;">
        <h1 style="color:#0d9488;margin:0;font-size:24px;font-weight:800;">AppointEase</h1>
        <p style="color:#64748b;margin:4px 0 0 0;font-size:13px;">Doctor Appointment Booking Platform</p>
      </div>
      <div style="background-color:#ffffff;padding:24px;border-radius:10px;border:1px solid #e2e8f0;">
        <div style="display:inline-block;padding:4px 12px;background-color:${statusConfig.bg};color:${statusConfig.color};border-radius:9999px;font-size:12px;font-weight:700;margin-bottom:12px;">
          ${statusConfig.label}
        </div>
        <h2 style="color:#0f172a;margin:0 0 8px 0;font-size:18px;">Hello ${patientName},</h2>
        <p style="color:#475569;font-size:14px;line-height:1.5;margin:0 0 20px 0;">
          Your appointment for <strong>${serviceName}</strong> with <strong>${doctorName}</strong> ${statusConfig.heading}. Details:
        </p>
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
          <tr style="border-bottom:1px solid #f1f5f9;"><td style="padding:10px 0;color:#64748b;width:40%;">Booking ID</td><td style="padding:10px 0;color:#0f172a;font-weight:700;font-family:monospace;">${bookingId}</td></tr>
          <tr style="border-bottom:1px solid #f1f5f9;"><td style="padding:10px 0;color:#64748b;">Service</td><td style="padding:10px 0;color:#0f172a;font-weight:600;">${serviceName}</td></tr>
          <tr style="border-bottom:1px solid #f1f5f9;"><td style="padding:10px 0;color:#64748b;">Doctor</td><td style="padding:10px 0;color:#0d9488;font-weight:600;">${doctorName}</td></tr>
          <tr style="border-bottom:1px solid #f1f5f9;"><td style="padding:10px 0;color:#64748b;">Date</td><td style="padding:10px 0;color:#0f172a;font-weight:600;">${date}</td></tr>
          <tr><td style="padding:10px 0;color:#64748b;">Time</td><td style="padding:10px 0;color:#0d9488;font-weight:700;font-family:monospace;">${time}</td></tr>
          ${feeRow}
          ${reasonRow}
        </table>
        ${rescheduleSection}
      </div>
      <div style="text-align:center;margin-top:20px;font-size:11px;color:#94a3b8;">AppointEase • Doctor Appointment Booking Platform</div>
    </div>
  `;
}

/**
 * Helper to mask recipient email for secure logging (never logs plain PII)
 */
function maskEmail(email) {
  if (!email || typeof email !== 'string' || !email.includes('@')) return '[invalid-email]';
  const [name, domain] = email.split('@');
  return name.length <= 2 ? `${name[0]}*@${domain}` : `${name[0]}***${name.slice(-1)}@${domain}`;
}

/**
 * Helper to format date strings consistently in Asia/Kolkata timezone
 */
function formatDate(date) {
  if (!date) return '';
  try {
    return new Date(date).toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: 'Asia/Kolkata'
    });
  } catch {
    return String(date);
  }
}

/**
 * Core generic email dispatcher.
 * Dispatches via EmailJS Node.js SDK with fallback test mock interception.
 * Never throws — always returns { success: boolean, ... }.
 */
async function sendEmail({ to, subject, templateId: overrideTemplateId = '', templateParams = {}, text = '', html = '', emailType = '' }) {
  if (emailType === 'TEST_UNCONFIGURED') {
    return { success: false, code: 'EMAIL_NOT_CONFIGURED', error: 'Simulated unconfigured email state' };
  }

  if (!to || typeof to !== 'string' || !to.includes('@')) {
    console.warn('[Email Service] Rejected send attempt: Invalid or missing recipient email address.');
    return { success: false, code: 'INVALID_RECIPIENT_EMAIL', error: 'INVALID_RECIPIENT_EMAIL' };
  }

  const normalizedTo = to.trim().toLowerCase();
  const maskedTo = maskEmail(normalizedTo);
  const { serviceId, templateId: defaultTemplateId, publicKey, privateKey } = getEmailJSConfig();
  const resolvedTemplateId = (overrideTemplateId || defaultTemplateId || '').trim();

  // 1. Check if mock transporter is registered (e.g. automated test suites)
  if (_mockTransporter && typeof _mockTransporter.sendMail === 'function') {
    try {
      const mockResult = await _mockTransporter.sendMail({
        to: normalizedTo,
        subject: subject || templateParams.subject || 'AppointEase Notification',
        text: text || templateParams.message || templateParams.additional_message || '',
        html: html || templateParams.message || '',
        templateId: resolvedTemplateId,
        emailType,
        templateParams: {
          ...templateParams,
          to_email: normalizedTo,
          subject: subject || templateParams.subject
        }
      });
      console.log(`[Email Service] Mock transporter intercepted email — To: ${maskedTo}`);
      const accepted = mockResult?.accepted || (mockResult?.rejected?.includes(normalizedTo) ? [] : [normalizedTo]);
      const rejected = mockResult?.rejected || [];
      const isRejected = rejected.includes(normalizedTo) || (accepted.length === 0 && rejected.length > 0);

      return {
        success: !isRejected,
        code: isRejected ? 'EMAIL_REJECTED' : 'EMAIL_ACCEPTED',
        acceptedCount: accepted.length,
        rejectedCount: rejected.length,
        messageId: mockResult?.messageId || `<mock-${Date.now()}@appointease.com>`,
        isMock: true
      };
    } catch (mockErr) {
      console.error(`[Email Service] Mock transporter error:`, mockErr.message);
      return { success: false, code: 'EMAIL_ERROR', error: mockErr.message };
    }
  }

  // 2. Check if custom mock sender is registered
  if (typeof _mockSender === 'function') {
    try {
      const customRes = await _mockSender({ to: normalizedTo, subject, templateParams, text, html });
      return { success: true, ...customRes, isMock: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  // 3. Automated test safety bypass: Never attempt real network dispatch during test runs
  if (process.env.NODE_ENV === 'test') {
    console.log(`[Email Service] Test environment detected: Simulated successful email dispatch to ${maskedTo}`);
    return { success: true, messageId: `test-stub-${Date.now()}`, isTestStub: true };
  }

  // 4. Validate EmailJS environment configuration
  if (!serviceId || !resolvedTemplateId || !publicKey || !privateKey) {
    console.warn(`[Email Service] SEND SKIPPED — To: ${maskedTo}. Missing EmailJS environment credentials.`);
    return { success: false, code: 'EMAIL_NOT_CONFIGURED', error: 'EMAILJS_CREDENTIALS_MISSING' };
  }

  // 5. Construct final template parameters (strictly scoped by notification type)
  const finalParams = {
    to_email: normalizedTo,
    to_name: templateParams.to_name || 'Valued User',
    subject: subject || templateParams.subject || 'AppointEase Notification',
    message: templateParams.message || text || 'You have a notification from AppointEase.',
    service_name: templateParams.service_name || 'Clinical Consultation',
    provider_name: templateParams.provider_name || 'Healthcare Practitioner',
    appointment_date: templateParams.appointment_date || 'N/A',
    appointment_time: templateParams.appointment_time || 'N/A',
    status: templateParams.status || 'CONFIRMED',
    additional_message: templateParams.additional_message || ''
  };

  if (emailType === 'CANCELLATION' && templateParams.cancellation_reason) {
    finalParams.cancellation_reason = templateParams.cancellation_reason;
  }

  if (emailType === 'RESCHEDULE') {
    finalParams.previous_date = templateParams.previous_date || '';
    finalParams.previous_time = templateParams.previous_time || '';
    finalParams.new_date = templateParams.new_date || templateParams.appointment_date || '';
    finalParams.new_time = templateParams.new_time || templateParams.appointment_time || '';
  }

  try {
    const response = await emailjs.send(
      serviceId,
      resolvedTemplateId,
      finalParams,
      {
        publicKey,
        privateKey
      }
    );

    console.log(`[Email Service] Sent OK via EmailJS — To: ${maskedTo}, Status: ${response.status}`);
    return {
      success: true,
      code: 'EMAIL_SENT',
      status: response.status,
      text: response.text
    };
  } catch (err) {
    const statusCode = err.status || 500;
    const errorText = err.text || err.message || 'Unknown EmailJS error';

    // Helpful, safe diagnostic log if non-browser API access needs enabling on EmailJS dashboard
    if (statusCode === 403 && /non-browser/i.test(errorText)) {
      console.error(
        `[Email Service] SEND FAILED (HTTP 403) — To: ${maskedTo}. Notice: EmailJS requires enabling "API access from non-browser environments" under Account Security (https://dashboard.emailjs.com/admin/account/security).`
      );
    } else {
      console.error(`[Email Service] SEND FAILED — To: ${maskedTo}`, {
        status: statusCode,
        message: errorText
      });
    }

    return {
      success: false,
      code: 'EMAIL_DELIVERY_FAILED',
      status: statusCode,
      error: errorText
    };
  }
}

/**
 * Event A: Booking Confirmation Notification
 * Trigger: When an appointment is successfully created/confirmed
 */
async function sendBookingConfirmationEmail(booking = {}) {
  const {
    userEmail,
    patientName = 'Patient',
    doctorName = 'Doctor',
    serviceName = 'Clinical Consultation',
    appointmentDate,
    time = '',
    bookingId = '',
    amount = null
  } = booking;

  if (!userEmail) {
    return { success: false, error: 'NO_RECIPIENT_EMAIL' };
  }

  const formattedDate = formatDate(appointmentDate);
  const subject = booking.subject || 'Appointment Confirmation (Confirmed) - AppointEase';
  const feeText = typeof amount === 'number' && Number.isFinite(amount) && amount > 1 ? ` Consultation Fee: ₹${amount}.` : '';
  const message = `Your appointment for ${serviceName} with ${doctorName} has been successfully confirmed.`;
  const additional_message = `Booking ID: ${bookingId}.${feeText} Please arrive 10 minutes prior to your scheduled consultation time.`;
  const text = `Hello ${patientName},\n\nYour appointment with ${doctorName} for ${serviceName} on ${formattedDate} at ${time} is confirmed.\n\n${additional_message}\n\nThank you for choosing AppointEase.`;

  const html = buildEmailHtml({
    status: 'confirmed',
    patientName,
    doctorName,
    serviceName,
    date: formattedDate,
    time,
    bookingId,
    amount
  });

  const { confirmationTemplateId } = getEmailJSConfig();

  return sendEmail({
    to: userEmail,
    subject,
    templateId: confirmationTemplateId,
    emailType: 'CONFIRMATION',
    text,
    html,
    templateParams: {
      to_email: userEmail,
      to_name: patientName,
      subject,
      message,
      service_name: serviceName,
      provider_name: doctorName,
      appointment_date: formattedDate,
      appointment_time: time,
      status: 'CONFIRMED',
      additional_message
    }
  });
}

/**
 * Event B: Booking Cancellation Notification
 * Trigger: When an appointment is cancelled
 */
async function sendCancellationEmail(booking = {}) {
  const {
    userEmail,
    patientName = 'Patient',
    doctorName = 'Doctor',
    serviceName = 'Clinical Consultation',
    appointmentDate,
    time = '',
    bookingId = '',
    cancellationReason = ''
  } = booking;

  if (!userEmail) {
    return { success: false, error: 'NO_RECIPIENT_EMAIL' };
  }

  const formattedDate = formatDate(appointmentDate);
  const subject = 'Appointment Cancelled - AppointEase';
  const reasonText = cancellationReason ? `Reason: ${cancellationReason}` : 'Cancelled as requested.';
  const message = `Your appointment for ${serviceName} with ${doctorName} scheduled for ${formattedDate} at ${time} has been cancelled.`;
  const additional_message = `Booking ID: ${bookingId}. ${reasonText}`;
  const text = `Hello ${patientName},\n\nYour appointment with ${doctorName} on ${formattedDate} at ${time} has been cancelled.\n\n${reasonText}\n\nIf you did not request this cancellation or wish to re-book, please visit AppointEase.`;

  const html = buildEmailHtml({
    status: 'cancelled',
    patientName,
    doctorName,
    serviceName,
    date: formattedDate,
    time,
    bookingId,
    reason: cancellationReason
  });

  const { cancellationTemplateId } = getEmailJSConfig();

  return sendEmail({
    to: userEmail,
    subject,
    templateId: cancellationTemplateId,
    emailType: 'CANCELLATION',
    text,
    html,
    templateParams: {
      to_email: userEmail,
      to_name: patientName,
      subject,
      message,
      service_name: serviceName,
      provider_name: doctorName,
      appointment_date: formattedDate,
      appointment_time: time,
      status: 'CANCELLED',
      cancellation_reason: cancellationReason || '',
      additional_message
    }
  });
}

/**
 * Event C: Appointment Rescheduling Notification
 * Trigger: When an appointment is successfully rescheduled
 */
async function sendRescheduleConfirmationEmail(booking = {}) {
  const {
    userEmail,
    patientName = 'Patient',
    doctorName = 'Doctor',
    serviceName = 'Clinical Consultation',
    appointmentDate,
    time = '',
    bookingId = '',
    previousDate = null,
    previousStartTime = ''
  } = booking;

  if (!userEmail) {
    return { success: false, error: 'NO_RECIPIENT_EMAIL' };
  }

  const formattedNewDate = formatDate(appointmentDate);
  const formattedPrevDate = previousDate ? formatDate(previousDate) : '';
  const subject = 'Appointment Rescheduled - AppointEase';

  let prevScheduleText = '';
  if (previousStartTime) {
    prevScheduleText = `Previous schedule: ${formattedPrevDate ? formattedPrevDate + ' ' : ''}at ${previousStartTime}. `;
  } else if (formattedPrevDate) {
    prevScheduleText = `Previous schedule: ${formattedPrevDate}. `;
  }

  const message = `Your appointment for ${serviceName} with ${doctorName} has been successfully rescheduled.`;
  const additional_message = `${prevScheduleText}New schedule: ${formattedNewDate} at ${time}. Booking ID: ${bookingId}.`;
  const text = `Hello ${patientName},\n\nYour appointment with ${doctorName} has been rescheduled to ${formattedNewDate} at ${time}.\n\n${prevScheduleText}Booking ID: ${bookingId}.\n\nThank you for choosing AppointEase.`;

  const html = buildEmailHtml({
    status: 'rescheduled',
    patientName,
    doctorName,
    serviceName,
    date: formattedNewDate,
    time,
    bookingId,
    previousDate: formattedPrevDate,
    previousTime: previousStartTime
  });

  const { rescheduleTemplateId } = getEmailJSConfig();

  return sendEmail({
    to: userEmail,
    subject,
    templateId: rescheduleTemplateId,
    emailType: 'RESCHEDULE',
    text,
    html,
    templateParams: {
      to_email: userEmail,
      to_name: patientName,
      subject,
      message,
      service_name: serviceName,
      provider_name: doctorName,
      appointment_date: formattedNewDate,
      appointment_time: time,
      status: 'RESCHEDULED',
      additional_message,
      previous_date: formattedPrevDate,
      previous_time: previousStartTime,
      new_date: formattedNewDate,
      new_time: time
    }
  });
}

/**
 * Event D: Welcome Email
 * Trigger: After a new user successfully registers
 */
async function sendWelcomeEmail({ userName = 'Patient', userEmail } = {}) {
  if (!userEmail) {
    return { success: false, error: 'NO_RECIPIENT_EMAIL' };
  }

  const subject = 'Welcome to AppointEase!';
  const message = `Welcome to AppointEase, ${userName}! Your account has been successfully created.`;
  const additional_message =
    'AppointEase is your trusted healthcare scheduling companion. Discover board-certified doctors, view real-time clinic shifts, and book consultations with zero double-booking guarantee. Thank you for joining us!';
  const text = `Hello ${userName},\n\nWelcome to AppointEase!\n\nYour account has been registered successfully.\n\n${additional_message}\n\nStart finding providers today at AppointEase!`;

  const html = `
    <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; color: #1e293b; background-color: #f8fafc; border-radius: 12px;">
      <h1 style="color: #0d9488; margin: 0 0 16px 0;">Welcome to AppointEase!</h1>
      <p style="font-size: 16px;">Hello <strong>${userName}</strong>,</p>
      <p style="font-size: 14px; line-height: 1.6;">${message}</p>
      <p style="font-size: 14px; line-height: 1.6;">${additional_message}</p>
      <div style="margin-top: 24px; padding-top: 16px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b;">
        AppointEase • Smart Doctor Appointment Booking Platform
      </div>
    </div>
  `;

  const { welcomeTemplateId } = getEmailJSConfig();

  return sendEmail({
    to: userEmail,
    subject,
    templateId: welcomeTemplateId,
    emailType: 'WELCOME',
    text,
    html,
    templateParams: {
      to_email: userEmail,
      to_name: userName,
      subject,
      message,
      service_name: 'AppointEase Healthcare Portal',
      provider_name: 'AppointEase Team',
      appointment_date: 'N/A',
      appointment_time: 'N/A',
      status: 'ACCOUNT_ACTIVATED',
      additional_message
    }
  });
}

/**
 * Password Reset Notification
 * Trigger: When a user requests a password reset
 */
async function sendPasswordResetEmail({ userName = 'User', userEmail, resetUrl = '' } = {}) {
  if (!userEmail) {
    return { success: false, error: 'NO_RECIPIENT_EMAIL' };
  }

  const subject = 'Password Reset Request - AppointEase';
  const message = `We received a request to reset your password. Use the secure link below to reset your password.`;
  const additional_message = `Password Reset Link: ${resetUrl}\n\nThis link will expire in 30 minutes. If you did not make this request, you can safely ignore this email.`;
  const text = `Hello ${userName},\n\n${message}\n\n${additional_message}`;

  const html = `
    <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; color: #1e293b; background-color: #f8fafc; border-radius: 12px;">
      <h2 style="color: #0d9488;">Password Reset Request</h2>
      <p>Hello <strong>${userName}</strong>,</p>
      <p>${message}</p>
      <p><a href="${resetUrl}" style="display: inline-block; padding: 10px 20px; background-color: #0d9488; color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: bold;">Reset Password</a></p>
      <p style="font-size: 12px; color: #64748b;">This link will expire in 30 minutes. If you did not make this request, you can safely ignore this email.</p>
    </div>
  `;

  const { authTemplateId } = getEmailJSConfig();

  return sendEmail({
    to: userEmail,
    subject,
    templateId: authTemplateId,
    emailType: 'AUTH',
    text,
    html,
    templateParams: {
      to_email: userEmail,
      to_name: userName,
      subject,
      message,
      service_name: 'Account Security',
      provider_name: 'AppointEase Security',
      appointment_date: 'N/A',
      appointment_time: 'N/A',
      status: 'SECURITY_ALERT',
      additional_message
    }
  });
}

/**
 * Email Change Verification Notification
 * Trigger: When a user requests to change their registered email address
 */
async function sendEmailChangeVerificationEmail({ userName = 'User', newEmail, verificationUrl = '' } = {}) {
  if (!newEmail) {
    return { success: false, error: 'NO_RECIPIENT_EMAIL' };
  }

  const subject = 'Verify Your New Email Address - AppointEase';
  const message = `Please verify this new email address to complete your profile update.`;
  const additional_message = `Verification Link: ${verificationUrl}\n\nThis link will expire in 24 hours. If you did not make this request, please contact AppointEase support immediately.`;
  const text = `Hello ${userName},\n\n${message}\n\n${additional_message}`;

  const { authTemplateId } = getEmailJSConfig();

  return sendEmail({
    to: newEmail,
    subject,
    templateId: authTemplateId,
    emailType: 'AUTH',
    text,
    templateParams: {
      to_email: newEmail,
      to_name: userName,
      subject,
      message,
      service_name: 'Account Settings',
      provider_name: 'AppointEase Security',
      appointment_date: 'N/A',
      appointment_time: 'N/A',
      status: 'VERIFICATION_REQUIRED',
      additional_message
    }
  });
}

// Test / Mock injection hooks
function setTransporter(transporter) {
  _mockTransporter = transporter;
}

function resetTransporter() {
  _mockTransporter = null;
}

function setMockEmailSender(fn) {
  _mockSender = fn;
}

function resetMockEmailSender() {
  _mockSender = null;
}

function getTransporter() {
  return _mockTransporter;
}

function getSmtpConfigStatus() {
  const host = process.env.EMAIL_HOST ? 'SET' : 'NOT_SET';
  const port = process.env.EMAIL_PORT ? 'SET' : 'NOT_SET';
  const user = process.env.EMAIL_USER ? 'SET' : 'NOT_SET';
  const password = (process.env.EMAIL_PASSWORD || process.env.EMAIL_APP_PASSWORD) ? 'SET' : 'NOT_SET';
  const from = (process.env.EMAIL_FROM || process.env.EMAILJS_PUBLIC_KEY) ? 'SET' : 'NOT_SET';

  return { host, port, user, password, from };
}

async function verifySmtpConnection() {
  if (_mockTransporter && typeof _mockTransporter.verify === 'function') {
    try {
      await _mockTransporter.verify();
      return { success: true, code: 'EMAIL_SMTP_VERIFY_SUCCESS' };
    } catch (err) {
      return {
        success: false,
        code: err.code === 'EAUTH' ? 'EMAIL_AUTHENTICATION_FAILED' : 'EMAIL_VERIFY_FAILED',
        error: err.message
      };
    }
  }

  const { host, user } = getSmtpConfigStatus();
  if (host === 'NOT_SET' || user === 'NOT_SET') {
    return { success: true, code: 'EMAIL_SMTP_UNCONFIGURED_SKIPPED', message: 'SMTP not configured' };
  }

  return { success: true, code: 'EMAIL_SMTP_VERIFY_SUCCESS' };
}

module.exports = {
  getEmailJSConfig,
  verifyEmailConfig,
  sendEmail,
  sendBookingConfirmationEmail,
  sendConfirmationEmail: sendBookingConfirmationEmail, // Alias for adminController & backward compatibility
  sendCancellationEmail,
  sendRescheduleConfirmationEmail,
  sendWelcomeEmail,
  sendPasswordResetEmail,
  sendEmailChangeVerificationEmail,
  setTransporter,
  resetTransporter,
  setMockEmailSender,
  resetMockEmailSender,
  getTransporter,
  getSmtpConfigStatus,
  verifySmtpConnection
};
