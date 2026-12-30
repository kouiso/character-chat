// 会話の名前と「ふたりの関係」の決まり。画面と API が同じ判定を使う。
import { jstDateKey } from "../server/jst-date";

export const CONVERSATION_TITLE_MAX = 200;
export const CONVERSATION_RELATION_MAX = 300;
export const UNTITLED_CONVERSATION = "無題の会話";

// 一覧は 1 行で出し、指示文では 1 項目なので、改行は空白 1 つに畳む。
export const toSingleLine = (value: string): string =>
  value.replace(/\r\n|[\r\n\u2028\u2029]/g, " ").trim();

// 一度も名付けていない会話（""）はキャラ名と始めた日。自分で空にして保存した会話は
// 「無題の会話」が保存されるので、ここには来ない。
export const conversationDisplayTitle = (
  title: string,
  characterName: string,
  createdAt: number,
): string => {
  if (title.trim() !== "") return title;
  const [, month, day] = jstDateKey(createdAt).split("-").map(Number);
  return `${characterName} ${month}月${day}日`;
};
