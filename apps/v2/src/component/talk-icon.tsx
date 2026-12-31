import type { ReactNode } from "react";

const paths = {
  back: <path d="M15 5l-7 7 7 7" />,
  next: <path d="m9 5 7 7-7 7" />,
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  send: <path d="M12 20V4m-7 7 7-7 7 7" />,
  more: (
    <>
      <circle cx="6" cy="12" r="1.1" />
      <circle cx="12" cy="12" r="1.1" />
      <circle cx="18" cy="12" r="1.1" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <circle cx="8" cy="9" r="2" />
      <path d="m3 17 6-5 5 4 3-3 4 4" />
    </>
  ),
  phone: <path d="m7 3 3 5-3 3c1 3 3 5 6 6l3-3 5 3-1 4C10 23 1 14 3 4Z" />,
  pin: (
    <>
      <path d="M12 21s-6.5-5.6-6.5-10.5a6.5 6.5 0 0 1 13 0C18.5 15.4 12 21 12 21z" />
      <circle cx="12" cy="10.5" r="2.2" />
    </>
  ),
  bookmark: <path d="M6 3h12v18l-6-4-6 4Z" />,
  heart: (
    <path d="M12 20s-7-4.4-7-9.6A3.9 3.9 0 0 1 12 8a3.9 3.9 0 0 1 7 2.4C19 15.6 12 20 12 20z" />
  ),
  thumb: (
    <>
      <path d="M8 10 12 3c3 0 2 5 2 6h5c3 0 1 7-1 11H8ZM3 10h5v10H3Z" />
    </>
  ),
  edit: <path d="M4 20l1-4L16 5l3 3L8 19l-4 1zM14 7l3 3" />,
  down: <path d="m6 9 6 6 6-6" />,
  speaker: (
    <>
      <path d="M4 10v4h3l5 4V6L7 10H4zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" />
    </>
  ),
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  stop: <rect x="5" y="5" width="14" height="14" rx="3" />,
  retry: (
    <>
      <path d="M20 11a8 8 0 1 0-2.3 6.3" />
      <path d="M20 5v6h-6" />
    </>
  ),
  // 失敗の「!」の印（KIT の字数の超過・板 TalkError）。
  alert: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5v5.5" />
      <path d="M12 16v.5" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export const TalkIcon = ({ name }: { name: keyof typeof paths }) => (
  <svg
    width="22"
    height="22"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    // 「…」は点が細くならないように板の太さにする。
    strokeWidth={name === "more" ? "2.2" : "1.8"}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {paths[name]}
  </svg>
);
