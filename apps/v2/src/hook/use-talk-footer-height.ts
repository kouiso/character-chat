import { useEffect, useRef } from "react";

// 知らせは入力のすぐ上に出す（板 TalkMenu 8）。入力の帯は候補の有無で高さが変わるので測って渡す。
export const useTalkFooterHeight = () => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const footer = ref.current;
    if (!footer || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() =>
      root.style.setProperty("--talk-footer-height", `${footer.offsetHeight}px`),
    );
    observer.observe(footer);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--talk-footer-height");
    };
  }, []);
  return ref;
};
