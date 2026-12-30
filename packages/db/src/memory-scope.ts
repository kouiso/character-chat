// 記憶の読み出し区切り（RIT-89）。v2_memory を読む全ての道が必ず通す条件をここに置く。
// 「漏れ」とは、別の利用者・別のキャラ（同名でも）・同じキャラの別会話・同じ会話の
// 眠った枝の記憶が、指示文・話しかけ・画面に出る事。読み手は memoryReadConditions を
// 自分の and(...) に足すか、selectScopedMemories から始める。
// 例外: おぼえた好みの人物像だけは、利用者の中で子をまたいで指示文に入る（板「どの子にも
// 同じ内容が伝わります」）。同じ読み方をおすすめの場面も使うが、場面は利用者の画面にだけ出る。
// またいでよいのは userWideMemoryConditions と isAboutUserOnly の両方を通る行だけ。
import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";

import { v2ConversationTable, v2MemoryTable, v2MessageTable } from "./v2-schema";

import type { V2Db } from "./client";

// 区切りの設定（RIT-89 の読み手表）。
// - conversationId: 会話まで絞る読み手は必ず渡す。話しかけの記念日キュー（findRecallCue）
//   だけ未定義で会話をまたぐ（未決 1: 同じ利用者・同じキャラの中なので漏れに数えん）。
// - excludeSuperseded: 返事・話しかけの経路は true。記憶の画面は「新しい記憶に
//   置き換わった」と出すために false（RIT-86）。
// - activeBranchOnly: 固定の経路（loadPinnedMemories）だけ false（未決 3:
//   利用者が手で固定した物だから枝では絞らん）。
// - kinds: 指示文・話しかけに入るのは事実と好みだけ。summary は経路に出さん。
export type MemoryReadScope = {
  userId: string;
  characterId: string;
  conversationId?: string;
  excludeSuperseded: boolean;
  activeBranchOnly: boolean;
  kinds?: ("fact" | "preference")[];
};

// 利用者 id が空 = 呼び出し側の誤り。黙って全件を読ませない（RIT-89 失敗時の振る舞い）。
export class MemoryScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MemoryScopeError";
  }
}

// 枝の条件（FR-2）。抜き出した記憶は出どころの発言が眠っていたら（active = 0）読まん。
// 手で足した記憶も出どころ行を持つが、利用者がはっきり足した物は枝に関係なく残す
// （未決 2）ので、origin = 'manual' は眠った出どころを持っていても通す。
export const sourceOnActiveBranch: SQL = sql`(
  ${v2MemoryTable.origin} = 'manual'
  or not exists (
    select 1 from v2_memory_source s
    join v2_message m on m.id = s.source_message_id
    where s.memory_id = ${v2MemoryTable.id} and m.active = 0
  )
)`;

// 出どころの v2_message を join 済みの問い合わせ向けの同じ条件（FR-8 の exists 節など）。
// source は記憶 1 件につき 1 行なので、結んだ行の active がそのまま枝の生死になる。
export const joinedSourceOnActiveBranch: SQL | undefined = or(
  eq(v2MemoryTable.origin, "manual"),
  eq(v2MessageTable.active, 1),
);

// 読み手が必ず掛ける条件の束。v2_memory と v2_conversation の join を前提にする
// （記憶自身は所有者を持たんので、親の会話で利用者・キャラを照合する）。
// 論理削除（deleted_at）もここで除く — 消した記憶が出るのも漏れであり、
// 各読み手への書き写し忘れをここで防ぐ。
export const memoryReadConditions = (scope: MemoryReadScope): SQL | undefined => {
  if (!scope.userId) throw new MemoryScopeError("memoryReadScope の userId が空です");
  if (!scope.characterId) {
    throw new MemoryScopeError("memoryReadScope の characterId が空です");
  }
  return and(
    eq(v2ConversationTable.userId, scope.userId),
    eq(v2ConversationTable.characterId, scope.characterId),
    isNull(v2MemoryTable.deletedAt),
    scope.conversationId === undefined
      ? undefined
      : eq(v2MemoryTable.conversationId, scope.conversationId),
    scope.excludeSuperseded ? isNull(v2MemoryTable.supersededBy) : undefined,
    scope.activeBranchOnly ? sourceOnActiveBranch : undefined,
    scope.kinds === undefined ? undefined : inArray(v2MemoryTable.kind, scope.kinds),
  );
};

// join 済みの区切り select。区切りの本体（memoryReadConditions）はここで掛けるので、
// 読み手は固有の追加条件を第 3 引数に並べるだけでよい（drizzle の select は where を
// 一度しか掛けられんため）。行は { v2_memory, v2_conversation } の入れ子で返る —
// 全列を取るので、応答へ出す前に使う列だけへ絞るのは各読み手の仕事。
export const selectScopedMemories = (
  db: V2Db,
  scope: MemoryReadScope,
  conditions: (SQL | undefined)[] = [],
) =>
  db
    .select()
    .from(v2MemoryTable)
    .innerJoin(v2ConversationTable, eq(v2ConversationTable.id, v2MemoryTable.conversationId))
    .where(and(memoryReadConditions(scope), ...conditions));

// 子をまたぐ読み手の条件。利用者の区切り・論理削除・置き換わり・今の枝は外さん。
export const userWideMemoryConditions = (userId: string): SQL | undefined => {
  if (!userId) throw new MemoryScopeError("memoryReadScope の userId が空です");
  return and(
    eq(v2ConversationTable.userId, userId),
    isNull(v2MemoryTable.deletedAt),
    isNull(v2MemoryTable.supersededBy),
    sourceOnActiveBranch,
  );
};

// 利用者自身の事だとはっきり分かる行だけを通す。弾く語を並べる向きだと、その子との話が
// 言い回し次第で漏れるので、仕事・住まい・趣味・飲食・生活の時間の語がある行に限る。
const ABOUT_USER_TOPIC = new RegExp(
  [
    "仕事|会社|職場|勤め|勤務|働い|働く|職業|出社|通勤|残業|夜勤",
    "に住|住んで|住まい|実家|一人暮らし|引っ越",
    "趣味",
    "食べ物|飲み物|好物|コーヒー|珈琲|紅茶|緑茶|お茶|お酒|ビール|ワイン|日本酒|焼酎|ウイスキー",
    "甘い物|甘いもの|辛い物|辛いもの|ラーメン|うどん|カレー|寿司|焼肉|チョコ|ケーキ",
    "早起き|朝型|夜型|起床|就寝|朝が(?:弱|早|強|苦手)|夜が(?:弱|遅|強|苦手)|帰りが(?:遅|早)",
  ].join("|"),
);

// 上の語があっても、相手や二人の話が混ざる行は通さん
const ABOUT_SOMEONE_ELSE = new RegExp(
  [
    "君|きみ|キミ|お前|おまえ|オマエ|あなた|アナタ|貴方|貴女|あんた|アンタ|てめえ|そなた|おぬし",
    "付き合|交際|恋人|彼|嫁|妻|夫|旦那|結婚|婚約|同棲|同居|合鍵|デート|キス|抱|添い寝",
    "一緒|ふたり|二人|2人|２人|この子|あの子|その子|先輩|会い|会う|会っ|会え|迎え|泊ま|愛して",
    "くれ|もら|あげ|渡",
  ].join("|"),
);

// 区切りの無い名前は姓や名だけでも呼ぶ。部分を名前とみなすのは短い人名らしい物だけにする
// （公式の子の名前には文の形の物があり、その切れ端まで見ると何も写らん）。漢字・カタカナの
// 部分は 2 字以上ならどこでも、ひらがなは「朝倉ひなた」のように漢字の後ろの名だけ見る。
const PERSON_NAME_MAX_CHARS = 8;
const nameParts = (name: string): string[] =>
  name.split(/[\s・=＝]+/).flatMap((part) => {
    const chars = [...part];
    if (chars.length > PERSON_NAME_MAX_CHARS) return [part];
    const inner = chars
      .flatMap((_, start) =>
        chars.slice(start + 1).map((__, length) => chars.slice(start, start + length + 2).join("")),
      )
      .filter((piece) => !/[ぁ-ん]/.test(piece));
    const given = /^\p{Script=Han}+([ぁ-んー]{2,})$/u.exec(part)?.[1];
    return [part, ...inner, ...(given ? [given] : [])];
  });

export const isAboutUserOnly = (content: string, characterNames: readonly string[]): boolean =>
  ABOUT_USER_TOPIC.test(content) &&
  !ABOUT_SOMEONE_ELSE.test(content) &&
  !characterNames.flatMap(nameParts).some((name) => name !== "" && content.includes(name));
