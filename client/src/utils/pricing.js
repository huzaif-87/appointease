export const isValidFee = (value) => {
  const num = Number(value);
  return Number.isFinite(num) && num > 1;
};

/**
 * Authoritative consultation fee precedence (matches backend feeUtils.js):
 *   1. Provider's configured consultationFee (> 1)
 *   2. Service's configured price (> 1)
 * Returns null if neither is configured (never falls back to ₹1).
 */
export const resolveEffectiveFee = (provider, service) => {
  if (isValidFee(provider?.consultationFee)) {
    return Math.round(Number(provider.consultationFee));
  }
  if (isValidFee(service?.price)) {
    return Math.round(Number(service.price));
  }
  return null;
};

export const formatFee = (fee, fallback = 'Fee unavailable') => {
  return isValidFee(fee) ? `₹${Math.round(Number(fee))}` : fallback;
};
