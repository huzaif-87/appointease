const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/authMiddleware');
const {
  register,
  registerDoctor,
  resubmitDoctorApplication,
  login,
  refreshToken,
  logout,
  logoutAll,
  getMe,
  getProfile,
  getDemoToken,
  forgotPassword,
  resetPassword
} = require('../controllers/authController');

// POST /api/auth/register - Register new patient
router.post('/register', register);

// POST /api/auth/doctor/register - Submit doctor registration application (pending admin approval)
router.post('/doctor/register', registerDoctor);
router.post('/register-doctor', registerDoctor);

// POST /api/auth/doctor/resubmit - Resubmit rejected doctor application
router.post('/doctor/resubmit', resubmitDoctorApplication);

// POST /api/auth/login - Authenticate existing user
router.post('/login', login);

// POST /api/auth/refresh - Rotate HttpOnly refresh token and issue new access token
router.post('/refresh', refreshToken);

// POST /api/auth/logout - Revoke current refresh session and clear cookie
router.post('/logout', logout);

// POST /api/auth/logout-all - Revoke all refresh sessions for authenticated user
router.post('/logout-all', protect(), logoutAll);

// POST /api/auth/forgot-password - Request password reset link (anti-enumeration)
router.post('/forgot-password', forgotPassword);

// POST /api/auth/reset-password - Reset password using hashed one-time token
router.post('/reset-password', resetPassword);

// GET /api/auth/me - Get current user profile from verified JWT
router.get('/me', protect(), getMe);

// GET /api/auth/profile - Get profile stats
router.get('/profile', protect(), getProfile);

// POST /api/auth/demo-token - Role-based testing token
router.post('/demo-token', getDemoToken);

module.exports = router;
