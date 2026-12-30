// expectBoardCopy が「画面に無い文」を通さないことを、板の実物の文で確かめる。
import { cleanup, render } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { boardLabels, boardTexts, describeBoard, expectBoardCopy } from "./board";

const BOARD = "TalkMenu";
const STATE = "「ふたりの関係」を押した時";
const TARGET = "保存";

const others = () => boardTexts(BOARD, STATE).filter((text) => text !== TARGET);

// 対象の 1 文だけを差し替えて、残りの文は 1 文 1 要素でそのまま出す。
const show = (target: ReactNode, texts: readonly string[] = others()) =>
  render(
    <>
      {texts.map((text) => (
        <p key={text}>{text}</p>
      ))}
      {target}
    </>,
  );

const check = () => expectBoardCopy(BOARD, STATE);

describe("板の文の照らし合わせ", () => {
  afterEach(cleanup);

  it("板に対象の文がある", () => {
    expect(boardTexts(BOARD, STATE)).toContain(TARGET);
  });

  it("長い文の一部にあるだけでは通さない", () => {
    show(<p>保存すると次の返事から使います</p>);
    expect(check).toThrow(TARGET);
  });

  it("隣り合う要素の文をまたいで通さない", () => {
    show(
      <p>
        <span>保</span>と<span>存</span>
      </p>,
    );
    expect(check).toThrow(TARGET);
  });

  it("hidden の中は集めない", () => {
    show(
      <div hidden>
        <button type="button">{TARGET}</button>
      </div>,
    );
    expect(check).toThrow(TARGET);
  });

  it("hidden の子の文は親の文に混ぜない", () => {
    show(
      <p>
        {TARGET}
        <span hidden>しました</span>
      </p>,
    );
    expect(check).not.toThrow();
  });

  it("閉じた dialog の中は集めない", () => {
    show(
      <dialog>
        <button type="button">{TARGET}</button>
      </dialog>,
    );
    expect(check).toThrow(TARGET);
  });

  it("開いた dialog の中は集める", () => {
    show(<dialog open>{TARGET}</dialog>);
    expect(check).not.toThrow();
  });

  it.each([
    ["ボタンの属性", <button key="a" type="button" aria-label={TARGET} />],
    ["入力値", <input key="v" readOnly value={TARGET} />],
    ["長文欄の値", <textarea key="t" readOnly value={TARGET} />],
    ["改行と空白のある文", <p key="s">{" 保\n 存 "}</p>],
    [
      "複数のテキストノードに割れた文",
      <p key="n">
        {"保"}
        {"存"}
      </p>,
    ],
    [
      "隣に別の要素がある、割れた文",
      <button key="m" type="button">
        <svg aria-hidden="true" />
        {"保"}
        {"存"}
        <span>中</span>
      </button>,
    ],
    [
      "子の要素に分かれた文",
      <p key="c">
        <b>保</b>存
      </p>,
    ],
    [
      "br で区切った行",
      <p key="b">
        見出し
        <br />
        {TARGET}
      </p>,
    ],
    ["改行で区切った行", <p key="l">{`見出し\n${TARGET}`}</p>],
  ])("%s は拾う", (_name, target) => {
    show(target);
    expect(check).not.toThrow();
  });

  it("打ち直す前の初期値は拾わない", () => {
    const { container } = show(<textarea defaultValue={TARGET} />);
    const area = container.querySelector("textarea");
    if (area) area.value = "書き直した";
    expect(check).toThrow(TARGET);
  });
});

// 板の全状態を出す describeBoard。前の状態の DOM が残っていれば show で落ちる。
describeBoard(
  "TalkError",
  Object.fromEntries(
    boardLabels("TalkError").map((label) => [
      label,
      {
        show: () => {
          expect(document.body.textContent).toBe("");
          render(
            createElement(
              "div",
              null,
              boardTexts("TalkError", label).map((text) => createElement("p", { key: text }, text)),
            ),
          );
        },
      },
    ]),
  ),
);
