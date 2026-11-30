import { jest, beforeEach, afterAll, test, expect } from '@jest/globals';
import axios from 'axios';
import { sendOTP } from '../../src/services/sms/smsHubService.js';

const originalEnv = { ...process.env };
const http = jest.spyOn(axios, 'get');
beforeEach(() => {
    http.mockReset().mockResolvedValue({ data: { ErrorCode: '000', JobId: 'job-test' } });
    Object.assign(process.env, {
        NODE_ENV: 'test', MOCK_OTP_ENABLED: 'false', SMS_HUB_API_KEY: 'test-key',
        SMS_HUB_APP_NAME: 'Dilmet', SMS_HUB_OTP_MESSAGE: 'Welcome to the {appName} powered by Appzeto.Your OTP for registration is {otp}.BGADEC',
        SMS_HUB_SENDER_ID: 'TXTSMS', SMS_HUB_ENTITY_ID: 'entity-test', SMS_HUB_OTP_TEMPLATE_ID: 'template-test',
    });
});
afterAll(() => { http.mockRestore(); process.env = originalEnv; });

test('real OTP uses the documented transactional and DLT parameters', async () => {
    expect(await sendOTP('+919876543210', '654321')).toEqual({ success: true, jobId: 'job-test' });
    expect(http).toHaveBeenCalledWith('https://cloud.smsindiahub.in/api/mt/SendSMS', expect.objectContaining({
        params: expect.objectContaining({ APIKey: 'test-key', channel: 'Trans', number: '919876543210', PEId: 'entity-test', DLTTemplateId: 'template-test', text: 'Welcome to the Dilmet powered by Appzeto.Your OTP for registration is 654321.BGADEC' }),
        timeout: 10000,
    }));
});
test.each(['007', '011', '015', '021', '024', undefined])('rejects HTTP 200 with provider error %s', async code => {
    http.mockResolvedValue({ data: { ErrorCode: code, ErrorMessage: 'rejected' } });
    await expect(sendOTP('9876543210', '654321')).rejects.toMatchObject({ statusCode: 503 });
});
test('missing credentials and timeouts return a controlled failure', async () => {
    process.env.SMS_HUB_API_KEY = '';
    await expect(sendOTP('9876543210', '654321')).rejects.toMatchObject({ statusCode: 503 });
    expect(http).not.toHaveBeenCalled();
    process.env.SMS_HUB_API_KEY = 'test-key';
    http.mockRejectedValue({ code: 'ECONNABORTED' });
    await expect(sendOTP('9876543210', '654321')).rejects.toMatchObject({ statusCode: 503 });
});
test('mock OTP is available in production without contacting the SMS provider', async () => {
    process.env.NODE_ENV = 'production';
    process.env.MOCK_OTP_ENABLED = 'true';
    expect(await sendOTP('9876543210', '123456')).toEqual({ success: true, mock: true });
    expect(http).not.toHaveBeenCalled();
});
test('real mode in production calls the provider', async () => {
    process.env.NODE_ENV = 'production';
    await sendOTP('9876543210', '654321');
    expect(http).toHaveBeenCalledTimes(1);
});
