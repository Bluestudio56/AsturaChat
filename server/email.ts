import nodemailer from 'nodemailer';

export interface SendEmailResult {
  sent: boolean;
  configured: boolean;
  provider?: 'resend' | 'gmail';
  sandboxRestricted?: boolean;
  error?: string;
}

interface ResendErrorPayload {
  message?: string;
  name?: string;
  statusCode?: number;
}

function parseResendError(text: string): ResendErrorPayload {
  try {
    return JSON.parse(text) as ResendErrorPayload;
  } catch {
    return { message: text };
  }
}

export function isGmailSmtpConfigured(): boolean {
  const user = (process.env.GMAIL_USER || '').trim().replace(/^["']|["']$/g, '');
  const pass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '').replace(/^["']|["']$/g, '');
  const isValidEmail = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(user);
  return isValidEmail && !/@resend\.dev$/i.test(user) && pass.length >= 12;
}

async function sendViaGmailSmtp(params: {
  to: string;
  subject: string;
  html: string;
}): Promise<{ ok: boolean; error?: string }> {
  const user = (process.env.GMAIL_USER || '').trim().replace(/^["']|["']$/g, '');
  const pass = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '').replace(/^["']|["']$/g, '');

  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass },
  });

  try {
    await transporter.sendMail({
      from: `AsturaChat <${user}>`,
      to: params.to,
      subject: params.subject,
      html: params.html,
    });
    return { ok: true };
  } catch (err) {
    console.error('Gmail SMTP delivery error:', err instanceof Error ? err.message : err);
    return { ok: false, error: 'Gmail SMTP rejected the email. Check GMAIL_USER and your 16-character GMAIL_APP_PASSWORD in Secrets.' };
  }
}

export async function sendVerificationEmail(params: {
  to: string;
  fullName: string;
  code: string;
  purpose: 'register' | 'reset_password' | 'change_email';
}): Promise<SendEmailResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const gmailReady = isGmailSmtpConfigured();

  if (!apiKey && !gmailReady) {
    return {
      sent: false,
      configured: false,
      error: 'Email verification is not configured yet. Please continue with Google Sign-In.',
    };
  }

  const DEFAULT_FROM = 'AsturaChat <onboarding@resend.dev>';
  const rawFrom = (process.env.RESEND_FROM_EMAIL || '').trim().replace(/^["']|["']$/g, '');
  const isBareEmail = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(rawFrom);
  const isFormattedFrom = /^[^<>]+<[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>$/.test(rawFrom);
  const fromEmail = isBareEmail
    ? `AsturaChat <${rawFrom}>`
    : isFormattedFrom
    ? rawFrom
    : DEFAULT_FROM;

  const subjectMap = {
    register: 'Your AsturaChat verification code',
    reset_password: 'Reset your AsturaChat password',
    change_email: 'Confirm your new AsturaChat email',
  };

  const titleMap = {
    register: 'Verify Your Email Address',
    reset_password: 'Password Reset Code',
    change_email: 'Confirm Email Change',
  };

  const introMap = {
    register: `Welcome to AsturaChat, ${escapeHtml(params.fullName)}. Enter the 6-digit verification code below to activate your account:`,
    reset_password: `Hi ${escapeHtml(params.fullName)}, use the 6-digit security code below to reset your AsturaChat password:`,
    change_email: `Hi ${escapeHtml(params.fullName)}, enter the 6-digit code below to confirm your new email address:`,
  };

  const subject = subjectMap[params.purpose];

  const html = `
    <div style="background:#F7F5F0;color:#1A1610;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;padding:44px 18px;">
      <div style="max-width:480px;margin:0 auto;background:#FFFFFF;border:1.5px solid #D6AF45;border-radius:20px;padding:40px 32px;box-shadow:0 12px 36px rgba(110,75,4,0.09);">
        <div style="text-align:center;margin-bottom:26px;">
          <div style="display:inline-block;width:54px;height:54px;line-height:54px;border-radius:14px;background:#110E08;border:1.5px solid #D6AF45;font-size:26px;font-weight:700;color:#F8D66B;margin-bottom:12px;">A</div>
          <div style="font-size:26px;font-weight:700;letter-spacing:0.06em;color:#8A5F08;">AsturaChat</div>
          <div style="font-size:11px;color:#6B5E42;margin-top:4px;letter-spacing:0.18em;text-transform:uppercase;">Connect · Chat · Share</div>
        </div>
        <div style="height:1px;background:linear-gradient(90deg,transparent,#D6AF45,transparent);margin:0 0 26px;"></div>
        <h1 style="font-size:21px;margin:0 0 12px;color:#17130C;text-align:center;font-weight:700;">${titleMap[params.purpose]}</h1>
        <p style="font-size:14px;line-height:1.65;color:#4B4232;margin:0 0 28px;text-align:center;">
          ${introMap[params.purpose]}
        </p>
        <div style="background:#FBF8F1;border:1.5px solid #D6AF45;border-radius:14px;padding:24px 16px;text-align:center;margin-bottom:26px;">
          <span style="font-family:'Courier New',monospace;font-size:38px;font-weight:700;letter-spacing:0.3em;color:#17130C;">${params.code}</span>
        </div>
        <p style="font-size:12px;line-height:1.55;color:#6B5E42;text-align:center;margin:0;">
          This code expires in 10 minutes. For your security, never share this code with anyone.
        </p>
        <div style="margin-top:26px;padding-top:16px;border-top:1px solid #EAE3D2;text-align:center;font-size:11px;color:#8A7E64;">
          Sent automatically by AsturaChat
        </div>
      </div>
    </div>
  `;

  // Prefer Gmail SMTP immediately when configured without a verified custom Resend domain
  const hasCustomResendDomain =
    Boolean(rawFrom) && !/onboarding@resend\.dev/i.test(rawFrom) && (isBareEmail || isFormattedFrom);

  if (gmailReady && (!apiKey || !hasCustomResendDomain)) {
    const gmailResult = await sendViaGmailSmtp({ to: params.to, subject, html });
    if (gmailResult.ok) {
      return { sent: true, configured: true, provider: 'gmail' };
    }
    if (!apiKey) {
      return { sent: false, configured: true, error: gmailResult.error };
    }
  }

  const postToResend = (sender: string) =>
    fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: sender,
        to: [params.to],
        subject,
        html,
      }),
    });

  const sandboxResult: SendEmailResult = {
    sent: false,
    configured: true,
    sandboxRestricted: true,
    error: 'Automatic email code delivery is waiting for sender domain verification. Please use Continue with Google for instant verified access.',
  };

  try {
    let response = await postToResend(fromEmail);
    let errorText = '';

    if (!response.ok) {
      errorText = await response.text();
      const firstError = parseResendError(errorText);
      const isSandboxRestriction =
        response.status === 403 && /only send testing emails/i.test(firstError.message || '');

      if (isSandboxRestriction) {
        if (gmailReady) {
          const gmailFallback = await sendViaGmailSmtp({ to: params.to, subject, html });
          if (gmailFallback.ok) {
            return { sent: true, configured: true, provider: 'gmail' };
          }
          return { sent: false, configured: true, error: gmailFallback.error };
        }
        console.warn('Resend sandbox restriction: custom sender domain required for external recipients.');
        return sandboxResult;
      }

      if (fromEmail !== DEFAULT_FROM && (response.status === 422 || response.status === 403)) {
        response = await postToResend(DEFAULT_FROM);
        if (!response.ok) {
          errorText = await response.text();
        }
      }
    }

    if (!response.ok) {
      const parsed = parseResendError(errorText);
      const isSandboxRestriction =
        response.status === 403 && /only send testing emails/i.test(parsed.message || '');

      if (isSandboxRestriction) {
        if (gmailReady) {
          const gmailFallback = await sendViaGmailSmtp({ to: params.to, subject, html });
          if (gmailFallback.ok) {
            return { sent: true, configured: true, provider: 'gmail' };
          }
          return { sent: false, configured: true, error: gmailFallback.error };
        }
        console.warn('Resend sandbox restriction: custom sender domain required for external recipients.');
        return sandboxResult;
      }

      console.error('Resend API error:', response.status, errorText);
      if (gmailReady) {
        const gmailFallback = await sendViaGmailSmtp({ to: params.to, subject, html });
        if (gmailFallback.ok) {
          return { sent: true, configured: true, provider: 'gmail' };
        }
      }
      return {
        sent: false,
        configured: true,
        error: 'Unable to send verification email right now. Please try again or use Continue with Google.',
      };
    }

    return { sent: true, configured: true, provider: 'resend' };
  } catch (error) {
    console.error('Failed to call Resend API:', error);
    if (gmailReady) {
      const gmailFallback = await sendViaGmailSmtp({ to: params.to, subject, html });
      if (gmailFallback.ok) {
        return { sent: true, configured: true, provider: 'gmail' };
      }
    }
    return {
      sent: false,
      configured: true,
      error: 'Unable to reach email delivery service. Please try again or use Continue with Google.',
    };
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
