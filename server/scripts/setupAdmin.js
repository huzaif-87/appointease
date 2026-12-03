require('dotenv').config();
const readline = require('readline');
const mongoose = require('mongoose');
const { connectDB } = require('../src/config/db');
const { User } = require('../src/models');

const DEFAULT_ADMIN_EMAIL = 'sharukshaik631@gmail.com';

/**
 * Prompt operator for a value via stdin if not provided in environment
 */
const promptInput = (promptText, isSecret = false) => {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });

    process.stdout.write(promptText);
    let buffer = '';

    if (isSecret && process.stdin.isTTY) {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on('data', function handler(char) {
        char = String(char);
        switch (char) {
          case '\n':
          case '\r':
          case '\u0004':
            process.stdin.setRawMode(false);
            process.stdin.pause();
            process.stdin.removeListener('data', handler);
            console.log('\n[Secure Input] Password accepted.');
            rl.close();
            resolve(buffer.trim());
            break;
          case '\u0003':
            process.exit(1);
            break;
          default:
            buffer += char;
            break;
        }
      });
    } else {
      rl.question('', (answer) => {
        rl.close();
        resolve(answer.trim());
      });
    }
  });
};

/**
 * Idempotent initial-admin bootstrap helper.
 * Creates the initial ADMIN account ONLY if it does not already exist.
 * Never overwrites an existing administrator's password.
 */
const ensureInitialAdmin = async () => {
  const adminEmail = (process.env.ADMIN_EMAIL || DEFAULT_ADMIN_EMAIL).trim().toLowerCase();
  const initialPassword = (process.env.ADMIN_INITIAL_PASSWORD || process.env.ADMIN_PASSWORD || '').trim();
  const adminName = (process.env.ADMIN_NAME || 'Sharuk Shaik').trim();

  if (!adminEmail || !initialPassword || initialPassword.length < 6) {
    return { skipped: true, reason: 'ADMIN_INITIAL_PASSWORD_NOT_SET' };
  }

  const existing = await User.findOne({ email: adminEmail }).select('_id role').lean();
  if (existing) {
    // Never overwrite existing admin password or auto-promote an existing non-admin user
    return { skipped: true, reason: 'ALREADY_EXISTS', role: existing.role };
  }

  await User.create({
    name: adminName,
    email: adminEmail,
    password: initialPassword,
    role: 'ADMIN',
    approvalStatus: 'APPROVED',
    phone: process.env.ADMIN_PHONE || '9876543210'
  });

  console.log(`[Bootstrap] Initial administrator account created for ${adminEmail}.`);
  return { created: true, email: adminEmail };
};

const setupAdmin = async () => {
  try {
    console.log('========================================================');
    console.log('  AppointEase — Secure Administrator Account Setup     ');
    console.log('========================================================\n');

    const forceReset =
      process.argv.includes('--reset-password') || process.env.ADMIN_FORCE_RESET === 'true';

    // 1. Resolve Admin Email
    let adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    if (!adminEmail && process.stdin.isTTY) {
      const entered = (
        await promptInput(`Enter Administrator Email Address [${DEFAULT_ADMIN_EMAIL}]: `)
      )
        .trim()
        .toLowerCase();
      adminEmail = entered || DEFAULT_ADMIN_EMAIL;
    } else if (!adminEmail) {
      adminEmail = DEFAULT_ADMIN_EMAIL;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!adminEmail || !emailRegex.test(adminEmail)) {
      console.error('[Error] Invalid administrator email format.');
      process.exit(1);
    }

    // 2. Connect to Database
    await connectDB();

    // 3. Check for existing account first (idempotency)
    let user = await User.findOne({ email: adminEmail });
    if (user) {
      if (user.role === 'ADMIN' && !forceReset) {
        console.log(
          `[Info] Administrator account '${adminEmail}' already exists. Password was NOT overwritten (pass --reset-password to rotate).`
        );
        await mongoose.connection.close();
        process.exit(0);
      }

      if (user.role !== 'ADMIN') {
        const allowPromotion = process.env.FORCE_ADMIN_PROMOTION === 'true';
        if (!allowPromotion) {
          console.error(
            `[Security Block] Account '${adminEmail}' exists with role '${user.role}'. Automatic promotion is disabled. Set FORCE_ADMIN_PROMOTION=true only if explicitly intended.`
          );
          await mongoose.connection.close();
          process.exit(1);
        }
      }
    }

    // 4. Resolve Admin Password
    let adminPassword = (process.env.ADMIN_PASSWORD || process.env.ADMIN_INITIAL_PASSWORD || '').trim();
    if (!adminPassword) {
      adminPassword = await promptInput(
        `Enter secure password for ${adminEmail} (min 6 chars): `,
        true
      );
    }

    if (!adminPassword || adminPassword.length < 6) {
      console.error('[Error] Administrator password must be at least 6 characters long.');
      await mongoose.connection.close();
      process.exit(1);
    }

    const adminName = (process.env.ADMIN_NAME || 'Sharuk Shaik').trim();

    if (user) {
      user.password = adminPassword;
      user.role = 'ADMIN';
      user.approvalStatus = 'APPROVED';
      if (!user.name) user.name = adminName;
      await user.save();
      console.log(`[Success] Administrator '${adminEmail}' credentials updated with fresh bcrypt hash.`);
    } else {
      user = await User.create({
        name: adminName,
        email: adminEmail,
        password: adminPassword,
        role: 'ADMIN',
        approvalStatus: 'APPROVED',
        phone: process.env.ADMIN_PHONE || '9876543210'
      });
      console.log(`[Success] New ADMIN account '${adminEmail}' created with secure bcrypt hash.`);
    }

    // 5. Verify bcrypt comparison works
    const isMatch = await user.comparePassword(adminPassword);
    if (!isMatch) {
      throw new Error('Verification check failed: Bcrypt hash does not match input password.');
    }
    console.log('[Verification] Bcrypt cryptographic authentication verification PASSED.');

    await mongoose.connection.close();
    process.exit(0);
  } catch (err) {
    console.error('[Error] Failed to setup admin account:', err.message);
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.close();
    }
    process.exit(1);
  }
};

if (require.main === module) {
  setupAdmin();
}

module.exports = { setupAdmin, ensureInitialAdmin, DEFAULT_ADMIN_EMAIL };
