import { describe, expect, it } from "vitest";

import { boardLabels, boardTexts } from "./board";

const BOARDS =
  "TalkMenu Sizes MeetList MeetEmpty HomeEmpty HomeStates Profile TalkFirst TalkWaiting TalkMore TalkRewrite TalkError TalkImage ImageSettings TalkAlbum Viewer Scene SceneEdit Bookmarks Memory Voice TalkSettings CreateResult CharacterEdit Versions Stories StoryEdit ChapterEdit Clips ClipCreate Groups GroupTalk Album My LearnedPrefs History Settings Notifications Feed Diary CallSchedule Anniversary".split(
    " ",
  );

describe("板の読み取り", () => {
  it.each(BOARDS)("%s の全状態に文がある", (board) => {
    for (const label of boardLabels(board)) {
      expect(boardTexts(board, label).length, label).toBeGreaterThan(0);
    }
  });
  it("TalkError の 2 番目の状態", () => {
    expect(boardTexts("TalkError", "送り直している時")).toContain("送り直しています");
    expect(boardLabels("TalkError")).toHaveLength(11);
  });
});
