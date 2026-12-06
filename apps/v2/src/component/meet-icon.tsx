import type { ReactNode } from "react";

const Icon = ({
  size = 18,
  width = 1.75,
  children,
}: {
  size?: number;
  width?: number;
  children: ReactNode;
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={width}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

export const CardIcon = () => (
  <Icon size={20}>
    <rect x="7" y="4" width="10" height="16" rx="2.5" />
    <path d="M3.5 8v8" />
    <path d="M20.5 8v8" />
  </Icon>
);

export const ListIcon = () => (
  <Icon size={20}>
    <path d="M9 7h11" />
    <path d="M9 12h11" />
    <path d="M9 17h11" />
    <path d="M4.5 7h.5" />
    <path d="M4.5 12h.5" />
    <path d="M4.5 17h.5" />
  </Icon>
);

export const XIcon = () => (
  <Icon>
    <path d="M6 6l12 12" />
    <path d="M18 6L6 18" />
  </Icon>
);

export const KeepIcon = () => (
  <Icon>
    <path d="M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z" />
  </Icon>
);

export const ArrowRightIcon = () => (
  <Icon size={20} width={2}>
    <path d="M5 12h14" />
    <path d="M13 6l6 6-6 6" />
  </Icon>
);

export const ChevronDownIcon = () => (
  <Icon>
    <path d="M5 9l7 7 7-7" />
  </Icon>
);

export const ChevronRightIcon = () => (
  <Icon>
    <path d="M9 5l7 7-7 7" />
  </Icon>
);

export const SearchIcon = () => (
  <Icon size={20}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M16 16l4.5 4.5" />
  </Icon>
);

export const CheckIcon = () => (
  <Icon size={20} width={2}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </Icon>
);
