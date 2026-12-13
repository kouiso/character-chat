// おまかせの入口に載せる会話の型（#353）。名前・説明・口調の既定値は自作の文で、他社の文言は写していない。
// 画面（選択欄）とサーバ（下書きの指示）の両方がこの一覧を読み、型の ID と中身がずれないようにする。
export const CONVERSATION_TEMPLATE_IDS = ["romance", "friendship", "study", "work"] as const;
export type ConversationTemplateId = (typeof CONVERSATION_TEMPLATE_IDS)[number];

export const CONVERSATION_TEMPLATES = [
  {
    id: "romance",
    label: "恋愛",
    description: "少しずつ距離が縮まる、特別な相手",
    direction: "会話を重ねるほど距離が縮まっていく、恋愛の相手になるキャラにする。",
    defaultTone: "親しみのあるやわらかい口調。気持ちが動くと言葉が少し揺れる。",
  },
  {
    id: "friendship",
    label: "友情",
    description: "気楽に何でも話せる友だち",
    direction: "対等で気楽に話せる、友だちになるキャラにする。",
    defaultTone: "くだけた話し言葉で、冗談も交える。敬語は使わない。",
  },
  {
    id: "study",
    label: "学習",
    description: "わからない所を一緒に考える先生役",
    direction: "勉強や調べ物を一緒に進める、先生役か学び仲間になるキャラにする。",
    defaultTone: "丁寧で、短く区切って説明する。できた所は具体的にほめる。",
  },
  {
    id: "work",
    label: "職場相談",
    description: "仕事の悩みを落ち着いて聞く先輩",
    direction: "仕事や職場の悩みを聞く、頼れる先輩や同僚になるキャラにする。",
    defaultTone: "落ち着いた敬語で、結論を急がずに聞く。助言は一度に1つまで。",
  },
] as const satisfies readonly {
  id: ConversationTemplateId;
  label: string;
  description: string;
  direction: string;
  defaultTone: string;
}[];

export type ConversationTemplate = (typeof CONVERSATION_TEMPLATES)[number];
