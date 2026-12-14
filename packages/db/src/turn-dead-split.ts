// 失敗ターンの切り分け。履歴の表示・次の番号・伏線の効き始めが別々の規則に
// ならんよう、turn-store と foreshadow-store で同じ純粋関数を使う。

export type StoredTurnRow = { turn: number; role: "user" | "assistant"; content: string };

// 最新側から読んだ窓の行を表示順へ戻す。件数は窓で頭打ちなので、
// この並べ替えは高々 limit 行で済む。
export const compareStoredTurnRows = (a: StoredTurnRow, b: StoredTurnRow): number => {
  if (a.turn !== b.turn) return a.turn - b.turn;
  if (a.role === b.role) return 0;
  return a.role === "user" ? -1 : 1;
};

// engine の persist は本文ゼロで終わった生成（締切で 1 字も来ん・全塊が判定で落ちた・空の返事）も
// 監視用に保存し、同時に error を流してターンを失敗させる。つまり「応答が空」は失敗の印になっとる。
// 保存済みとして返すと、利用者の送り直しが次の turn に積まれ、model が空の応答と同じ質問の重複を
// 読む。失敗ターンは履歴から外し、末尾のそれは次の saveTurn が同じ turn を置き換える。
export const isDeadTurn = (rows: { role: "user" | "assistant"; content: string }[]): boolean => {
  const assistants = rows.filter((row) => row.role === "assistant");
  return (
    rows.some((row) => row.role === "user") &&
    assistants.length > 0 &&
    assistants.every((row) => row.content.trim() === "")
  );
};

// 修正前の画面は失敗後に次の番号へ進んだので、失敗ターンが続けて残っとる会話がある。
// 途中の失敗ターンも履歴から外し、場面状態は最後に成功したターンのものを使う。
// 画面用の読込（readDisplayHistory）も同じ規則を通す。別の規則で数えると、画面に残った
// 失敗ターンが次の送信で黙って上書きされる。
export const splitDeadTurns = <Row extends StoredTurnRow>(rows: Row[]) => {
  const rowsByTurn = new Map<number, Row[]>();
  for (const row of rows) {
    rowsByTurn.set(row.turn, [...(rowsByTurn.get(row.turn) ?? []), row]);
  }
  const deadTurns = new Set(
    [...rowsByTurn].filter(([, turnRows]) => isDeadTurn(turnRows)).map(([turn]) => turn),
  );
  const liveTurns = [...rowsByTurn.keys()].filter((turn) => !deadTurns.has(turn));
  const maxTurn = Math.max(0, ...rowsByTurn.keys());
  return {
    live: rows.filter((row) => !deadTurns.has(row.turn)),
    lastLiveTurn: Math.max(0, ...liveTurns),
    // 末尾の失敗ターンは次の saveTurn が同じ番号で置き換える。
    nextTurn: deadTurns.has(maxTurn) ? maxTurn : maxTurn + 1,
  };
};
