import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeSafeModeCache } from "../hook/use-safe-mode";
import { ChatMessage } from "./chat-message";

// 心の声の層はセーフモードの読み取り（/api/settings）が済むまで出ない。
// 既定はセーフでない応答を返し、読み取りの完了は setTimeout の1回分で全部済む。
const flushSettings = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ safeMode: false })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe("ChatMessage", () => {
  it("タグ間・wrapper前後の空白と改行を隣の本文へ保持し、空の層は作らない", async () => {
    const { container } = render(
      <ChatMessage
        role="assistant"
        characterName="案内役"
        text={
          " \n<response><action>手を振る。</action>\n\n<inner> </inner><dialogue>「こんにちは」</dialogue></response> \t"
        }
      />,
    );
    await flushSettings();
    expect(
      [...container.querySelectorAll(".v2-message-layer")].map((el) => el.textContent).join(""),
      // 台詞の頭の改行だけは落とす。吹き出しの上に空行が出るため。
    ).toBe(" \n手を振る。「こんにちは」 \t");
    expect(screen.queryByRole("group", { name: "心の声" })).not.toBeInTheDocument();
  });

  it.each([`${"👩\u200d".repeat(40)}👩`, `👩${"🏽".repeat(40)}`])(
    "過長な結合列へ文字列を変えずに改行機会を入れ、標準絵文字は分けない: %s",
    (longEmoji) => {
      const standardEmoji = "👨‍👩‍👧‍👦👩🏽‍🚀👩🏻‍❤️‍💋‍👩🏽🏳️‍🌈";
      const { container, rerender } = render(
        <ChatMessage
          role="assistant"
          characterName="案内役"
          text={`<dialogue>${longEmoji}</dialogue>`}
        />,
      );
      expect(screen.getByRole("group", { name: "台詞" }).textContent).toBe(longEmoji);
      expect(container.querySelectorAll("wbr").length).toBeGreaterThan(0);
      rerender(<ChatMessage role="user" characterName="案内役" text={longEmoji} />);
      expect(screen.getByRole("group", { name: "あなたのメッセージ" }).textContent).toBe(longEmoji);
      expect(container.querySelectorAll("wbr").length).toBeGreaterThan(0);
      rerender(<ChatMessage role="assistant" characterName={longEmoji} text={standardEmoji} />);
      expect(container.querySelector(".v2-message-name")?.textContent).toBe(longEmoji);
      expect(screen.getByRole("group", { name: "台詞" }).querySelector("wbr")).toBeNull();
    },
  );

  it.each(["  合成の本文\n末尾  ", "<dialogue>  合成の本文\n末尾  </dialogue>"])(
    "本文のインデントと末尾空白を保持する: %s",
    (text) => {
      render(<ChatMessage role="assistant" characterName="案内役" text={text} />);
      expect(screen.getByRole("group", { name: "台詞" }).textContent).toBe("  合成の本文\n末尾  ");
    },
  );

  it("描写・台詞・心の声を繰り返しも含めて元の順番で表示する", async () => {
    const { container } = render(
      <ChatMessage
        role="assistant"
        characterName="サンプル案内役"
        text={
          "<response><scene>合成の公園</scene><action>ベンチへ歩く。</action>" +
          "<dialogue>「ここで休もう」</dialogue><inner>風が心地よい。</inner>" +
          "<action>地図を開く。</action><dialogue>「次は図書館へ」</dialogue></response>"
        }
      />,
    );

    expect(screen.getByRole("group", { name: "状況" })).toHaveTextContent("合成の公園");
    expect(await screen.findByRole("group", { name: "心の声" })).toHaveTextContent(
      "風が心地よい。",
    );
    expect(
      [...container.querySelectorAll(".v2-message-layer")].map((layer) => layer.textContent),
    ).toEqual([
      "合成の公園",
      "ベンチへ歩く。",
      "「ここで休もう」",
      "風が心地よい。",
      "地図を開く。",
      "「次は図書館へ」",
    ]);
    expect(container.textContent).not.toContain("<response>");
  });

  it("長台詞・改行・結合絵文字を省略せず保持する", () => {
    const text = `「${"ゆっくり地図を確かめよう。".repeat(80)}\n${"👩🏽‍🚀🌸🏳️‍🌈".repeat(40)}」`;
    render(
      <ChatMessage role="assistant" characterName="案内役" text={`<dialogue>${text}</dialogue>`} />,
    );

    expect(screen.getByRole("group", { name: "台詞" }).textContent).toBe(text);
  });

  it("ユーザーの入力は制御タグも含めてそのまま表示する", () => {
    const text = "<action>文字列です</action>\n🙂 <script>alert(1)</script>";
    const { container } = render(<ChatMessage role="user" characterName="案内役" text={text} />);

    expect(screen.getByRole("group", { name: "あなたのメッセージ" }).textContent).toBe(text);
    expect(container.querySelector("script")).toBeNull();
    expect(screen.queryByRole("group", { name: "描写" })).not.toBeInTheDocument();
  });

  it("タグなしの既存本文と未知のタグを欠落させず安全に表示する", () => {
    const text = '2 < 3。<img src="x" onerror="alert(1)">\n通常の本文。';
    const { container } = render(
      <ChatMessage role="assistant" characterName="案内役" text={text} />,
    );

    expect(screen.getByRole("group", { name: "台詞" }).textContent).toBe(text);
    expect(container.querySelector("img")).toBeNull();
  });

  it("途中のタグを出さず、未閉鎖の層も次の token へつなげる", async () => {
    const { rerender, container } = render(
      <ChatMessage role="assistant" characterName="案内役" streaming text="<respon" />,
    );
    expect(container.textContent).toBe("案内役");

    rerender(
      <ChatMessage
        role="assistant"
        characterName="案内役"
        streaming
        text="<response><action>地図を開く。</action><dia"
      />,
    );
    expect(screen.getByRole("group", { name: "描写" })).toHaveTextContent("地図を開く。");
    expect(container.textContent).not.toContain("<dia");

    rerender(
      <ChatMessage
        role="assistant"
        characterName="案内役"
        streaming
        text="<response><action>地図を開く。</action><dialogue>「行こう👩🏽‍🚀」</dialogue><inner>楽しみ"
      />,
    );
    expect(screen.getByRole("group", { name: "台詞" })).toHaveTextContent("「行こう👩🏽‍🚀」");
    expect((await screen.findAllByRole("group", { name: "心の声" })).at(-1)).toHaveTextContent(
      "楽しみ",
    );

    rerender(<ChatMessage role="assistant" characterName="案内役" text="未完の文字列 <dia" />);
    expect(screen.getByRole("group", { name: "台詞" }).textContent).toBe("未完の文字列 <dia");
  });

  it("空タグだけの層は作らず、構造化本文の前後も失わない", async () => {
    const { container } = render(
      <ChatMessage
        role="assistant"
        characterName="案内役"
        text="前置き<response><action> </action><inner></inner><narration>道はまっすぐ。</narration></response>後書き"
      />,
    );
    await flushSettings();
    expect(screen.queryByRole("group", { name: "描写" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "心の声" })).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "地の文" })).toHaveTextContent("道はまっすぐ。");
    expect(container.textContent).toBe("案内役前置き道はまっすぐ。後書き");
  });
});

describe("ChatMessage の心の声の開閉", () => {
  const text = "<dialogue>「こんにちは」</dialogue><inner>本当は緊張している</inner>";

  it("返事の心の声をボタンでたたみ、もう一度押すと開く", async () => {
    render(<ChatMessage role="assistant" characterName="案内役" text={text} />);
    const toggle = await screen.findByRole("button", { name: "心の声をたたむ" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("本当は緊張している")).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(screen.queryByText("本当は緊張している")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "心の声を開く" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByRole("group", { name: "台詞" })).toHaveTextContent("「こんにちは」");

    fireEvent.click(screen.getByRole("button", { name: "心の声を開く" }));
    expect(screen.getByText("本当は緊張している")).toBeInTheDocument();
  });

  it("心の声が2つある返事では、片方だけたたんでもう片方は開いたまま", async () => {
    render(
      <ChatMessage
        role="assistant"
        characterName="案内役"
        text="<inner>一つ目</inner><dialogue>間</dialogue><inner>二つ目</inner>"
      />,
    );
    fireEvent.click((await screen.findAllByRole("button", { name: "心の声をたたむ" }))[0]);
    expect(screen.queryByText("一つ目")).not.toBeInTheDocument();
    expect(screen.getByText("二つ目")).toBeInTheDocument();
  });

  it("心の声が無い返事と利用者の発言にはボタンを出さない", () => {
    const { rerender } = render(
      <ChatMessage
        role="assistant"
        characterName="案内役"
        text="<dialogue>こんにちは</dialogue>"
      />,
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    rerender(<ChatMessage role="user" characterName="案内役" text="こんにちは" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("設定の応答を保留している間は、心の声の本文が DOM に入らない", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );
    render(
      <ChatMessage
        role="assistant"
        characterName="案内役"
        text="<dialogue>「こんにちは」</dialogue><inner>漏れてはいけない心の声</inner>"
      />,
    );
    await flushSettings();
    expect(screen.queryByText("漏れてはいけない心の声")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "心の声" })).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "台詞" })).toBeInTheDocument();
  });

  it("読み取りに失敗した時も心の声を出さず、失敗を残さず次のマウントで読み直す", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) return Promise.reject(new Error("network down"));
        return Response.json({ safeMode: false });
      }),
    );
    const first = render(
      <ChatMessage
        role="assistant"
        characterName="案内役"
        text="<dialogue>「こんにちは」</dialogue><inner>失敗時も隠す心の声</inner>"
      />,
    );
    await flushSettings();
    expect(screen.queryByText("失敗時も隠す心の声")).not.toBeInTheDocument();
    first.unmount();

    // 失敗をキャッシュに残さないので、同じ fetch のまま次のマウントで読み直して出る。
    render(
      <ChatMessage
        role="assistant"
        characterName="案内役"
        text="<dialogue>「こんにちは」</dialogue><inner>失敗時も隠す心の声</inner>"
      />,
    );
    expect(await screen.findByText("失敗時も隠す心の声")).toBeInTheDocument();
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("セーフに切り替えると、もう出ている心の声も消え、戻すとまた出る", async () => {
    render(
      <ChatMessage
        role="assistant"
        characterName="案内役"
        text="<dialogue>「こんにちは」</dialogue><inner>切替で隠す心の声</inner>"
      />,
    );
    expect(await screen.findByText("切替で隠す心の声")).toBeInTheDocument();
    act(() => writeSafeModeCache(true));
    expect(screen.queryByText("切替で隠す心の声")).not.toBeInTheDocument();
    act(() => writeSafeModeCache(false));
    expect(screen.getByText("切替で隠す心の声")).toBeInTheDocument();
  });

  it("読み取りの途中でセーフに切り替えた時は、後から届いた古い答えで心の声を戻さない", async () => {
    let answer: (res: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      ),
    );
    render(
      <ChatMessage
        role="assistant"
        characterName="案内役"
        text="<dialogue>「こんにちは」</dialogue><inner>古い答えで戻さない心の声</inner>"
      />,
    );
    act(() => writeSafeModeCache(true));
    answer(Response.json({ safeMode: false }));
    await flushSettings();
    expect(screen.queryByText("古い答えで戻さない心の声")).not.toBeInTheDocument();
  });

  it("全体の入切がオフの時は、返事ごとの心の声の層も見えない（CSS の隠し条件が data-hide-inner に掛かる）", () => {
    const css = readFileSync(resolve(__dirname, "../style.css"), "utf8");
    expect(css).toContain('.v2-chat[data-hide-inner="true"] .v2-message-layer--inner');
  });
});

describe("返事の操作の置き場", () => {
  it("渡した操作は最後の台詞の吹き出しの中に置く", () => {
    render(
      <ChatMessage
        role="assistant"
        characterName="案内役"
        text="<dialogue>「一つ目」</dialogue><dialogue>「二つ目」</dialogue><action>手を振る。</action>"
        trailing={<button type="button">声</button>}
      />,
    );
    const [first, last] = screen.getAllByRole("group", { name: "台詞" });
    expect(last).toContainElement(screen.getByRole("button", { name: "声" }));
    expect(first).not.toContainElement(screen.getByRole("button", { name: "声" }));
  });
});
