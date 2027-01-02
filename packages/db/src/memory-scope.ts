// 記憶の読み出し区切り（RIT-89）。v2_memory を読む全ての道が必ず通す条件をここに置く。
// 「漏れ」とは、別の利用者・別のキャラ（同名でも）・同じキャラの別会話・同じ会話の
// 眠った枝の記憶が、指示文・話しかけ・画面に出る事。読み手は memoryReadConditions を
// 自分の and(...) に足すか、selectScopedMemories から始める。
// 例外: おぼえた好みの人物像だけは、利用者の中で子をまたいで指示文に入る（板「どの子にも
// 同じ内容が伝わります」）。またいでよいのは userWideMemoryConditions と isAboutUserOnly の
// 両方を通る行だけ。おすすめの場面も子をまたぐが、利用者の画面にだけ出て指示文に入らんので、
// userWideMemoryConditions だけを掛ける。場面を指示文に足す時は isAboutUserOnly も要る。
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

// 利用者自身の事だとはっきり分かる行だけを通す。語が含まれるかで見ると「俺の会社で秘書として
// 働いてる」のような相手の話が漏れるので、行全体が短い自己紹介の形に合う時だけ通す。
// 入る語も一覧で閉じる。自由な語を許すと「恋人です」「職場は内緒」まで通るため。
// 一覧に無い自己紹介は写らないだけで、その子との会話の記憶には残る。
const SELF = "(?:私|わたし|あたし|ワタシ|僕|ぼく|ボク|俺|おれ|オレ|自分)";
const JOB =
  "(?:会社員|公務員|サラリーマン|自営業|フリーランス|フリーター|個人事業主|経営者|会社役員|" +
  "エンジニア|プログラマー|デザイナー|ライター|イラストレーター|漫画家|作家|カメラマン|" +
  "看護師|医者|医師|薬剤師|歯科医|介護士|保育士|美容師|理容師|調理師|料理人|シェフ|" +
  "教師|教員|講師|弁護士|税理士|会計士|警察官|消防士|自衛官|運転手|整備士|大工|農家|漁師|" +
  "営業職?|事務職?|経理|人事|総務|接客業?|販売員|店員|研究者|研究職|主婦|主夫|無職)";
const PLACE =
  "(?:(?:東京|大阪|京都|北海道|青森|岩手|宮城|秋田|山形|福島|茨城|栃木|群馬|埼玉|千葉|神奈川|" +
  "新潟|富山|石川|福井|山梨|長野|岐阜|静岡|愛知|三重|滋賀|兵庫|奈良|和歌山|鳥取|島根|岡山|" +
  "広島|山口|徳島|香川|愛媛|高知|福岡|佐賀|長崎|熊本|大分|宮崎|鹿児島|沖縄)[都府県市]?|" +
  "(?:札幌|仙台|さいたま|横浜|川崎|相模原|浜松|名古屋|堺|神戸|北九州|金沢|那覇)市?|" +
  "(?:新宿|渋谷|品川|世田谷)区?|池袋|梅田|難波|都内|都心|関東|関西|東北|九州|四国|海外)";
const HOBBY =
  "(?:読書|映画(?:鑑賞)?|音楽(?:鑑賞)?|ゲーム|アニメ|漫画|料理|旅行|散歩|釣り|登山|キャンプ|" +
  "写真|カメラ|筋トレ|ランニング|サイクリング|ドライブ|バイク|車|サッカー|野球|テニス|ゴルフ|" +
  "ギター|ピアノ|カラオケ|将棋|囲碁|麻雀|競馬|園芸|サウナ|温泉)";
const FOOD =
  "(?:コーヒー|珈琲|紅茶|緑茶|お茶|お酒|酒|ビール|ワイン|日本酒|焼酎|ウイスキー|" +
  "甘い(?:物|もの)|辛い(?:物|もの)|ラーメン|うどん|そば|カレー|寿司|焼肉|肉|魚|野菜|" +
  "チョコ(?:レート)?|ケーキ|アイス)";
const LIFE =
  "(?:一人暮らし|実家暮らし|早起き|朝型|夜型|朝[がは](?:弱い|早い|強い|苦手)|" +
  "夜[がは](?:弱い|遅い|強い|苦手)|残業が多い|夜勤が(?:ある|多い)|仕事が忙しい|在宅勤務)";
// 「ね」「よね」「んだって」は相手への確かめや又聞きにもなるので、終わり方には入れない
const SELF_INTRODUCTION = new RegExp(
  `^(?:${[
    `(?:${SELF}[はも]?[、\\s]*)?(?:${[
      JOB,
      LIFE,
      `${PLACE}(?:に住んで(?:い)?(?:る|ます)|在住|住み)`,
      `${FOOD}[がは](?:大好き|好き|大嫌い|嫌い|苦手)`,
      `${HOBBY}が趣味`,
    ].join("|")})`,
    // 「俺の」を許すのは、続く語が利用者の持ち物に決まるこの形だけ
    `(?:${SELF}[のは][、\\s]*)?(?:${[
      `(?:仕事|職業|本業)は${JOB}`,
      `(?:職場|会社|勤務先|勤め先|家|自宅|住まい|実家|地元|出身)は${PLACE}`,
      `趣味は${HOBBY}(?:[とや、・]${HOBBY})*`,
      `好きな(?:食べ物|飲み物)は${FOOD}`,
      `好物は${FOOD}`,
    ].join("|")})`,
  ].join("|")})(?:だ|です)?よ?[。！!]?$`,
);

// 形が合っても、相手や二人の話の語が混ざる行は通さん（上の一覧に語を足した時の歯止め）
const ABOUT_SOMEONE_ELSE = new RegExp(
  [
    "君|きみ|キミ|お前|おまえ|オマエ|あなた|アナタ|貴方|貴女|あんた|アンタ|てめえ|そなた|おぬし",
    "付き合|交際|恋人|彼|嫁|妻|(?<!主)夫|旦那|結婚|婚約|同棲|同居|合鍵|デート|キス|抱|添い寝",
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
  SELF_INTRODUCTION.test(content) &&
  !ABOUT_SOMEONE_ELSE.test(content) &&
  !characterNames.flatMap(nameParts).some((name) => name !== "" && content.includes(name));
