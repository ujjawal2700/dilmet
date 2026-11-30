// Test process only: simulate the external SMS provider without customer messages.
export async function resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('/smsHubService.js')) return { url: 'hetnaz-test:sms', shortCircuit: true };
    return nextResolve(specifier, context);
}
export async function load(url, context, nextLoad) {
    if (url === 'hetnaz-test:sms') return {
        format: 'module', shortCircuit: true,
        source: 'export const sendOTP = async () => ({success:true}); export const sendSMS = async () => ({success:true});',
    };
    return nextLoad(url, context);
}
