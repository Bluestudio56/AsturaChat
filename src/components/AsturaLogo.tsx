import React, { useState } from 'react';

export function AsturaLogo({ size = 40 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label="AsturaChat Emblem"
      className="shrink-0"
    >
      <defs>
        <linearGradient id="asturaGoldGrad" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F5CF65" />
          <stop offset="50%" stopColor="#D6AF45" />
          <stop offset="100%" stopColor="#9C781C" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="16" fill="#0E0D0A" stroke="url(#asturaGoldGrad)" strokeWidth="1.75" />
      <path
        d="M32 14L48 46H40.5L36.8 38H27.2L23.5 46H16L32 14ZM32 24.5L29.1 32H34.9L32 24.5Z"
        fill="url(#asturaGoldGrad)"
      />
      <path
        d="M44 46L50 51V43"
        stroke="url(#asturaGoldGrad)"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Avatar({
  src,
  name,
  size = 44,
  online = false,
}: {
  src?: string | null;
  name: string;
  size?: number;
  online?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const initials = (name || 'A')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');

  return (
    <div
      className="relative inline-flex items-center justify-center rounded-full shrink-0 select-none overflow-hidden border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
      style={{ width: size, height: size }}
    >
      {src && !failed ? (
        <img
          src={src}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <span
          className="font-semibold tracking-tight text-[var(--gold-champagne)]"
          style={{ fontSize: Math.max(12, Math.round(size * 0.36)) }}
        >
          {initials || 'A'}
        </span>
      )}
      {online && (
        <span
          title="Online"
          className="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-emerald-500 border-2 border-[var(--bg-surface)]"
        />
      )}
    </div>
  );
}
