// 章の画面の頭に出す「第N章」と題。読み込み中と失敗の時は章を引けていないので、
// 章の行から移る時に持たせる。
export type ChapterHead = { number: number; storyTitle: string };

declare module "@tanstack/react-router" {
  interface HistoryState {
    chapterHead?: ChapterHead;
  }
}
