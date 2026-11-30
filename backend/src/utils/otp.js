import { randomInt } from 'node:crypto';
import { getEnvConfig } from '../config/env.js';

// The same switch and code apply in development and production. Verification
// still requires an unexpired, single-use OTP request for the phone number.
export const generateOtp = () => {
    const { mockOtpEnabled, mockOtpCode } = getEnvConfig();
    return mockOtpEnabled ? mockOtpCode : randomInt(0, 1000000).toString().padStart(6, '0');
};
