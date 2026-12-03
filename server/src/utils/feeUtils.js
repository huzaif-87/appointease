/**
 * Consultation Fee Utility
 * Generates deterministic-increment randomized default consultation fees
 * when a provider has no valid configured fee.
 */

const getFeeConfig = () => {
  const min = Math.max(50, parseInt(process.env.DEFAULT_CONSULTATION_FEE_MIN, 10) || 300);
  const max = Math.max(min, parseInt(process.env.DEFAULT_CONSULTATION_FEE_MAX, 10) || 1000);
  const step = Math.max(10, parseInt(process.env.DEFAULT_CONSULTATION_FEE_STEP, 10) || 50);
  return { min, max, step };
};

/**
 * Check whether a fee is a valid configured fee (not null/undefined/0/placeholder ₹1)
 */
const isValidConsultationFee = (fee) => {
  return typeof fee === 'number' && Number.isFinite(fee) && fee > 1;
};

/**
 * Generate a randomized consultation fee within [min, max] in `step` increments (default ₹300–₹1000 step ₹50)
 */
const generateDefaultConsultationFee = () => {
  const { min, max, step } = getFeeConfig();
  const stepsCount = Math.floor((max - min) / step) + 1;
  const randomStep = Math.floor(Math.random() * stepsCount);
  return min + randomStep * step;
};

/**
 * Resolve the authoritative consultation fee from provider or service.
 * Precedence:
 *   1. Provider's configured consultationFee (> 1)
 *   2. Service's configured price (> 1)
 * Returns null if neither has a valid fee configured (never falls back to ₹1).
 */
const resolveEffectiveConsultationFee = (provider, service) => {
  const providerFee = Number(provider?.consultationFee);
  if (isValidConsultationFee(providerFee)) {
    return Math.round(providerFee);
  }
  const servicePrice = Number(service?.price);
  if (isValidConsultationFee(servicePrice)) {
    return Math.round(servicePrice);
  }
  return null;
};

module.exports = {
  getFeeConfig,
  isValidConsultationFee,
  generateDefaultConsultationFee,
  resolveEffectiveConsultationFee
};
