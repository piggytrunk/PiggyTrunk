const https = require('https');
const nodemailer = require('nodemailer');

const DEFAULT_SUPABASE_URL = 'https://ywwwrshblzyqmxkbkxsp.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inl3d3dyc2hibHp5cW14a2JreHNwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzc3MjU2MDMsImV4cCI6MjA5MzMwMTYwM30.ceKymQgbjU3IAbHxS2OUiOV9Mf5DxVxf9eBgzRuCHXo';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://piggytrunk.site',
  'https://www.piggytrunk.site',
  'https://admin.piggytrunk.site',
  'https://mobile.piggytrunk.site',
  'https://piggy-trunk.vercel.app',
];

const SYSTEM_ADMIN_EMAILS = new Set([
  'admin@piggytrunk.com',
  'admin@gmail.com',
  'piggytrunk@gmail.com',
]);

const ALLOWED_EMAIL_TYPES = new Set([
  'registration',
  'account_approval',
  'account_rejection',
  'admin_email_changed',
  'password_reset_otp',
]);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_REGEX = /^\d{6}$/;

const RATE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const MAX_REQUESTS_PER_IP = 15;
const MAX_REQUESTS_PER_RECIPIENT = 5;

const ipRateStore = new Map();
const recipientRateStore = new Map();

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeText(value, maxLen = 120) {
  return String(value ?? '').trim().slice(0, maxLen);
}

function formatRoleDisplay(role) {
  const lower = sanitizeText(role, 60).toLowerCase();
  if (lower.includes('raiser')) return 'Hog Raiser';
  if (lower.includes('partner') || lower.includes('investor')) return 'Partner Investor';
  if (lower.includes('cashier')) return 'Cashier';
  return 'Cashier';
}

function isAllowedOrigin(origin) {
  if (!origin) return true; // Native mobile / non-browser clients send no Origin header
  const normalized = String(origin).trim().replace(/\/$/, '');

  if (DEFAULT_ALLOWED_ORIGINS.includes(normalized)) {
    return true;
  }

  // Allow localhost / 127.0.0.1 for local development
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)) {
    return true;
  }

  const extraOrigins = (process.env.ALLOWED_EMAIL_ORIGINS || '')
    .split(',')
    .map(item => item.trim().replace(/\/$/, ''))
    .filter(Boolean);

  return extraOrigins.includes(normalized);
}

function checkRateLimit(store, key, limit, now = Date.now()) {
  if (!key) return true;

  // Periodic cleanup to keep memory bounded
  if (store.size > 500) {
    for (const [entryKey, timestamps] of store.entries()) {
      const recent = timestamps.filter(ts => now - ts < RATE_WINDOW_MS);
      if (recent.length === 0) {
        store.delete(entryKey);
      } else {
        store.set(entryKey, recent);
      }
    }
  }

  const timestamps = (store.get(key) || []).filter(ts => now - ts < RATE_WINDOW_MS);
  if (timestamps.length >= limit) {
    store.set(key, timestamps);
    return false;
  }

  timestamps.push(now);
  store.set(key, timestamps);
  return true;
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function httpsJsonRequest(urlString, options = {}) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(urlString);
    const req = https.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || 443,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: options.method || 'GET',
        headers: options.headers || {},
      },
      res => {
        let raw = '';
        res.on('data', chunk => {
          raw += chunk;
        });
        res.on('end', () => {
          let parsed = null;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch (_) {
            parsed = raw;
          }
          resolve({ statusCode: res.statusCode || 500, body: parsed, raw });
        });
      }
    );

    req.on('error', reject);
    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

function getSupabaseConfig() {
  const url = (process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).trim().replace(/\/$/, '');
  const anonKey = (process.env.SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY).trim();
  const dbKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || anonKey).trim();
  return { url, anonKey, dbKey };
}

async function getAuthenticatedUser(bearerToken) {
  if (!bearerToken) return null;
  const { url, anonKey } = getSupabaseConfig();

  const res = await httpsJsonRequest(`${url}/auth/v1/user`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${bearerToken}`,
      apikey: anonKey,
      Accept: 'application/json',
    },
  });

  if (res.statusCode < 200 || res.statusCode >= 300 || !res.body || typeof res.body !== 'object') {
    return null;
  }
  return res.body;
}

async function querySupabaseRest(pathAndQuery, bearerToken) {
  const { url, dbKey } = getSupabaseConfig();
  const authHeader = process.env.SUPABASE_SERVICE_ROLE_KEY
    ? `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY.trim()}`
    : bearerToken
      ? `Bearer ${bearerToken}`
      : `Bearer ${dbKey}`;

  const res = await httpsJsonRequest(`${url}/rest/v1/${pathAndQuery}`, {
    method: 'GET',
    headers: {
      Authorization: authHeader,
      apikey: dbKey,
      Accept: 'application/json',
    },
  });

  if (res.statusCode < 200 || res.statusCode >= 300 || !Array.isArray(res.body)) {
    return [];
  }
  return res.body;
}

async function isAdminUser(authUser, bearerToken) {
  if (!authUser) return false;
  const authEmail = sanitizeText(authUser.email, 254).toLowerCase();
  if (SYSTEM_ADMIN_EMAILS.has(authEmail)) {
    return true;
  }

  const metaRole = sanitizeText(authUser.user_metadata?.role, 60).toLowerCase();
  if (metaRole.includes('admin')) {
    return true;
  }

  // Check public.app_users by supabase_user_id first (remains stable even after email updates)
  if (authUser.id) {
    const byUuid = await querySupabaseRest(
      `app_users?select=role&supabase_user_id=eq.${encodeURIComponent(authUser.id)}&limit=1`,
      bearerToken
    );
    if (byUuid.length > 0 && String(byUuid[0].role || '').toLowerCase().includes('admin')) {
      return true;
    }
  }

  if (authEmail) {
    const byEmail = await querySupabaseRest(
      `app_users?select=role&email=ilike.${encodeURIComponent(authEmail)}&limit=1`,
      bearerToken
    );
    if (byEmail.length > 0 && String(byEmail[0].role || '').toLowerCase().includes('admin')) {
      return true;
    }
  }

  return false;
}

async function hasActivePasswordResetOtp(email, otpCode) {
  const rows = await querySupabaseRest(
    `admin_password_resets?select=id,expires_at,used&email=ilike.${encodeURIComponent(email)}&otp_code=eq.${encodeURIComponent(otpCode)}&used=eq.false&order=created_at.desc&limit=1`
  );
  if (rows.length === 0) return false;
  const expiresAt = Date.parse(rows[0].expires_at);
  return Number.isFinite(expiresAt) && expiresAt > Date.now();
}

async function isRegisteredAppUser(email) {
  const rows = await querySupabaseRest(
    `app_users?select=user_id,email&email=ilike.${encodeURIComponent(email)}&limit=1`
  );
  return rows.length > 0;
}

async function authorizeEmailRequest({ type, to, payload, bearerToken }) {
  if (type === 'account_approval' || type === 'account_rejection' || type === 'admin_email_changed') {
    const authUser = await getAuthenticatedUser(bearerToken);
    if (!authUser) {
      return { ok: false, status: 401, error: 'Authentication required for admin email notifications.' };
    }
    const admin = await isAdminUser(authUser, bearerToken);
    if (!admin) {
      return { ok: false, status: 403, error: 'Administrator privileges required.' };
    }
    return { ok: true };
  }

  if (type === 'password_reset_otp') {
    const otpCode = sanitizeText(payload.otpCode, 12);
    if (!OTP_REGEX.test(otpCode)) {
      return { ok: false, status: 400, error: 'Valid 6-digit otpCode is required.' };
    }
    const validOtp = await hasActivePasswordResetOtp(to, otpCode);
    if (!validOtp) {
      return { ok: false, status: 403, error: 'No active password reset request found for this email.' };
    }
    return { ok: true };
  }

  if (type === 'registration') {
    if (bearerToken) {
      const authUser = await getAuthenticatedUser(bearerToken);
      if (authUser) {
        const authEmail = sanitizeText(authUser.email, 254).toLowerCase();
        if (authEmail === to || (await isAdminUser(authUser, bearerToken))) {
          return { ok: true };
        }
      }
    }

    const existsInDb = await isRegisteredAppUser(to);
    if (existsInDb) {
      return { ok: true };
    }

    return { ok: false, status: 403, error: 'Registration email can only be sent to a registered user.' };
  }

  return { ok: false, status: 400, error: 'Unsupported email type.' };
}

function renderEmailTemplate(type, to, payload) {
  const safeTo = escapeHtml(to);

  if (type === 'registration') {
    const recipientName = escapeHtml(sanitizeText(payload.recipientName, 120) || 'Piggy Trunk User');
    const roleDisplay = escapeHtml(formatRoleDisplay(payload.role));

    return {
      subject: 'Welcome to Piggy Trunk (Registration Pending Approval)',
      html: `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; background-color: #ffffff; box-shadow: 0 6px 24px rgba(24, 49, 79, 0.08);">
      <div style="background: linear-gradient(135deg, #18314F 0%, #0F1C2F 100%); padding: 32px 24px; text-align: center; color: white;">
        <h1 style="margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 0.5px; color: #ffffff; text-transform: uppercase;">PIGGY TRUNK</h1>
      </div>
      <div style="padding: 30px 28px; color: #334155; line-height: 1.65;">
        <h2 style="color: #18314F; margin-top: 0; font-size: 20px; font-weight: 700;">Hello, ${recipientName}!</h2>
        <p style="font-size: 15px; margin: 8px 0 16px 0;">Thank you for registering on <strong>Piggy Trunk</strong> as a <strong>${roleDisplay}</strong>.</p>
        <div style="background-color: #F8FAFC; border-left: 4px solid #FFA566; padding: 16px 18px; margin: 20px 0; border-radius: 8px; border: 1px solid #E2E8F0; border-left-width: 4px; border-left-color: #FFA566;">
          <strong style="color: #18314F; font-size: 14.5px;">Account Status:</strong> <span style="color: #D97706; font-weight: 700; font-size: 14.5px;">Pending Admin Approval</span>
          <p style="margin: 6px 0 0 0; font-size: 13.5px; color: #64748B;">Your account registration is currently under review by our administrators before you can access the dashboard.</p>
        </div>
        <p style="font-size: 14.5px; color: #475569;">You will receive another confirmation email as soon as your account has been approved by the Admin.</p>
        <p style="font-size: 13px; color: #64748B; background: #F1F5F9; padding: 10px 14px; border-radius: 6px; margin-top: 14px;"><strong>Tip:</strong> Please check your Gmail inbox or Spam folder. Mark this message as <em>Not Spam</em> to ensure you receive your account approval notification promptly.</p>
        <hr style="border: none; border-top: 1px solid #E2E8F0; margin: 26px 0;" />
        <p style="font-size: 12px; color: #94A3B8; text-align: center; margin: 0;">This is an automated notification from Piggy Trunk Support. Please do not reply directly to this email.</p>
      </div>
    </div>`,
    };
  }

  if (type === 'account_approval') {
    const recipientName = escapeHtml(sanitizeText(payload.recipientName, 120) || 'Piggy Trunk User');
    const roleDisplay = escapeHtml(formatRoleDisplay(payload.role));

    return {
      subject: '🎉 Your Piggy Trunk Account is Approved!',
      html: `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; background-color: #ffffff; box-shadow: 0 6px 24px rgba(24, 49, 79, 0.08);">
      <div style="background: linear-gradient(135deg, #18314F 0%, #0F1C2F 100%); padding: 32px 24px; text-align: center; color: white;">
        <h1 style="margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 0.5px; color: #ffffff; text-transform: uppercase;">PIGGY TRUNK</h1>
      </div>
      <div style="padding: 30px 28px; color: #334155; line-height: 1.65;">
        <h2 style="color: #10B981; margin-top: 0; font-size: 21px; font-weight: 800;">Account Approved</h2>
        <p style="font-size: 15px; margin: 8px 0 16px 0;">Good day, <strong>${recipientName}</strong>!</p>
        <p style="font-size: 15px; margin-bottom: 18px;">We are pleased to inform you that your Piggy Trunk account as a <strong>${roleDisplay}</strong> has been <strong>OFFICIALLY APPROVED</strong> by the Admin.</p>
        <div style="background-color: #F0FDF4; border-left: 4px solid #10B981; padding: 18px 20px; margin: 20px 0; border-radius: 8px; border: 1px solid #BBF7D0; border-left-width: 4px; border-left-color: #10B981;">
          <strong style="color: #15803D; font-size: 15px;">You can now sign in to your mobile app!</strong>
          <p style="margin: 6px 0 0 0; font-size: 13.5px; color: #166534;">Open the Piggy Trunk app and log in using your registered email address (${safeTo}).</p>
        </div>
        <hr style="border: none; border-top: 1px solid #E2E8F0; margin: 26px 0;" />
        <p style="font-size: 13.5px; color: #64748B; margin: 0;">Best regards,<br/><strong style="color: #18314F; font-size: 14.5px;">Piggy Trunk Support</strong></p>
      </div>
    </div>`,
    };
  }

  if (type === 'account_rejection') {
    const recipientName = escapeHtml(sanitizeText(payload.recipientName, 120) || 'Piggy Trunk User');
    const roleDisplay = escapeHtml(formatRoleDisplay(payload.role));

    return {
      subject: 'Registration Update: Piggy Trunk Account Not Approved',
      html: `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; background-color: #ffffff; box-shadow: 0 6px 24px rgba(24, 49, 79, 0.08);">
      <div style="background: linear-gradient(135deg, #18314F 0%, #0F1C2F 100%); padding: 32px 24px; text-align: center; color: white;">
        <h1 style="margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 0.5px; color: #ffffff; text-transform: uppercase;">PIGGY TRUNK</h1>
      </div>
      <div style="padding: 30px 28px; color: #334155; line-height: 1.65;">
        <h2 style="color: #EF4444; margin-top: 0; font-size: 21px; font-weight: 800;">Registration Update: Application Not Approved</h2>
        <p style="font-size: 15px; margin: 8px 0 16px 0;">Hello, <strong>${recipientName}</strong>!</p>
        <p style="font-size: 15px; margin-bottom: 18px;">Thank you for registering on <strong>Piggy Trunk</strong> as a <strong>${roleDisplay}</strong>.</p>
        <p style="font-size: 14.5px; color: #475569; margin-bottom: 20px;">After careful review of your registration details, our administrators were unable to approve your account at this time.</p>
        <hr style="border: none; border-top: 1px solid #E2E8F0; margin: 26px 0;" />
        <p style="font-size: 13.5px; color: #64748B; margin: 0;">Best regards,<br/><strong style="color: #18314F; font-size: 14.5px;">Piggy Trunk Support</strong></p>
      </div>
    </div>`,
    };
  }

  if (type === 'admin_email_changed') {
    const adminName = escapeHtml(sanitizeText(payload.adminName, 120) || 'Administrator');

    return {
      subject: 'Security Alert: Admin Email Updated - Piggy Trunk',
      html: `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; background-color: #ffffff; box-shadow: 0 6px 24px rgba(24, 49, 79, 0.08);">
      <div style="background: linear-gradient(135deg, #18314F 0%, #0F1C2F 100%); padding: 32px 24px; text-align: center; color: white;">
        <h1 style="margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 0.5px; color: #ffffff; text-transform: uppercase;">PIGGY TRUNK</h1>
      </div>
      <div style="padding: 30px 28px; color: #334155; line-height: 1.65;">
        <h2 style="color: #18314F; margin-top: 0; font-size: 20px; font-weight: 700;">Admin Email Updated</h2>
        <p style="font-size: 15px; margin: 8px 0 16px 0;">Hello <strong>${adminName}</strong>,</p>
        <p style="font-size: 15px; margin-bottom: 18px;">Your Piggy Trunk administrator email address has been successfully updated to: <strong>${safeTo}</strong>.</p>
        <div style="background-color: #F0FDF4; border-left: 4px solid #10B981; padding: 18px 20px; margin: 20px 0; border-radius: 8px; border: 1px solid #BBF7D0;">
          <strong style="color: #15803D; font-size: 15px;">Personal Gmail Connected for Admin Login &amp; OTP Recovery</strong>
          <p style="margin: 6px 0 0 0; font-size: 13.5px; color: #166534;">You can now use this personal Gmail address to sign in to the Piggy Trunk Admin Web console and receive one-time password (OTP) verification codes for account security and password recovery.</p>
        </div>
        <p style="font-size: 13.5px; color: #64748B; margin-top: 20px;">If you did not make this change, please immediately secure your account or reach out to the system administrator.</p>
        <hr style="border: none; border-top: 1px solid #E2E8F0; margin: 26px 0;" />
        <p style="font-size: 12px; color: #94A3B8; text-align: center; margin: 0;">Piggy Trunk Security Notification &bull; Automated System Alert</p>
      </div>
    </div>`,
    };
  }

  if (type === 'password_reset_otp') {
    const otpCode = sanitizeText(payload.otpCode, 12);
    const isAdmin = Boolean(payload.isAdmin);
    const rawName = sanitizeText(payload.recipientName, 120);
    const rawRole = sanitizeText(payload.userRole, 60);

    let nameDisplay = 'Piggy Trunk User';
    if (rawName && rawName !== 'N/A') {
      nameDisplay = rawName;
    } else if (isAdmin) {
      nameDisplay = 'Administrator';
    } else if (rawRole && rawRole !== 'N/A') {
      nameDisplay = rawRole;
    }

    let accountTypeDisplay = 'Piggy Trunk account';
    if (isAdmin) {
      accountTypeDisplay = 'Piggy Trunk admin account';
    } else if (rawRole && rawRole !== 'N/A') {
      const roleLower = rawRole.toLowerCase();
      if (roleLower.includes('raiser')) {
        accountTypeDisplay = 'Piggy Trunk Hog Raiser account';
      } else if (roleLower.includes('partner') || roleLower.includes('investor')) {
        accountTypeDisplay = 'Piggy Trunk Partner Investor account';
      } else if (roleLower.includes('cashier')) {
        accountTypeDisplay = 'Piggy Trunk Cashier account';
      } else {
        accountTypeDisplay = `Piggy Trunk ${rawRole} account`;
      }
    }

    const destinationDisplay = isAdmin
      ? 'Piggy Trunk Admin Web reset password dialog'
      : 'Piggy Trunk mobile app reset password screen';

    const safeName = escapeHtml(nameDisplay);
    const safeAccountType = escapeHtml(accountTypeDisplay);
    const safeOtp = escapeHtml(otpCode);

    return {
      subject: `🔑 Your Password Reset Code: ${safeOtp} - Piggy Trunk`,
      html: `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; background-color: #ffffff; box-shadow: 0 6px 24px rgba(24, 49, 79, 0.08);">
      <div style="background: linear-gradient(135deg, #18314F 0%, #0F1C2F 100%); padding: 32px 24px; text-align: center; color: white;">
        <h1 style="margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 0.5px; color: #ffffff; text-transform: uppercase;">PIGGY TRUNK</h1>
      </div>
      <div style="padding: 30px 28px; color: #334155; line-height: 1.65;">
        <h2 style="color: #18314F; margin-top: 0; font-size: 20px; font-weight: 700;">Password Reset Request</h2>
        <p style="font-size: 15px; margin: 8px 0 16px 0;">Hello <strong>${safeName}</strong>,</p>
        <p style="font-size: 15px; margin-bottom: 20px;">We received a request to reset your ${safeAccountType} password. Use the 6-digit verification code below to complete your password reset:</p>
        <div style="text-align: center; margin: 26px 0;">
          <div style="display: inline-block; background-color: #F1F5F9; border: 2px dashed #18314F; padding: 16px 36px; border-radius: 12px; letter-spacing: 8px; font-size: 32px; font-weight: 800; color: #18314F; font-family: monospace;">
            ${safeOtp}
          </div>
          <p style="font-size: 12.5px; color: #64748B; margin-top: 10px;">This code is valid for <strong>10 minutes</strong>.</p>
        </div>
        <p style="font-size: 13.5px; color: #64748B;">Enter this verification code in the ${destinationDisplay} to choose a new password.</p>
        <p style="font-size: 13px; color: #94A3B8; margin-top: 20px;">If you did not request this password reset, you can safely ignore this email. Your password will remain unchanged.</p>
        <hr style="border: none; border-top: 1px solid #E2E8F0; margin: 26px 0;" />
        <p style="font-size: 12px; color: #94A3B8; text-align: center; margin: 0;">Piggy Trunk Security Team &bull; Do not share this code with anyone</p>
      </div>
    </div>`,
    };
  }

  throw new Error('Unsupported email type.');
}

async function sendViaResend(to, subject, html) {
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  if (!resendApiKey) {
    throw new Error('RESEND_API_KEY is not configured');
  }

  const fromEmail =
    (process.env.RESEND_FROM_EMAIL || '').trim() || 'Piggy Trunk Support <support@piggytrunk.site>';

  const postData = JSON.stringify({
    from: fromEmail,
    to: [to],
    subject,
    html,
  });

  const res = await httpsJsonRequest('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resendApiKey}`,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(postData),
    },
    body: postData,
  });

  if (res.statusCode >= 200 && res.statusCode < 300) {
    return typeof res.body === 'object' && res.body ? res.body : { id: res.raw };
  }

  throw new Error(`Resend API error (${res.statusCode}): ${res.raw}`);
}

async function sendViaGmailSmtp(to, subject, html) {
  const gmailUser = (process.env.GMAIL_USER || '').trim();
  const gmailAppPassword = (process.env.GMAIL_APP_PASSWORD || '').trim();

  if (!gmailUser || !gmailAppPassword) {
    throw new Error('Gmail SMTP credentials are not configured');
  }

  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: {
      user: gmailUser,
      pass: gmailAppPassword,
    },
  });

  return transporter.sendMail({
    from: `Piggy Trunk Support <${gmailUser}>`,
    to,
    subject,
    html,
  });
}

async function dispatchTemplatedEmail({ req, body }) {
  const origin = req.headers?.origin || '';
  if (!isAllowedOrigin(origin)) {
    return { status: 403, json: { success: false, error: 'Origin not allowed.' } };
  }

  const payload = body && typeof body === 'object' ? body : {};
  const type = sanitizeText(payload.type, 40);
  const to = sanitizeText(payload.to, 254).toLowerCase();

  if (!ALLOWED_EMAIL_TYPES.has(type)) {
    return {
      status: 400,
      json: {
        success: false,
        error: 'Invalid or missing email template type. Raw HTML emails are not allowed.',
      },
    };
  }

  if (!EMAIL_REGEX.test(to)) {
    return { status: 400, json: { success: false, error: 'Valid recipient email address is required.' } };
  }

  const clientIp = getClientIp(req);
  if (
    !checkRateLimit(ipRateStore, clientIp, MAX_REQUESTS_PER_IP) ||
    !checkRateLimit(recipientRateStore, to, MAX_REQUESTS_PER_RECIPIENT)
  ) {
    return {
      status: 429,
      json: { success: false, error: 'Too many email requests. Please try again later.' },
    };
  }

  const authHeader = String(req.headers?.authorization || '');
  const bearerToken = authHeader.replace(/^Bearer\s+/i, '').trim();

  const authResult = await authorizeEmailRequest({ type, to, payload, bearerToken });
  if (!authResult.ok) {
    return {
      status: authResult.status,
      json: { success: false, error: authResult.error },
    };
  }

  const { subject, html } = renderEmailTemplate(type, to, payload);

  // 1. Primary: Resend verified custom domain (support@piggytrunk.site)
  try {
    const resendRes = await sendViaResend(to, subject, html);
    return {
      status: 200,
      json: {
        success: true,
        provider: 'resend',
        id: resendRes.id,
      },
    };
  } catch (resendError) {
    console.warn('[EmailAPI] Resend unavailable, checking Gmail SMTP fallback:', resendError.message);
  }

  // 2. Fallback: Gmail SMTP (only when explicitly configured in environment variables)
  try {
    const info = await sendViaGmailSmtp(to, subject, html);
    return {
      status: 200,
      json: {
        success: true,
        provider: 'gmail_smtp',
        message: 'Email delivered successfully',
        messageId: info.messageId,
      },
    };
  } catch (smtpError) {
    console.error('[EmailAPI] All email providers failed:', smtpError.message);
    return {
      status: 500,
      json: {
        success: false,
        error: 'Email delivery failed. Please verify server email provider settings.',
      },
    };
  }
}

module.exports = {
  ALLOWED_EMAIL_TYPES,
  escapeHtml,
  isAllowedOrigin,
  renderEmailTemplate,
  authorizeEmailRequest,
  dispatchTemplatedEmail,
};
