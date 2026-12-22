import nodemailer from 'nodemailer';
import { env, isPlaceholderCredential } from '../config/env.js';

let mailSenderOverride = null;

export function setMailSenderForTesting(fn) {
  mailSenderOverride = typeof fn === 'function' ? fn : null;
}

export function resetMailSenderForTesting() {
  mailSenderOverride = null;
}

export function getMissingSmtpFields(targetEnv = env) {
  const smtp = targetEnv.smtp || {};
  const missing = [];
  if (isPlaceholderCredential(smtp.host)) missing.push('SMTP_HOST');
  if (isPlaceholderCredential(smtp.user)) missing.push('SMTP_USER');
  if (isPlaceholderCredential(smtp.pass)) missing.push('SMTP_PASS');
  if (isPlaceholderCredential(smtp.from)) missing.push('SMTP_FROM');
  return missing;
}

export function isSmtpConfigured(targetEnv = env) {
  const smtp = targetEnv.smtp || {};
  if (isPlaceholderCredential(smtp.host) || isPlaceholderCredential(smtp.from)) {
    return false;
  }
  const hasUser = Boolean(smtp.user);
  const hasPass = Boolean(smtp.pass);
  if (hasUser || hasPass) {
    return !isPlaceholderCredential(smtp.user) && !isPlaceholderCredential(smtp.pass);
  }
  return true;
}

export async function sendPasswordResetEmail({ to, resetToken }) {
  const smtp = env.smtp || {};
  const from = smtp.from || 'no-reply@staysmart.local';
  const subject = 'StaySmart Password Reset';
  const resetUrl = `${env.frontendUrl || 'http://localhost:5173'}/login?resetToken=${encodeURIComponent(resetToken)}`;
  const text = [
    'You requested a password reset for your StaySmart account.',
    '',
    `Reset token (valid for 15 minutes): ${resetToken}`,
    `Or open: ${resetUrl}`,
    '',
    'If you did not request this, you can safely ignore this email.',
  ].join('\n');

  if (mailSenderOverride) {
    await mailSenderOverride({ to, from, subject, text, resetToken });
    return;
  }

  if (!isSmtpConfigured()) {
    throw new Error('SMTP_NOT_CONFIGURED');
  }

  const transporter = nodemailer.createTransport({
    host: smtp.host,
    port: Number(smtp.port) || 587,
    secure: Boolean(smtp.secure),
    ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.pass } } : {}),
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 10000,
  });

  try {
    await transporter.sendMail({ from, to, subject, text });
  } catch {
    throw new Error('SMTP_SEND_FAILED');
  }
}
