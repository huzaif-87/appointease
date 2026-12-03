require('dotenv').config();
const mongoose = require('mongoose');
const { connectDB } = require('../src/config/db');
const { Provider } = require('../src/models');
const { generateDefaultConsultationFee, isValidConsultationFee } = require('../src/utils/feeUtils');

/**
 * Safe Controlled Backfill for Missing/Placeholder Provider Consultation Fees
 *
 * Usage:
 *   Dry-run (default): node scripts/backfillProviderFees.js
 *   Apply locally:     node scripts/backfillProviderFees.js --apply
 *
 * Never modifies valid configured fees (> 1) and never modifies historical appointments.
 */
const runBackfill = async () => {
  const applyMode = process.argv.includes('--apply');

  console.log('====================================================');
  console.log('  AppointEase — Provider Consultation Fee Backfill  ');
  console.log(`  Mode: ${applyMode ? 'APPLY' : 'DRY RUN (no DB writes)'}`);
  console.log('====================================================\n');

  try {
    const conn = await connectDB();
    if (!conn) {
      throw new Error('Database connection failed.');
    }

    const providers = await Provider.find({});
    let updated = 0;
    let skipped = 0;

    for (const provider of providers) {
      if (isValidConsultationFee(provider.consultationFee)) {
        skipped++;
        continue;
      }

      const assignedFee = generateDefaultConsultationFee();
      if (applyMode) {
        provider.consultationFee = assignedFee;
        await provider.save();
      }
      updated++;
      console.log(
        `  ${applyMode ? '[Updated]' : '[Would Update]'} ${provider.name} (${provider.specialty}): ₹${assignedFee}`
      );
    }

    console.log(`\nSummary: ${updated} provider(s) ${applyMode ? 'updated' : 'eligible for update'}, ${skipped} already have valid fees.`);
    await mongoose.connection.close();
    process.exit(0);
  } catch (err) {
    console.error('[Backfill Error]:', err.message);
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.close();
    }
    process.exit(1);
  }
};

runBackfill();
