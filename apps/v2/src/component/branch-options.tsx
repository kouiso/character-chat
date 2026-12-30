import { fetchBranchOptions } from "../lib/branch-options";
import { SuggestionChips, type SuggestionChipsProps } from "./suggestion-chips";

// #359: 「選択肢」スタイルの分かれ道。通常の発話候補とは生成する物が違うので、
// 取得口と文言だけを分けて同じチップの出し方に載せる。
export const BranchOptions = (props: SuggestionChipsProps) => (
  <SuggestionChips
    {...props}
    fetchItems={fetchBranchOptions}
    failureText="分かれ道を出せませんでした"
    closeLabel="分かれ道を閉じる"
    listLabel="分かれ道"
    persistenceKey="branch-options"
  />
);
