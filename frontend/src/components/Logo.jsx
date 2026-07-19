import React from 'react';

/**
 * Brand lockup. The old plain blue square is replaced by the actual mark from
 * wireframe 3a — a rounded blue tile with a white four-point spark — and the
 * wordmark steps up to 20px/700 to match the high-fidelity set.
 */
export default function Logo({ size = 28, wordmark = true }) {
  return (
    <span className="tp-brand">
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect width="24" height="24" rx="7" fill="var(--accent)" />
        <path
          d="M12 6L14.2 10.8L19 12L14.2 13.2L12 18L9.8 13.2L5 12L9.8 10.8L12 6Z"
          fill="var(--accent-contrast)"
        />
      </svg>
      {wordmark && <span className="tp-brand-name">tripcraft</span>}
    </span>
  );
}
