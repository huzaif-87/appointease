require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { connectDB } = require('../src/config/db');
const { Service } = require('../src/models');

/**
 * Migration Script: Migrate Consultation Pricing to ₹1 (100 paise, INR)
 * Safe, reversible migration script.
 *
 * Usage:
 *   Apply:    node scripts/migrateConsultationPricing.js --apply
 *   Rollback: node scripts/migrateConsultationPricing.js --rollback
 *   Verify:   node scripts/migrateConsultationPricing.js --verify
 */

const BACKUP_FILE = path.join(__dirname, 'pricing-migration-backup.json');

const runMigration = async () => {
  const isRollback = process.argv.includes('--rollback');
  const isVerify = process.argv.includes('--verify');

  console.log('====================================================');
  console.log(`  AppointEase — Consultation Pricing Migration`);
  console.log(`  Mode: ${isRollback ? 'ROLLBACK' : isVerify ? 'VERIFY' : 'APPLY (₹1 / 100 paise)'}`);
  console.log('====================================================');

  try {
    const conn = await connectDB();
    if (!conn) {
      throw new Error('Database connection failed. Please check MONGO_URI in .env');
    }

    if (isVerify) {
      const services = await Service.find({}).lean();
      console.log(`Total services in DB: ${services.length}\n`);
      services.forEach((s, idx) => {
        console.log(`  ${idx + 1}. [${s.category}] ${s.name}: ₹${s.price} (${s.priceInPaise || 100} paise, ${s.currency || 'INR'})`);
      });
      await mongoose.connection.close();
      process.exit(0);
    }

    if (isRollback) {
      console.log('[Migration] Starting rollback from backup...');
      let backupData = [];
      if (fs.existsSync(BACKUP_FILE)) {
        backupData = JSON.parse(fs.readFileSync(BACKUP_FILE, 'utf8'));
      }

      if (!backupData || backupData.length === 0) {
        console.log('[Migration] No backup file found. Checking previousPrice field on Service documents...');
        const servicesWithPrev = await Service.find({ previousPrice: { $exists: true } });
        if (servicesWithPrev.length === 0) {
          console.log('[Migration] No rollback data available.');
          await mongoose.connection.close();
          process.exit(0);
        }
        for (const s of servicesWithPrev) {
          const orig = s.previousPrice;
          s.price = orig;
          s.priceInPaise = Math.round(orig * 100);
          s.set('previousPrice', undefined, { strict: false });
          await s.save();
          console.log(`  ✓ Restored ${s.name}: ₹${orig}`);
        }
      } else {
        for (const item of backupData) {
          await Service.updateOne(
            { _id: item._id },
            {
              $set: {
                price: item.price,
                priceInPaise: item.priceInPaise || Math.round(item.price * 100),
                currency: item.currency || 'INR'
              },
              $unset: { previousPrice: 1 }
            }
          );
          console.log(`  ✓ Restored ${item.name}: ₹${item.price}`);
        }
      }
      console.log('[Migration] Rollback completed successfully.');
      await mongoose.connection.close();
      process.exit(0);
    }

    // Default: Apply migration to ₹1 (100 paise)
    console.log('[Migration] Reading existing services from database...');
    const allServices = await Service.find({});
    console.log(`Found ${allServices.length} services to evaluate.\n`);

    const backupList = [];
    let updatedCount = 0;

    for (const s of allServices) {
      // Record backup data
      backupList.push({
        _id: s._id.toString(),
        name: s.name,
        category: s.category,
        price: s.price,
        priceInPaise: s.priceInPaise || Math.round((s.price || 0) * 100),
        currency: s.currency || 'INR'
      });

      const oldPrice = s.price;
      // Set previousPrice on document for in-database reversibility
      s.set('previousPrice', oldPrice, { strict: false });
      s.price = 1;
      s.priceInPaise = 100;
      s.currency = 'INR';

      await s.save();
      updatedCount++;
      console.log(`  ✓ [Updated] ${s.name} (${s.category}): ₹${oldPrice} -> ₹1 (100 paise, INR)`);
    }

    // Save JSON backup snapshot for audit and offline recovery
    fs.writeFileSync(BACKUP_FILE, JSON.stringify(backupList, null, 2), 'utf8');
    console.log(`\n[Migration] Backup snapshot saved to: ${BACKUP_FILE}`);
    console.log(`====================================================`);
    console.log(`✓ Migration Complete: ${updatedCount} services updated to ₹1 (100 paise, INR).`);
    console.log(`====================================================`);

    await mongoose.connection.close();
    process.exit(0);
  } catch (err) {
    console.error('[Migration Error]:', err);
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.close();
    }
    process.exit(1);
  }
};

runMigration();
