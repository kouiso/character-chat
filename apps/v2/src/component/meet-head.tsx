// 出会うの頭（題と、1 人ずつ／一覧の切り替え）。読み込み中・読めない時も同じ頭を出す。
import { CardIcon, ListIcon } from "./meet-icon";

export type MeetMode = "deck" | "list";

// 1 人ずつは絵の上に載る札、一覧はタブの根の画面の題（板 Meet・MeetList）
const MeetTitle = ({ mode }: { mode: MeetMode }) =>
  mode === "deck" ? (
    <div className="v2-meet-plate">
      <span className="v2-meet-plate-title">出会う</span>
      <span className="v2-meet-plate-sub">今夜ひま？</span>
    </div>
  ) : (
    <div className="v2-meet-title">
      <h1>出会う</h1>
      <span className="v2-meet-plate-sub">今夜ひま？</span>
    </div>
  );

export const MeetHead = ({
  mode,
  onMode,
}: {
  mode: MeetMode;
  onMode: (mode: MeetMode) => void;
}) => (
  <>
    <MeetTitle mode={mode} />
    <div role="group" aria-label="見え方" className="v2-meet-toggle">
      <button
        type="button"
        aria-label="1 人ずつ見る"
        aria-pressed={mode === "deck"}
        onClick={() => onMode("deck")}
      >
        <CardIcon />
      </button>
      <button
        type="button"
        aria-label="一覧で見る"
        aria-pressed={mode === "list"}
        onClick={() => onMode("list")}
      >
        <ListIcon />
      </button>
    </div>
  </>
);
