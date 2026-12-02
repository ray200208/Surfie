import React from 'react';

interface PandaEmblemProps {
  size?: number;
}

export const PandaEmblem: React.FC<PandaEmblemProps> = ({ size = 28 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 40 40"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-label="Surfie Emblem"
  >
    <defs>
      <linearGradient id="surfieCrestGrad" x1="5" y1="30" x2="34" y2="8" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#1D4ED8" />
        <stop offset="55%" stopColor="#0284C7" />
        <stop offset="100%" stopColor="#22D3EE" />
      </linearGradient>
      <linearGradient id="surfieBaseGrad" x1="4" y1="28" x2="36" y2="28" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#2563EB" />
        <stop offset="100%" stopColor="#38BDF8" />
      </linearGradient>
    </defs>
    {/* Main curling ocean wave crest */}
    <path
      d="M7 28.5C6.2 19.8 11.4 10.6 20.8 8.8C27.2 7.6 32.8 11.2 33.4 16.5C33.9 20.8 30.2 24.1 26.2 23.2C23.0 22.5 21.6 19.6 22.9 17.2C23.8 15.6 25.8 15.1 27.1 16.2C24.8 14.3 20.6 15.2 18.2 18.3C15.9 21.3 15.9 25.2 18.8 27.6C21.2 29.6 26.0 29.8 33.5 27.8C27.8 31.8 17.4 33.2 9.2 30.8C7.8 30.4 7.1 29.6 7 28.5Z"
      fill="url(#surfieCrestGrad)"
    />
    {/* Crisp white inner curl barrel highlight */}
    <path
      d="M12.2 24.4C12.8 18.6 17.2 13.7 23.4 13.2C26.4 13.0 28.8 14.2 29.8 16.0C27.4 14.4 23.5 14.6 20.5 16.9C17.4 19.3 16.5 23.3 18.4 26.2C15.6 26.2 13.4 25.5 12.2 24.4Z"
      fill="#FFFFFF"
      fillOpacity="0.92"
    />
    {/* Subtle sky-blue inner wave highlight */}
    <path
      d="M18.2 23.4C20.2 20.8 24.0 20.8 27.2 23.1"
      stroke="#38BDF8"
      strokeWidth="2.1"
      strokeLinecap="round"
    />
    {/* Smooth wave swell base line */}
    <path
      d="M5.5 32.2C11.8 30.0 17.2 30.2 22.2 32.1C26.6 33.7 31.0 33.6 35.2 31.6"
      stroke="url(#surfieBaseGrad)"
      strokeWidth="2.4"
      strokeLinecap="round"
    />
    {/* Bright cyan droplet dot at upper-right */}
    <circle cx="33.5" cy="9.2" r="2.7" fill="#22D3EE" />
  </svg>
);

export const SurfieEmblem = PandaEmblem;
