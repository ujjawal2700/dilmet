/** SMS India Hub transactional SMS integration. */
import axios from 'axios';
import { getEnvConfig } from '../../config/env.js';
import { ServiceUnavailableError } from '../../utils/errors.js';
import { normalizePhoneNumber } from '../../utils/phoneNumber.js';
import logger from '../../utils/logger.js';

const SMS_API_URL = 'https://cloud.smsindiahub.in/api/mt/SendSMS';
const PUBLIC_ERROR = 'Unable to send OTP right now. Please try again later.';
const ERROR_REASONS = {
    '007': 'Invalid provider credentials', '008': 'Provider account inactive',
    '009': 'Provider account locked', '010': 'API restriction', '011': 'IP address restriction',
    '013': 'Invalid mobile number', '015': 'Invalid sender ID', '021': 'Insufficient SMS credits',
    '023': 'Missing provider parameter', '024': 'Invalid DLT template or message mismatch',
};

export const sendSMS = async (mobile, message, templateId) => {
    const config = getEnvConfig();
    if (!config.smsHubApiKey || !config.smsHubSenderId || !config.smsHubEntityId || !templateId) {
        logger.error('[SMS] Missing API key, sender ID, entity ID, or DLT template ID');
        throw new ServiceUnavailableError(PUBLIC_ERROR);
    }
    const number = normalizePhoneNumber(mobile);
    let response;
    try {
        response = await axios.get(SMS_API_URL, {
            params: {
                APIKey: config.smsHubApiKey,
                senderid: config.smsHubSenderId,
                channel: 'Trans',
                DCS: [...message].some(character => character.codePointAt(0) > 127) ? 8 : 0,
                flashsms: 0,
                number,
                text: message,
                route: config.smsHubRoute,
                PEId: config.smsHubEntityId,
                DLTTemplateId: templateId,
            },
            timeout: 10000,
            maxRedirects: 0,
        });
    } catch (error) {
        // Axios errors can contain the URL, API key, phone and OTP. Never log them.
        logger.error('[SMS] Gateway request failed', { httpStatus: error.response?.status || null, timeout: error.code === 'ECONNABORTED' });
        throw new ServiceUnavailableError(PUBLIC_ERROR);
    }
    const rawCode = response.data?.ErrorCode;
    const code = rawCode === undefined || rawCode === null ? null : String(rawCode).padStart(3, '0');
    if (code !== '000') {
        const safeCode = code && /^\d{3}$/.test(code) ? code : 'invalid_response';
        logger.error(`[SMS] Gateway rejected SMS (${safeCode}: ${ERROR_REASONS[code] || 'Unexpected provider response'})`);
        throw new ServiceUnavailableError(PUBLIC_ERROR);
    }
    // Provider acceptance is not a handset delivery receipt.
    return { success: true, jobId: response.data.JobId || null };
};

export const sendOTP = async (mobile, otp) => {
    const config = getEnvConfig();
    if (config.mockOtpEnabled) return { success: true, mock: true };
    if (!config.smsHubOtpMessage.includes('{otp}')) {
        logger.error('[SMS] OTP message template is missing the {otp} placeholder');
        throw new ServiceUnavailableError(PUBLIC_ERROR);
    }
    const message = config.smsHubOtpMessage
        .replaceAll('{appName}', config.smsHubAppName)
        .replaceAll('{otp}', String(otp));
    return sendSMS(mobile, message, config.smsHubOtpTemplateId);
};
