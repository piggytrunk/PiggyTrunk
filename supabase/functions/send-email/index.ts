import { serve } from 'https://deno.land/std@0.201.0/http/server.ts';
import { SMTPClient } from 'https://deno.land/x/denomailer@1.6.0/mod.ts';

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

function isAllowedOrigin(origin: string): boolean {
  if (!origin) return true;
  const normalized = origin.trim().replace(/\/$/, '');
  if (DEFAULT_ALLOWED_ORIGINS.includes(normalized)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)) return true;
  const extra = (Deno.env.get('ALLOWED_EMAIL_ORIGINS') || '')
    .split(',')
    .map((item) => item.trim().replace(/\/$/, ''))
    .filter(Boolean);
  return extra.includes(normalized);
}

function corsHeadersFor(origin: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
  if (origin && isAllowedOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
  }
  return headers;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeText(value: unknown, maxLen = 120): string {
  return String(value ?? '').trim().slice(0, maxLen);
}

function formatRoleDisplay(role: unknown): string {
  const lower = sanitizeText(role, 60).toLowerCase();
  if (lower.includes('raiser')) return 'Hog Raiser';
  if (lower.includes('partner') || lower.includes('investor')) return 'Partner Investor';
  return 'Cashier';
}

function renderTemplate(
  type: string,
  to: string,
  payload: Record<string, unknown>
): { subject: string; html: string } {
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

  const otpCode = escapeHtml(sanitizeText(payload.otpCode, 12));
  const isAdmin = Boolean(payload.isAdmin);
  const rawName = sanitizeText(payload.recipientName, 120);
  const rawRole = sanitizeText(payload.userRole, 60);

  let nameDisplay = 'Piggy Trunk User';
  if (rawName && rawName !== 'N/A') nameDisplay = rawName;
  else if (isAdmin) nameDisplay = 'Administrator';
  else if (rawRole && rawRole !== 'N/A') nameDisplay = rawRole;

  let accountTypeDisplay = 'Piggy Trunk account';
  if (isAdmin) {
    accountTypeDisplay = 'Piggy Trunk admin account';
  } else if (rawRole && rawRole !== 'N/A') {
    const roleLower = rawRole.toLowerCase();
    if (roleLower.includes('raiser')) accountTypeDisplay = 'Piggy Trunk Hog Raiser account';
    else if (roleLower.includes('partner') || roleLower.includes('investor')) {
      accountTypeDisplay = 'Piggy Trunk Partner Investor account';
    } else if (roleLower.includes('cashier')) accountTypeDisplay = 'Piggy Trunk Cashier account';
    else accountTypeDisplay = `Piggy Trunk ${rawRole} account`;
  }

  const destinationDisplay = isAdmin
    ? 'Piggy Trunk Admin Web reset password dialog'
    : 'Piggy Trunk mobile app reset password screen';

  return {
    subject: `🔑 Your Password Reset Code: ${otpCode} - Piggy Trunk`,
    html: `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; background-color: #ffffff; box-shadow: 0 6px 24px rgba(24, 49, 79, 0.08);">
      <div style="background: linear-gradient(135deg, #18314F 0%, #0F1C2F 100%); padding: 32px 24px; text-align: center; color: white;">
        <h1 style="margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 0.5px; color: #ffffff; text-transform: uppercase;">PIGGY TRUNK</h1>
      </div>
      <div style="padding: 30px 28px; color: #334155; line-height: 1.65;">
        <h2 style="color: #18314F; margin-top: 0; font-size: 20px; font-weight: 700;">Password Reset Request</h2>
        <p style="font-size: 15px; margin: 8px 0 16px 0;">Hello <strong>${escapeHtml(nameDisplay)}</strong>,</p>
        <p style="font-size: 15px; margin-bottom: 20px;">We received a request to reset your ${escapeHtml(accountTypeDisplay)} password. Use the 6-digit verification code below to complete your password reset:</p>
        <div style="text-align: center; margin: 26px 0;">
          <div style="display: inline-block; background-color: #F1F5F9; border: 2px dashed #18314F; padding: 16px 36px; border-radius: 12px; letter-spacing: 8px; font-size: 32px; font-weight: 800; color: #18314F; font-family: monospace;">
            ${otpCode}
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

async function verifyRequest(
  type: string,
  to: string,
  payload: Record<string, unknown>,
  bearerToken: string
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim().replace(/\/$/, '');
  const serviceKey = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();
  const anonKey = (Deno.env.get('SUPABASE_ANON_KEY') || serviceKey).trim();

  if (!supabaseUrl || !anonKey) {
    return { ok: false, status: 500, error: 'Supabase environment variables are not configured.' };
  }

  const dbKey = serviceKey || anonKey;

  async function getAuthUser() {
    if (!bearerToken) return null;
    const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${bearerToken}`, apikey: anonKey },
    });
    if (!res.ok) return null;
    return await res.json();
  }

  async function queryRest(pathAndQuery: string) {
    const authHeader = serviceKey
      ? `Bearer ${serviceKey}`
      : bearerToken
        ? `Bearer ${bearerToken}`
        : `Bearer ${anonKey}`;
    const res = await fetch(`${supabaseUrl}/rest/v1/${pathAndQuery}`, {
      headers: { Authorization: authHeader, apikey: dbKey, Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  }

  async function isAdmin(authUser: Record<string, unknown> | null): Promise<boolean> {
    if (!authUser) return false;
    const email = sanitizeText(authUser.email, 254).toLowerCase();
    if (SYSTEM_ADMIN_EMAILS.has(email)) return true;
    const meta = (authUser.user_metadata as Record<string, unknown> | undefined) || {};
    if (sanitizeText(meta.role, 60).toLowerCase().includes('admin')) return true;
    if (typeof authUser.id === 'string' && authUser.id) {
      const byUuid = await queryRest(
        `app_users?select=role&supabase_user_id=eq.${encodeURIComponent(authUser.id)}&limit=1`
      );
      if (byUuid.length > 0 && String(byUuid[0].role || '').toLowerCase().includes('admin')) {
        return true;
      }
    }
    if (email) {
      const byEmail = await queryRest(
        `app_users?select=role&email=ilike.${encodeURIComponent(email)}&limit=1`
      );
      if (byEmail.length > 0 && String(byEmail[0].role || '').toLowerCase().includes('admin')) {
        return true;
      }
    }
    return false;
  }

  if (type === 'account_approval' || type === 'account_rejection' || type === 'admin_email_changed') {
    const authUser = await getAuthUser();
    if (!authUser) {
      return { ok: false, status: 401, error: 'Authentication required for admin email notifications.' };
    }
    if (!(await isAdmin(authUser))) {
      return { ok: false, status: 403, error: 'Administrator privileges required.' };
    }
    return { ok: true };
  }

  if (type === 'password_reset_otp') {
    const otpCode = sanitizeText(payload.otpCode, 12);
    if (!OTP_REGEX.test(otpCode)) {
      return { ok: false, status: 400, error: 'Valid 6-digit otpCode is required.' };
    }
    const rows = await queryRest(
      `admin_password_resets?select=id,expires_at,used&email=ilike.${encodeURIComponent(to)}&otp_code=eq.${encodeURIComponent(otpCode)}&used=eq.false&order=created_at.desc&limit=1`
    );
    if (rows.length === 0) {
      return { ok: false, status: 403, error: 'No active password reset request found for this email.' };
    }
    const expiresAt = Date.parse(String(rows[0].expires_at || ''));
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      return { ok: false, status: 403, error: 'Password reset code has expired.' };
    }
    return { ok: true };
  }

  if (type === 'registration') {
    if (bearerToken) {
      const authUser = await getAuthUser();
      if (authUser) {
        const authEmail = sanitizeText(authUser.email, 254).toLowerCase();
        if (authEmail === to || (await isAdmin(authUser))) {
          return { ok: true };
        }
      }
    }
    const rows = await queryRest(
      `app_users?select=user_id&email=ilike.${encodeURIComponent(to)}&limit=1`
    );
    if (rows.length > 0) return { ok: true };
    return { ok: false, status: 403, error: 'Registration email can only be sent to a registered user.' };
  }

  return { ok: false, status: 400, error: 'Unsupported email type.' };
}

serve(async (req: Request) => {
  const origin = req.headers.get('origin') || '';
  const corsHeaders = corsHeadersFor(origin);

  if (req.method === 'OPTIONS') {
    if (origin && !isAllowedOrigin(origin)) {
      return new Response(JSON.stringify({ success: false, error: 'Origin not allowed.' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ success: false, error: 'Method not allowed.' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  if (origin && !isAllowedOrigin(origin)) {
    return new Response(JSON.stringify({ success: false, error: 'Origin not allowed.' }), {
      status: 403,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  try {
    const payload = (await req.json()) as Record<string, unknown>;
    const type = sanitizeText(payload?.type, 40);
    const to = sanitizeText(payload?.to, 254).toLowerCase();

    if (!ALLOWED_EMAIL_TYPES.has(type)) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Invalid or missing email template type. Raw HTML emails are not allowed.',
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!EMAIL_REGEX.test(to)) {
      return new Response(
        JSON.stringify({ success: false, error: 'Valid recipient email address is required.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const authHeader = req.headers.get('authorization') || '';
    const bearerToken = authHeader.replace(/^Bearer\s+/i, '').trim();

    const verification = await verifyRequest(type, to, payload, bearerToken);
    if (!verification.ok) {
      return new Response(
        JSON.stringify({ success: false, error: verification.error || 'Unauthorized.' }),
        { status: verification.status || 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { subject, html } = renderTemplate(type, to, payload);

    // 1. Primary: Resend API (configured via Supabase Secrets only)
    const resendApiKey = (Deno.env.get('RESEND_API_KEY') || '').trim();
    if (resendApiKey) {
      const fromEmail =
        (Deno.env.get('RESEND_FROM_EMAIL') || '').trim() ||
        'Piggy Trunk Support <support@piggytrunk.site>';
      const resendResp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ from: fromEmail, to: [to], subject, html }),
      });

      if (resendResp.ok) {
        const resendData = await resendResp.json().catch(() => ({}));
        return new Response(
          JSON.stringify({ success: true, provider: 'resend', id: resendData?.id }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    // 2. Fallback: Gmail SMTP (requires GMAIL_USER and GMAIL_APP_PASSWORD set in Supabase Secrets)
    const gmailUser = (Deno.env.get('GMAIL_USER') || '').trim();
    const gmailAppPassword = (Deno.env.get('GMAIL_APP_PASSWORD') || '').trim();

    if (!gmailUser || !gmailAppPassword) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Email provider secrets are not configured on the server.',
        }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const client = new SMTPClient({
      connection: {
        hostname: 'smtp.gmail.com',
        port: 465,
        tls: true,
        auth: {
          username: gmailUser,
          password: gmailAppPassword,
        },
      },
    });

    await client.send({
      from: `Piggy Trunk Support <${gmailUser}>`,
      to,
      subject,
      html,
    });

    await client.close();

    return new Response(
      JSON.stringify({ success: true, provider: 'gmail_smtp', message: 'Email delivered successfully' }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    return new Response(
      JSON.stringify({ success: false, error: (error as Error).message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
