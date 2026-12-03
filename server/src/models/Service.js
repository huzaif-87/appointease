const mongoose = require('mongoose');

/**
 * Service Schema
 * Represents healthcare services and consultations offered by providers
 */
const serviceSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Service name is required'],
      trim: true,
      minlength: [3, 'Service name must be at least 3 characters long']
    },
    description: {
      type: String,
      trim: true,
      default: ''
    },
    category: {
      type: String,
      required: [true, 'Service category is required'],
      trim: true
    },
    durationMinutes: {
      type: Number,
      required: [true, 'Service duration in minutes is required'],
      min: [10, 'Duration must be at least 10 minutes'],
      default: 30
    },
    price: {
      type: Number,
      required: [true, 'Service fee/price is required'],
      min: [2, 'Price must be greater than ₹1']
    },
    priceInPaise: {
      type: Number,
      min: [200, 'Price in paise must be greater than 100']
    },
    currency: {
      type: String,
      default: 'INR',
      trim: true,
      uppercase: true
    },
    status: {
      type: String,
      enum: {
        values: ['ACTIVE', 'INACTIVE'],
        message: '{VALUE} is not a supported status'
      },
      default: 'ACTIVE'
    }
  },
  {
    timestamps: true
  }
);

// Ensure currency defaults to INR and priceInPaise stays synchronized when price changes
serviceSchema.pre('save', function (next) {
  if (typeof this.price === 'number' && Number.isFinite(this.price) && this.price >= 0) {
    this.priceInPaise = Math.round(this.price * 100);
  }
  if (!this.currency) {
    this.currency = 'INR';
  }
  next();
});

// Indexes
serviceSchema.index({ category: 1 });
serviceSchema.index({ status: 1 });
serviceSchema.index({ name: 1 });

const Service = mongoose.model('Service', serviceSchema);

module.exports = Service;
