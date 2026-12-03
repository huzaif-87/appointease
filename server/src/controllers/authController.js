const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { User, Appointment, RefreshToken, Provider, Service, Notification } = require('../models');
const { sendPasswordResetEmail, sendWelcomeEmail } = require('../services/emailService');
const { validateIndianMobile } = require('../utils/phoneValidator');
const { generateDefaultConsultationFee, isValidConsultationFee } = require('../utils/feeUtils');
const ApiResponse = require('../utils/apiResponse');
const {
  REFRESH_COOKIE_NAME,
  parseExpiryToMs,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  hashToken,
  parseCookies,
  setRefreshTokenCookie,
  clearRefreshTokenCookie
} = require('../utils/tokenUtils');

/**
 * Sign JWT access token with consistent payload
 */
const signToken = (user) => signAccessToken(user);

/**
 * Create and persist a hashed refresh token session and set HttpOnly cookie
 */
const createRefreshSession = async ({ user, req, res }) => {
  const sessionId = crypto.randomUUID();
  const rawRefreshToken = signRefreshToken(user, sessionId);
  const tokenHash = hashToken(rawRefreshToken);
  const expiresAt = new Date(
    Date.now() + parseExpiryToMs(process.env.JWT_REFRESH_EXPIRES_IN || '7d')
  );

  await RefreshToken.create({
    userId: user._id || user.id,
    sessionId,
    tokenHash,
    expiresAt,
    userAgent: (req.headers['user-agent'] || '').slice(0, 256),
    ipAddress: (req.ip || '').slice(0, 64)
  });

  setRefreshTokenCookie(res, rawRefreshToken);
  return sessionId;
};

/**
 * @route   POST /api/auth/register
 * @desc    Register a new patient account
 * @access  Public
 */
const register = async (req, res) => {
  try {
    const { name, email, password, phone } = req.body || {};

    if (!name || typeof name !== 'string' || name.trim().length < 2) {
      return res.status(400).json({
        success: false,
        message: 'Name is required and must be at least 2 characters long.',
        errorCode: 'INVALID_NAME'
      });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || typeof email !== 'string' || !emailRegex.test(email.trim())) {
      return res.status(400).json({
        success: false,
        message: 'A valid email address is required.',
        errorCode: 'INVALID_EMAIL'
      });
    }

    if (!password || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters long.',
        errorCode: 'INVALID_PASSWORD'
      });
    }

    const normalizedEmail = email.trim().toLowerCase();

    // Check if user already exists
    const existingUser = await User.findOne({ email: normalizedEmail }).lean();
    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email address already exists. Please log in.',
        errorCode: 'EMAIL_ALREADY_EXISTS'
      });
    }

    let normalizedPhone = '';
    if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
      const phoneCheck = validateIndianMobile(phone, false);
      if (!phoneCheck.isValid) {
        return res.status(400).json({
          success: false,
          errorCode: 'INVALID_PHONE_NUMBER',
          message: 'Please enter a valid 10-digit Indian mobile number.',
          error: {
            code: 'INVALID_PHONE_NUMBER',
            message: 'Please enter a valid 10-digit Indian mobile number.'
          }
        });
      }
      normalizedPhone = String(phone).trim().replace(/\s+/g, ' ');
    }

    // Create user doc (password hashed via pre-save hook)
    const user = await User.create({
      name: name.trim(),
      email: normalizedEmail,
      password,
      phone: normalizedPhone,
      role: 'PATIENT'
    });

    // Send welcome email to registered user
    sendWelcomeEmail({ userName: user.name, userEmail: user.email }).catch((emailErr) => {
      console.error('[Auth Controller] Welcome email delivery notice:', emailErr.message);
    });

    const token = signToken(user);
    await createRefreshSession({ user, req, res });

    return res.status(201).json({
      success: true,
      message: 'Registration successful. Welcome to AppointEase!',
      data: {
        token,
        user: {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          role: user.role,
          phone: user.phone
        }
      }
    });
  } catch (err) {
    console.error('[Auth Controller] Registration error:', err);
    return res.status(500).json({
      success: false,
      message: 'Failed to create account. Please try again.',
      errorCode: 'REGISTRATION_FAILED'
    });
  }
};

/**
 * @route   POST /api/auth/login
 * @desc    Authenticate registered user with email & password
 * @access  Public
 */
const login = async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Email and password are required.',
        errorCode: 'MISSING_CREDENTIALS'
      });
    }

    const normalizedEmail = email.trim().toLowerCase();

    // Look up user with password field
    const user = await User.findOne({ email: normalizedEmail }).select('+password');
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password. Please verify your credentials.',
        errorCode: 'INVALID_CREDENTIALS'
      });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password. Please verify your credentials.',
        errorCode: 'INVALID_CREDENTIALS'
      });
    }

    // Portal authorization check: prevent unauthorized role entry to admin/provider portals
    const { portal } = req.body || {};
    if (portal) {
      const normalizedPortal = String(portal).toUpperCase();
      if (normalizedPortal === 'ADMIN' && user.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          message: 'Access denied: System Administrator privileges required for this portal.',
          errorCode: 'ADMIN_PORTAL_FORBIDDEN'
        });
      }
      if (normalizedPortal === 'PROVIDER' && user.role !== 'PROVIDER' && user.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          message: 'Access denied: Healthcare Provider credentials required for this portal.',
          errorCode: 'PROVIDER_PORTAL_FORBIDDEN'
        });
      }
    }

    // Doctor approval status enforcement (pending / rejected / suspended cannot receive portal access)
    if (user.role === 'PROVIDER') {
      const providerDoc = await Provider.findOne({ email: user.email })
        .select('approvalStatus status rejectionReason')
        .lean();
      const effectiveStatus = (
        user.approvalStatus && user.approvalStatus !== 'APPROVED'
          ? user.approvalStatus
          : providerDoc?.approvalStatus || 'APPROVED'
      ).toUpperCase();

      if (effectiveStatus === 'PENDING') {
        return res.status(403).json({
          success: false,
          approvalStatus: 'PENDING',
          errorCode: 'DOCTOR_PENDING_APPROVAL',
          message:
            'Your doctor registration has been submitted successfully. Your profile is awaiting administrator approval. You will be able to access the Doctor Portal once your account is approved.'
        });
      }
      if (effectiveStatus === 'REJECTED') {
        const reasonText = providerDoc?.rejectionReason || user.rejectionReason || '';
        return res.status(403).json({
          success: false,
          approvalStatus: 'REJECTED',
          errorCode: 'DOCTOR_REJECTED',
          rejectionReason: reasonText,
          message: reasonText
            ? `Your doctor application was rejected: ${reasonText}`
            : 'Your doctor application was rejected by an administrator.'
        });
      }
      if (effectiveStatus === 'SUSPENDED') {
        return res.status(403).json({
          success: false,
          approvalStatus: 'SUSPENDED',
          errorCode: 'DOCTOR_SUSPENDED',
          message: 'Your doctor account has been suspended. Please contact an administrator.'
        });
      }
    }

    const token = signToken(user);
    await createRefreshSession({ user, req, res });

    return res.status(200).json({
      success: true,
      message: 'Authentication successful.',
      data: {
        token,
        user: {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          role: user.role,
          phone: user.phone
        }
      }
    });
  } catch (err) {
    console.error('[Auth Controller] Login error:', err);
    return res.status(500).json({
      success: false,
      message: 'Authentication failed due to a server error. Please try again.',
      errorCode: 'LOGIN_FAILED'
    });
  }
};

/**
 * @route   GET /api/auth/me
 * @desc    Get currently authenticated user details
 * @access  Private
 */
const getMe = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required.',
        errorCode: 'UNAUTHENTICATED'
      });
    }

    const user = await User.findById(userId).select('-password').lean();
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User account not found.',
        errorCode: 'USER_NOT_FOUND'
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        user: {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          role: user.role,
          phone: user.phone || '',
          createdAt: user.createdAt
        }
      }
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve user profile.',
      errorCode: 'PROFILE_FETCH_FAILED'
    });
  }
};

/**
 * @route   GET /api/auth/profile
 * @desc    Get profile metrics and account info
 * @access  Private
 */
const getProfile = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required.',
        errorCode: 'UNAUTHENTICATED'
      });
    }

    const user = await User.findById(userId).select('-password').lean();
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User account not found.',
        errorCode: 'USER_NOT_FOUND'
      });
    }

    const totalAppointments = await Appointment.countDocuments({ userId });
    const upcomingAppointments = await Appointment.countDocuments({
      userId,
      status: 'CONFIRMED'
    });

    return res.status(200).json({
      success: true,
      data: {
        profile: {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          role: user.role,
          phone: user.phone || '',
          memberSince: user.createdAt,
          stats: {
            totalAppointments,
            upcomingAppointments
          }
        }
      }
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve profile data.',
      errorCode: 'PROFILE_FETCH_FAILED'
    });
  }
};

/**
 * @route   POST /api/auth/demo-token
 * @desc    Issue a signed JWT token for role-based testing (ADMIN, PATIENT, PROVIDER)
 * @access  Public (Used for automated testing & development)
 */
const getDemoToken = async (req, res) => {
  const { role = 'ADMIN' } = req.body;
  const normalizedRole = role.toUpperCase();

  if (!['ADMIN', 'PATIENT', 'PROVIDER'].includes(normalizedRole)) {
    return ApiResponse.error(res, 'Role must be ADMIN, PATIENT, or PROVIDER', 400);
  }

  let userId;
  let userEmail = `${normalizedRole.toLowerCase()}.demo@appointease.com`;
  let userName = `Demo ${normalizedRole.charAt(0) + normalizedRole.slice(1).toLowerCase()} User`;

  try {
    const existingUser = await User.findOne({ role: normalizedRole }).lean();
    if (existingUser) {
      userId = existingUser._id.toString();
      userEmail = existingUser.email;
      userName = existingUser.name;
    } else {
      userId = new mongoose.Types.ObjectId().toString();
    }
  } catch (err) {
    userId = new mongoose.Types.ObjectId().toString();
  }

  const token = signToken({
    id: userId,
    email: userEmail,
    name: userName,
    role: normalizedRole
  });

  return ApiResponse.success(
    res,
    {
      token,
      user: {
        id: userId,
        email: userEmail,
        name: userName,
        role: normalizedRole
      }
    },
    `Demo ${normalizedRole} session token generated`
  );
};

/**
 * @route   POST /api/auth/forgot-password
 * @desc    Request a password reset link (anti-enumeration generic response)
 * @access  Public
 */
const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body || {};

    // Always return a generic response to prevent account enumeration
    const genericResponse = {
      success: true,
      message: 'If an account exists for this email, a password reset link has been sent.'
    };

    if (!email || typeof email !== 'string') {
      return res.status(200).json(genericResponse);
    }

    const normalizedEmail = email.trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail });

    if (!user) {
      // Return 200 generic message even if user does not exist
      return res.status(200).json(genericResponse);
    }

    // Generate single-use cryptographically secure random token
    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

    user.passwordResetToken = hashedToken;
    user.passwordResetExpires = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes
    await user.save();

    const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
    const resetUrl = `${clientUrl}/reset-password/${rawToken}`;

    sendPasswordResetEmail({
      userName: user.name,
      userEmail: user.email,
      resetUrl
    }).catch((err) => {
      console.error('[Auth Controller] Password reset email send notice:', err.message);
    });

    return res.status(200).json(genericResponse);
  } catch (err) {
    console.error('[Auth Controller] forgotPassword error:', err);
    return res.status(500).json({
      success: false,
      message: 'Failed to process password reset request. Please try again.',
      errorCode: 'INTERNAL_ERROR'
    });
  }
};

/**
 * @route   POST /api/auth/reset-password
 * @desc    Reset password using cryptographically hashed one-time token
 * @access  Public
 */
const resetPassword = async (req, res) => {
  try {
    const { token, password } = req.body || {};

    if (!token || typeof token !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Password reset token is required.',
        errorCode: 'TOKEN_REQUIRED'
      });
    }

    if (!password || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 6 characters long.',
        errorCode: 'INVALID_PASSWORD'
      });
    }

    const hashedToken = crypto.createHash('sha256').update(token.trim()).digest('hex');

    const user = await User.findOne({
      passwordResetToken: hashedToken,
      passwordResetExpires: { $gt: new Date() }
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Password reset link is invalid or has expired. Please request a new one.',
        errorCode: 'INVALID_OR_EXPIRED_TOKEN'
      });
    }

    // Set new password (pre-save hook hashes with bcrypt)
    user.password = password;
    user.passwordResetToken = null;
    user.passwordResetExpires = null;
    await user.save();

    // Revoke all active refresh sessions after password reset
    await RefreshToken.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: new Date(), revokedReason: 'LOGOUT_ALL' } }
    );

    console.log(`[Auth Controller] Password successfully reset for user ${user._id}`);

    return res.status(200).json({
      success: true,
      message: 'Your password has been reset successfully. Please sign in with your new password.'
    });
  } catch (err) {
    console.error('[Auth Controller] resetPassword error:', err);
    return res.status(500).json({
      success: false,
      message: 'Failed to reset password. Please try again.',
      errorCode: 'INTERNAL_ERROR'
    });
  }
};

/**
 * @route   POST /api/auth/refresh
 * @desc    Validate HttpOnly refresh token, detect reuse, rotate token, and issue a new access token
 * @access  Public (Cookie-authenticated)
 */
const refreshTokenHandler = async (req, res) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[REFRESH_COOKIE_NAME];

    if (!rawToken) {
      clearRefreshTokenCookie(res);
      return res.status(401).json({
        success: false,
        message: 'Refresh token missing. Please sign in again.',
        errorCode: 'REFRESH_TOKEN_MISSING'
      });
    }

    let decoded;
    try {
      decoded = verifyRefreshToken(rawToken);
    } catch (verifyErr) {
      clearRefreshTokenCookie(res);
      const isExpired = verifyErr.name === 'TokenExpiredError';
      return res.status(401).json({
        success: false,
        message: isExpired
          ? 'Your session has expired. Please sign in again.'
          : 'Invalid refresh token. Please sign in again.',
        errorCode: isExpired ? 'REFRESH_TOKEN_EXPIRED' : 'INVALID_REFRESH_TOKEN'
      });
    }

    const tokenHash = hashToken(rawToken);
    const tokenDoc = await RefreshToken.findOne({ tokenHash });

    if (!tokenDoc) {
      // Token signature was valid but record is missing -> possible tampering or reuse
      if (decoded.sessionId) {
        await RefreshToken.updateMany(
          { sessionId: decoded.sessionId, revokedAt: null },
          { $set: { revokedAt: new Date(), revokedReason: 'REUSE_DETECTED' } }
        );
      }
      clearRefreshTokenCookie(res);
      return res.status(401).json({
        success: false,
        message: 'Session is no longer valid. Please sign in again.',
        errorCode: 'INVALID_REFRESH_TOKEN'
      });
    }

    // Reuse detection: token was already rotated or revoked
    if (tokenDoc.revokedAt !== null) {
      await RefreshToken.updateMany(
        { sessionId: tokenDoc.sessionId, revokedAt: null },
        { $set: { revokedAt: new Date(), revokedReason: 'REUSE_DETECTED' } }
      );
      clearRefreshTokenCookie(res);
      return res.status(401).json({
        success: false,
        message: 'Security alert: session invalidated due to token reuse. Please sign in again.',
        errorCode: 'REFRESH_TOKEN_REUSED'
      });
    }

    // Expiry check
    if (tokenDoc.expiresAt <= new Date()) {
      await RefreshToken.updateOne(
        { _id: tokenDoc._id },
        { $set: { revokedAt: new Date(), revokedReason: 'EXPIRED' } }
      );
      clearRefreshTokenCookie(res);
      return res.status(401).json({
        success: false,
        message: 'Your session has expired. Please sign in again.',
        errorCode: 'REFRESH_TOKEN_EXPIRED'
      });
    }

    // Validate user existence & account status
    const user = await User.findById(tokenDoc.userId).select('-password').lean();
    if (
      !user ||
      user.isActive === false ||
      user.status === 'INACTIVE' ||
      user.status === 'SUSPENDED' ||
      (user.role === 'PROVIDER' && user.approvalStatus && user.approvalStatus !== 'APPROVED')
    ) {
      await RefreshToken.updateMany(
        { sessionId: tokenDoc.sessionId, revokedAt: null },
        { $set: { revokedAt: new Date(), revokedReason: 'USER_INACTIVE' } }
      );
      clearRefreshTokenCookie(res);
      return res.status(401).json({
        success: false,
        message: 'User account is unavailable or awaiting approval. Please sign in again.',
        errorCode:
          user?.role === 'PROVIDER' && user?.approvalStatus && user.approvalStatus !== 'APPROVED'
            ? `DOCTOR_${user.approvalStatus}`
            : 'USER_INACTIVE'
      });
    }

    // Rotate refresh token atomically
    const newRawRefreshToken = signRefreshToken(user, tokenDoc.sessionId);
    const newTokenHash = hashToken(newRawRefreshToken);
    const newExpiresAt = new Date(
      Date.now() + parseExpiryToMs(process.env.JWT_REFRESH_EXPIRES_IN || '7d')
    );

    const rotated = await RefreshToken.findOneAndUpdate(
      { _id: tokenDoc._id, revokedAt: null },
      {
        $set: {
          revokedAt: new Date(),
          revokedReason: 'ROTATED',
          replacedByTokenHash: newTokenHash
        }
      },
      { new: true }
    );

    if (!rotated) {
      // Concurrent reuse race condition detected
      await RefreshToken.updateMany(
        { sessionId: tokenDoc.sessionId, revokedAt: null },
        { $set: { revokedAt: new Date(), revokedReason: 'REUSE_DETECTED' } }
      );
      clearRefreshTokenCookie(res);
      return res.status(401).json({
        success: false,
        message: 'Session invalidated due to concurrent token reuse. Please sign in again.',
        errorCode: 'REFRESH_TOKEN_REUSED'
      });
    }

    await RefreshToken.create({
      userId: user._id,
      sessionId: tokenDoc.sessionId,
      tokenHash: newTokenHash,
      expiresAt: newExpiresAt,
      userAgent: (req.headers['user-agent'] || '').slice(0, 256),
      ipAddress: (req.ip || '').slice(0, 64)
    });

    const accessToken = signToken(user);
    setRefreshTokenCookie(res, newRawRefreshToken);

    return res.status(200).json({
      success: true,
      message: 'Token refreshed successfully.',
      data: {
        token: accessToken,
        user: {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          role: user.role,
          phone: user.phone || ''
        }
      }
    });
  } catch (err) {
    console.error('[Auth Controller] refreshToken error:', err.message);
    clearRefreshTokenCookie(res);
    return res.status(500).json({
      success: false,
      message: 'Failed to refresh session. Please sign in again.',
      errorCode: 'REFRESH_FAILED'
    });
  }
};

/**
 * @route   POST /api/auth/logout
 * @desc    Revoke current refresh-token session and clear HttpOnly cookie
 * @access  Public (Cookie-based; works even when access token is expired)
 */
const logout = async (req, res) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[REFRESH_COOKIE_NAME];

    if (rawToken) {
      const tokenHash = hashToken(rawToken);
      const tokenDoc = await RefreshToken.findOne({ tokenHash }).lean();
      if (tokenDoc && tokenDoc.sessionId) {
        await RefreshToken.updateMany(
          { sessionId: tokenDoc.sessionId, revokedAt: null },
          { $set: { revokedAt: new Date(), revokedReason: 'LOGOUT' } }
        );
      }
    }

    clearRefreshTokenCookie(res);
    return res.status(200).json({
      success: true,
      message: 'Logged out successfully.'
    });
  } catch (err) {
    console.error('[Auth Controller] logout error:', err.message);
    clearRefreshTokenCookie(res);
    return res.status(200).json({
      success: true,
      message: 'Logged out successfully.'
    });
  }
};

/**
 * @route   POST /api/auth/logout-all
 * @desc    Revoke all active refresh-token sessions for the authenticated user
 * @access  Private
 */
const logoutAll = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required.',
        errorCode: 'UNAUTHENTICATED'
      });
    }

    const result = await RefreshToken.updateMany(
      { userId, revokedAt: null },
      { $set: { revokedAt: new Date(), revokedReason: 'LOGOUT_ALL' } }
    );

    clearRefreshTokenCookie(res);
    return res.status(200).json({
      success: true,
      message: 'All active sessions have been revoked.',
      data: {
        revokedCount: result.modifiedCount || 0
      }
    });
  } catch (err) {
    console.error('[Auth Controller] logoutAll error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Failed to revoke all sessions.',
      errorCode: 'LOGOUT_ALL_FAILED'
    });
  }
};

/**
 * @route   POST /api/auth/doctor/register
 * @desc    Submit a new doctor registration application (requires Admin approval before portal access)
 * @access  Public
 */
const registerDoctor = async (req, res) => {
  try {
    const {
      name,
      email,
      password,
      phone,
      specialty,
      qualification,
      experienceYears,
      consultationFee,
      location,
      bio = '',
      serviceIds = []
    } = req.body || {};

    if (!name || typeof name !== 'string' || name.trim().length < 2) {
      return res.status(400).json({
        success: false,
        message: 'Full name is required and must be at least 2 characters long.',
        errorCode: 'INVALID_NAME'
      });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email || typeof email !== 'string' || !emailRegex.test(email.trim())) {
      return res.status(400).json({
        success: false,
        message: 'A valid email address is required.',
        errorCode: 'INVALID_EMAIL'
      });
    }

    if (!password || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters long.',
        errorCode: 'INVALID_PASSWORD'
      });
    }

    if (!specialty || typeof specialty !== 'string' || !specialty.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Medical specialty is required.',
        errorCode: 'INVALID_SPECIALTY'
      });
    }

    if (!qualification || typeof qualification !== 'string' || !qualification.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Medical qualifications are required.',
        errorCode: 'INVALID_QUALIFICATION'
      });
    }

    if (!location || typeof location !== 'string' || !location.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Practice city or clinic location is required.',
        errorCode: 'INVALID_LOCATION'
      });
    }

    let normalizedPhone = '';
    if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
      const phoneCheck = validateIndianMobile(phone, false);
      if (!phoneCheck.isValid) {
        return res.status(400).json({
          success: false,
          errorCode: 'INVALID_PHONE_NUMBER',
          message: 'Please enter a valid 10-digit Indian mobile number.'
        });
      }
      normalizedPhone = String(phone).trim().replace(/\s+/g, ' ');
    }

    const normalizedEmail = email.trim().toLowerCase();

    const [existingUser, existingProvider] = await Promise.all([
      User.findOne({ email: normalizedEmail }).lean(),
      Provider.findOne({ email: normalizedEmail }).lean()
    ]);

    if (existingUser || existingProvider) {
      return res.status(409).json({
        success: false,
        message: 'An account or doctor application with this email already exists.',
        errorCode: 'EMAIL_ALREADY_EXISTS'
      });
    }

    const parsedFee =
      consultationFee !== undefined && consultationFee !== null && String(consultationFee).trim() !== ''
        ? Number(consultationFee)
        : null;
    const finalFee = isValidConsultationFee(parsedFee)
      ? Math.round(parsedFee)
      : generateDefaultConsultationFee();

    const parsedExp = Math.max(0, parseInt(experienceYears, 10) || 0);

    // Match valid active services if none explicitly provided
    let resolvedServiceIds = Array.isArray(serviceIds) ? serviceIds : [];
    if (resolvedServiceIds.length === 0) {
      const matchingServices = await Service.find({ status: 'ACTIVE' })
        .select('_id category name')
        .lean();
      const specLower = specialty.trim().toLowerCase();
      const filtered = matchingServices.filter(
        (s) =>
          (s.category && s.category.toLowerCase().includes(specLower)) ||
          (s.name && s.name.toLowerCase().includes(specLower))
      );
      resolvedServiceIds = (filtered.length > 0 ? filtered : matchingServices.slice(0, 1)).map(
        (s) => s._id
      );
    }

    // Create User with PENDING approval (never grants active doctor privileges yet)
    const user = await User.create({
      name: name.trim(),
      email: normalizedEmail,
      password,
      phone: normalizedPhone,
      role: 'PROVIDER',
      approvalStatus: 'PENDING'
    });

    let provider;
    try {
      provider = await Provider.create({
        userId: user._id,
        name: name.trim(),
        email: normalizedEmail,
        phone: normalizedPhone,
        specialty: specialty.trim(),
        qualification: qualification.trim(),
        experienceYears: parsedExp,
        consultationFee: finalFee,
        location: location.trim(),
        bio: String(bio || '').trim(),
        serviceIds: resolvedServiceIds,
        status: 'INACTIVE',
        approvalStatus: 'PENDING'
      });
    } catch (providerErr) {
      await User.findByIdAndDelete(user._id).catch(() => {});
      throw providerErr;
    }

    // Notify admins in-app about the pending doctor application (best-effort)
    try {
      const admins = await User.find({ role: 'ADMIN' }).select('_id').lean();
      if (admins.length > 0) {
        await Notification.insertMany(
          admins.map((admin) => ({
            userId: admin._id,
            type: 'SYSTEM_ALERT',
            title: 'New Doctor Approval Request',
            message: `${provider.name} (${provider.specialty}) submitted a doctor registration awaiting review.`,
            read: false
          }))
        );
      }
    } catch (notifErr) {
      console.error('[Auth Controller] Admin notification notice:', notifErr.message);
    }

    return res.status(201).json({
      success: true,
      approvalStatus: 'PENDING',
      message:
        'Your doctor registration has been submitted successfully. Your profile is awaiting administrator approval. You will be able to access the Doctor Portal once your account is approved.',
      data: {
        provider: {
          id: provider._id.toString(),
          name: provider.name,
          email: provider.email,
          specialty: provider.specialty,
          qualification: provider.qualification,
          experienceYears: provider.experienceYears,
          consultationFee: provider.consultationFee,
          location: provider.location,
          approvalStatus: provider.approvalStatus
        }
      }
    });
  } catch (err) {
    console.error('[Auth Controller] registerDoctor error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Failed to submit doctor registration. Please try again.',
      errorCode: 'DOCTOR_REGISTRATION_FAILED'
    });
  }
};

/**
 * @route   POST /api/auth/doctor/resubmit
 * @desc    Allow a REJECTED doctor to update details and resubmit for approval using valid credentials
 * @access  Public (Credential-verified)
 */
const resubmitDoctorApplication = async (req, res) => {
  try {
    const {
      email,
      password,
      specialty,
      qualification,
      experienceYears,
      consultationFee,
      location,
      bio
    } = req.body || {};

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Email and password are required to resubmit your application.',
        errorCode: 'MISSING_CREDENTIALS'
      });
    }

    const user = await User.findOne({ email: email.trim().toLowerCase() }).select('+password');
    if (!user || user.role !== 'PROVIDER') {
      return res.status(401).json({
        success: false,
        message: 'Invalid doctor credentials.',
        errorCode: 'INVALID_CREDENTIALS'
      });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Invalid doctor credentials.',
        errorCode: 'INVALID_CREDENTIALS'
      });
    }

    if (user.approvalStatus !== 'REJECTED') {
      return res.status(400).json({
        success: false,
        message: `Resubmission is only available for rejected applications (current status: ${user.approvalStatus}).`,
        errorCode: 'RESUBMIT_NOT_ALLOWED'
      });
    }

    const provider = await Provider.findOne({ email: user.email });
    if (!provider) {
      return res.status(404).json({
        success: false,
        message: 'Doctor profile not found.',
        errorCode: 'PROVIDER_NOT_FOUND'
      });
    }

    if (specialty && String(specialty).trim()) provider.specialty = String(specialty).trim();
    if (qualification && String(qualification).trim()) provider.qualification = String(qualification).trim();
    if (location && String(location).trim()) provider.location = String(location).trim();
    if (bio !== undefined) provider.bio = String(bio).trim();
    if (experienceYears !== undefined) {
      provider.experienceYears = Math.max(0, parseInt(experienceYears, 10) || 0);
    }
    if (consultationFee !== undefined && isValidConsultationFee(Number(consultationFee))) {
      provider.consultationFee = Math.round(Number(consultationFee));
    }

    provider.approvalStatus = 'PENDING';
    provider.status = 'INACTIVE';
    provider.rejectionReason = '';
    await provider.save();

    user.approvalStatus = 'PENDING';
    user.rejectionReason = '';
    await user.save();

    return res.status(200).json({
      success: true,
      approvalStatus: 'PENDING',
      message:
        'Your doctor application has been resubmitted successfully and is awaiting administrator approval.'
    });
  } catch (err) {
    console.error('[Auth Controller] resubmitDoctorApplication error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Failed to resubmit doctor application.',
      errorCode: 'RESUBMIT_FAILED'
    });
  }
};

module.exports = {
  register,
  registerDoctor,
  resubmitDoctorApplication,
  login,
  refreshToken: refreshTokenHandler,
  logout,
  logoutAll,
  getMe,
  getProfile,
  getDemoToken,
  forgotPassword,
  resetPassword
};
