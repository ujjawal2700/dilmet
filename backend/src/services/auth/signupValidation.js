import { BadRequestError } from '../../utils/errors.js';

export const validateSignupDetails = (data, today = new Date()) => {
    const { name, role, dateOfBirth, acceptedLegal, aadhaarCardUrl } = data;
    if (typeof name !== 'string' || !name.trim()) throw new BadRequestError('Full name is required');
    if (!['male', 'female'].includes(role)) throw new BadRequestError('Please select your gender');
    if (acceptedLegal !== true) throw new BadRequestError('Please accept the Privacy Policy and Terms & Conditions');
    if (typeof dateOfBirth !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) {
        throw new BadRequestError('A valid date of birth is required');
    }
    const birth = new Date(`${dateOfBirth}T00:00:00Z`);
    if (isNaN(birth.getTime()) || birth.toISOString().slice(0, 10) !== dateOfBirth) {
        throw new BadRequestError('A valid date of birth is required');
    }
    let age = today.getUTCFullYear() - birth.getUTCFullYear();
    if (today.getUTCMonth() < birth.getUTCMonth() ||
        (today.getUTCMonth() === birth.getUTCMonth() && today.getUTCDate() < birth.getUTCDate())) age--;
    if (age < 18 || age > 100) throw new BadRequestError('You must be between 18 and 100 years old');
    if (role === 'female' && (typeof aadhaarCardUrl !== 'string' || !aadhaarCardUrl.trim())) {
        throw new BadRequestError('Aadhaar verification is required for female users');
    }
    return { name: name.trim(), age };
};
