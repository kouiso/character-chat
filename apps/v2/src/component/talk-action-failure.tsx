// 返事と発言の操作が失敗した時の札（板 TalkMore 8・TalkRewrite 9・11）。何ができなかったかを
// 会話の中に残し、同じ操作をやり直せるようにする。
import { useCallback, useState } from "react";

import { TalkNoticeCard } from "./talk-notice-card";

const FAILURE_COPY = {
  regenerate: { title: "返事をつくれませんでした。" },
  activate: { title: "別の返事を出せませんでした。" },
  bookmark: { title: "しおりを付けられませんでした。" },
  feedback: { title: "評価を残せませんでした。" },
  copy: { title: "文をコピーできませんでした。" },
  fork: { title: "流れを分けられませんでした。", note: "元の流れは残っています。" },
  rewrite: { title: "発言を書き直せませんでした。", note: "入れた内容は残っています。" },
  truncate: { title: "ここから戻れませんでした。" },
  restore: { title: "ここから続けられませんでした。" },
} satisfies Record<string, { title: string; note?: string }>;

export type TalkFailureKind = keyof typeof FAILURE_COPY;
type Failure = { kind: TalkFailureKind; retry: () => void };

export const useTalkFailure = () => {
  const [failures, setFailures] = useState<Failure[]>([]);
  const clear = useCallback(
    (kind: TalkFailureKind) =>
      setFailures((previous) => previous.filter((failure) => failure.kind !== kind)),
    [],
  );
  const report = useCallback(
    (kind: TalkFailureKind, retry: () => void) =>
      setFailures((previous) => [
        ...previous.filter((failure) => failure.kind !== kind),
        { kind, retry },
      ]),
    [],
  );
  const clearAll = useCallback(() => setFailures([]), []);
  return { failures, report, clear, clearAll };
};

export const TalkFailureCards = ({
  failures,
  onDismiss,
}: {
  failures: Failure[];
  onDismiss: (kind: TalkFailureKind) => void;
}) => (
  <>
    {failures.map(({ kind, retry }) => {
      const copy: { title: string; note?: string } = FAILURE_COPY[kind];
      return (
        <TalkNoticeCard
          key={kind}
          kind="alert"
          title={copy.title}
          note={copy.note}
          onRetry={() => {
            onDismiss(kind);
            retry();
          }}
        />
      );
    })}
  </>
);
