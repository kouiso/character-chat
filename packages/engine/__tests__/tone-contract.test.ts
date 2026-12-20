// 指示文（@v2/prompt）に書き並べた声の調子の語と、読む側の正（@v2/judge の TONES）の突き合わせ
// （RIT-212）。prompt は judge に頼れないので、2 つが同時に見える engine で確かめる。
import { TONES } from "@v2/judge";
import { composeSystemPrompt, emptyLedger, exemplarForPhase, TONE_FORMAT_LINE } from "@v2/prompt";

describe("声の調子のしるしの契約", () => {
  const system = composeSystemPrompt({
    sheet: "一人称: わたし",
    name: "鈴",
    ledger: emptyLedger(),
    phase: "conversation",
    targetChars: 200,
    exemplar: exemplarForPhase("conversation"),
  });

  it("指示文に TONES の 6 語が全部在る", () => {
    for (const tone of TONES) expect(system).toContain(tone);
  });

  it("形の 1 行が TONES の 6 語をこの順で並べる", () => {
    expect(TONE_FORMAT_LINE).toContain(TONES.join("・"));
  });

  it("指示文に <tone> の札の置き方が在る", () => {
    expect(system).toContain("<tone>…</tone>");
  });
});
