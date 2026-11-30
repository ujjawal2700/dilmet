/**
 * Auth Controller - Request Handlers
 * @owner: Sujal
 */

import * as authService from '../../services/auth/authService.js';

// LOGIN FLOW
export const requestLoginOtp = async (req, res, next) => {
    try {
        const { phoneNumber } = req.body;
        const result = await authService.requestLoginOtp(phoneNumber);

        res.status(200).json({
            status: 'success',
            message: result.message
        });
    } catch (error) {
        next(error);
    }
};

export const verifyLoginOtp = async (req, res, next) => {
    try {
        const { phoneNumber, otp } = req.body;
        const result = await authService.verifyLoginOtp(phoneNumber, otp);
        if (result.onboardingRequired) return res.status(200).json({ status: 'success', data: result });
        const { user } = result;
        user.password = undefined;
        res.status(200).json({ status: 'success', token: authService.generateToken(user._id, user.role), data: { user } });
    } catch (error) {
        next(error);
    }
};

// SIGNUP FLOW
export const requestSignupOtp = async (req, res, next) => {
    try {
        const result = await authService.requestSignupOtp(req.body);

        res.status(200).json({
            status: 'success',
            message: result.message
        });
    } catch (error) {
        next(error);
    }
};

export const verifySignupOtp = verifyLoginOtp;

export const completeSignup = async (req, res, next) => {
    try {
        const token = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : '';
        const user = await authService.completeSignup(token, req.body, req.app.get('io'), {
            ipAddress: req.ip, userAgent: req.get('user-agent') || '',
        });
        const safeUser = user.toObject();
        delete safeUser.legalConsent;
        res.status(201).json({ status: 'success', token: authService.generateToken(user._id, user.role), data: { user: safeUser } });
    } catch (error) { next(error); }
};
