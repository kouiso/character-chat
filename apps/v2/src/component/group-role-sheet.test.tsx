// 立場シートのフォーカス管理・下書き・Enter を、親フォームに入れた形で確かめる。
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { renderAt } from "../test/render-at";

import { GroupCreateScreen } from "./group-create-screen";

afterEach(() => cleanup());

const openSheet = async () => {
  await renderAt(
    <GroupCreateScreen characters={[]} onBack={() => {}} onCreated={() => {}} />,
    "/groups",
    [],
  );
  const opener = screen.getByRole("button", { name: /自分で決める/ });
  opener.focus();
  fireEvent.click(opener);
  return opener;
};

const dialog = () => screen.getByRole("dialog", { name: "自分で決める" });
const choose = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
const freeInput = () => screen.getByLabelText("自由に書く立場");
const write = (value: string) => fireEvent.change(freeInput(), { target: { value } });
const close = () => fireEvent.click(screen.getByRole("button", { name: "自分で決めるを閉じる" }));
const reopen = () => fireEvent.click(screen.getByRole("button", { name: /自分で決める.*立場/ }));

describe("立場シートのフォーカス", () => {
  it("開いた時は選ばれている立場へフォーカスする", async () => {
    await openSheet();
    expect(screen.getByRole("radio", { name: "おまかせ" })).toHaveFocus();
  });

  it("端の操作で Tab を押してもシートの外へ出ない", async () => {
    await openSheet();
    const first = screen.getByRole("button", { name: "自分で決めるを閉じる" });
    const last = screen.getByRole("button", { name: "みんなが主導" });
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
  });

  it("Escape で閉じて、開いたボタンへ戻す", async () => {
    const opener = await openSheet();
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("日本語変換を取り消す Escape では閉じない", async () => {
    await openSheet();
    choose("自由に書く");
    fireEvent.keyDown(freeInput(), { key: "Escape", isComposing: true });
    expect(dialog()).toBeInTheDocument();
  });
});

describe("自由に書いた文の下書き", () => {
  it.each(["王様", "おまかせ"])("「%s」を選んでから戻っても残る", async (preset) => {
    await openSheet();
    choose("自由に書く");
    write("幼なじみ");
    choose(preset);
    choose("自由に書く");
    expect(freeInput()).toHaveValue("幼なじみ");
  });

  it("定型を選んで閉じ、開き直しても残る", async () => {
    await openSheet();
    choose("自由に書く");
    write("幼なじみ");
    choose("社長");
    close();
    reopen();
    choose("自由に書く");
    expect(freeInput()).toHaveValue("幼なじみ");
  });
});

describe("自由入力欄の Enter", () => {
  it("親フォームを送らせない", async () => {
    await openSheet();
    choose("自由に書く");
    // fireEvent は取り消された時に false を返す
    expect(fireEvent.keyDown(freeInput(), { key: "Enter" })).toBe(false);
  });

  it("日本語変換の確定 Enter は取り消さない", async () => {
    await openSheet();
    choose("自由に書く");
    expect(fireEvent.keyDown(freeInput(), { key: "Enter", isComposing: true })).toBe(true);
  });
});
