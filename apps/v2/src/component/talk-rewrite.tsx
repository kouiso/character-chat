// 発言の書き直し（板 TalkRewrite）。欄は発言の場所に出し、送る前に確かめのシートを挟む。
import { useEffect, useId, useRef } from "react";

import { MAX_MESSAGE_LENGTH } from "../lib/chat-limits";

import { CharCount } from "./char-count";
import { ConfirmSheet } from "./confirm-sheet";
import { TalkIcon } from "./talk-icon";

import "./talk-rewrite.css";

export const RewriteEditor = ({
  draft,
  empty,
  disabled,
  onChange,
  onCancel,
  onSubmit,
}: {
  draft: string;
  // 空のまま押した時だけ知らせる。
  empty: boolean;
  disabled: boolean;
  onChange: (value: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) => {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const over = draft.length > MAX_MESSAGE_LENGTH;
  // 下のほうの発言で開くと欄やボタンが画面の外になるので、開いた時と注意文が増えた時に寄せる。
  useEffect(() => {
    root.current?.scrollIntoView?.({ block: "nearest" });
  }, [empty, over]);
  return (
    <div className="v2-rewrite" ref={root}>
      <label htmlFor={id}>発言を書き直す</label>
      <textarea
        id={id}
        rows={4}
        value={draft}
        aria-invalid={empty || over || undefined}
        data-over={over || undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      <CharCount
        label="書き直す発言"
        count={draft.length}
        max={MAX_MESSAGE_LENGTH}
        multiline
        error={empty ? "発言を書いてください。" : undefined}
      />
      <div className="v2-rewrite-actions">
        <button type="button" onClick={onCancel}>
          やめる
        </button>
        <button
          type="button"
          className="v2-rewrite-submit"
          disabled={disabled || over}
          onClick={onSubmit}
        >
          書き直す
        </button>
      </div>
    </div>
  );
};

type ConfirmProps = {
  posting: boolean;
  fork: boolean;
  onCommit: (fork: boolean) => void;
  onCancel: () => void;
};

const ConfirmBody = ({ posting, fork, onCommit, onCancel }: ConfirmProps) => (
  <ConfirmSheet
    title="返事を再生成します。よろしいですか？"
    busy={posting}
    onDismiss={onCancel}
    actions={
      <>
        <button type="button" className="v2-confirm-cancel" disabled={posting} onClick={onCancel}>
          やめる
        </button>
        <button
          type="button"
          className="v2-confirm-keep"
          disabled={posting}
          onClick={() => onCommit(false)}
        >
          このまま再生成
        </button>
      </>
    }
  >
    <p className="v2-confirm-body">書き直した発言に合わせて再生成します。</p>
    <button
      type="button"
      className="v2-rewrite-fork"
      disabled={posting}
      onClick={() => onCommit(true)}
    >
      {posting && fork ? (
        <span role="status">流れを分けています</span>
      ) : (
        <>
          <span className="v2-rewrite-fork-text">
            <span>流れを分けて再生成</span>
            <span className="v2-rewrite-fork-note">元の流れも、そのまま残ります</span>
          </span>
          <TalkIcon name="next" />
        </>
      )}
    </button>
  </ConfirmSheet>
);

export const RewriteConfirmSheet = ({
  edit,
  onCommit,
  onCancel,
}: {
  edit: { stage: string; fork: boolean } | null;
} & Pick<ConfirmProps, "onCommit" | "onCancel">) =>
  edit === null || edit.stage === "editing" ? null : (
    <ConfirmBody
      posting={edit.stage === "posting"}
      fork={edit.fork}
      onCommit={onCommit}
      onCancel={onCancel}
    />
  );

// 分かれ目の 1 行。左は今居る流れ、右は移る先。分けた発言の上にだけ出す。
export const FlowMarker = ({
  flow,
  bubble,
  disabled,
  onSwitch,
}: {
  flow: { turn: number; on: "original" | "forked" } | null;
  bubble: { role: string; turn?: number };
  disabled: boolean;
  onSwitch: () => void;
}) => {
  if (flow === null || bubble.role !== "user" || bubble.turn !== flow.turn) return null;
  const forked = flow.on === "forked";
  return (
    <div className="v2-flow-marker">
      <span>{forked ? "ここから別の流れ" : "ここから元の流れ"}</span>
      <button type="button" disabled={disabled} onClick={onSwitch}>
        {forked ? "元の流れへ" : "別の流れへ"}
      </button>
    </div>
  );
};
