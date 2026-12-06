import type { ReactNode } from "react";

import hinataFace from "../assets/design/hinata-face.jpg";
import hinataImage from "../assets/design/hinata.jpg";
import sakuraFace from "../assets/design/sakura-face.jpg";
import suzuImage from "../assets/design/suzu.jpg";
import "./design-kit-screen.css";

type IconProps = { children: ReactNode; strong?: boolean };

const Icon = ({ children, strong }: IconProps) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strong ? "var(--icon-stroke-strong)" : "var(--icon-stroke)"}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

const Back = () => (
  <Icon strong>
    <path d="M15 5l-7 7 7 7" />
  </Icon>
);
const Next = () => (
  <Icon strong>
    <path d="M5 12h14" />
    <path d="M13 6l6 6-6 6" />
  </Icon>
);
const Plus = () => (
  <Icon strong>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </Icon>
);
const Close = () => (
  <Icon strong>
    <path d="M6 6l12 12" />
    <path d="M18 6L6 18" />
  </Icon>
);
const Check = () => (
  <Icon strong>
    <path d="M5 12l5 5L20 7" />
  </Icon>
);
const More = () => (
  <Icon strong>
    <path d="M5 12h.5" />
    <path d="M12 12h.5" />
    <path d="M19 12h.5" />
  </Icon>
);
const Retry = () => (
  <Icon strong>
    <path d="M20 11a8 8 0 1 0-2.3 6.3" />
    <path d="M20 5v6h-6" />
  </Icon>
);
const Trash = () => (
  <Icon>
    <path d="M5 7h14" />
    <path d="M9 7V5h6v2" />
    <path d="M8 7l1 13h6l1-13" />
  </Icon>
);
const Bookmark = () => (
  <Icon>
    <path d="M7 4h10v16l-5-3.5L7 20z" />
  </Icon>
);
const ImageIcon = () => (
  <Icon>
    <rect x="4" y="5" width="16" height="14" rx="2" />
    <path d="M4 15l4-4 4 4 3-3 5 5" />
    <circle cx="9" cy="9" r="1" />
  </Icon>
);
const Phone = () => (
  <Icon>
    <path d="M6 4h4l1.5 5-2 1.5a12 12 0 0 0 4 4L15 13l5 1.5v4a2 2 0 0 1-2 2A16 16 0 0 1 4 6a2 2 0 0 1 2-2z" />
  </Icon>
);
const Alert = () => (
  <Icon>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5v5.5" />
    <path d="M12 16v.5" />
  </Icon>
);
const Lamp = () => (
  <Icon>
    <path d="M9 17h6" />
    <path d="M10 20h4" />
    <path d="M8.5 14a6 6 0 1 1 7 0c-.6.5-1 1.2-1 2v1h-5v-1c0-.8-.4-1.5-1-2z" />
  </Icon>
);
const HomeIcon = () => (
  <Icon>
    <path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1v-8z" />
  </Icon>
);
const MeetIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M15.5 8.5l-2 5-5 2 2-5 5-2z" />
  </Icon>
);
const WriteIcon = () => (
  <Icon>
    <path d="M4 20l1-4L16 5l3 3L8 19l-4 1z" />
    <path d="M14 7l3 3" />
  </Icon>
);
const AlbumIcon = () => (
  <Icon>
    <rect x="3.5" y="7" width="14" height="12" rx="2.5" />
    <path d="M7 7V5.5A1.5 1.5 0 0 1 8.5 4H19a1.5 1.5 0 0 1 1.5 1.5V14a1.5 1.5 0 0 1-1.5 1.5h-1.5" />
  </Icon>
);
const MyIcon = () => (
  <Icon>
    <circle cx="12" cy="8.5" r="3.5" />
    <path d="M5 20a7 7 0 0 1 14 0" />
  </Icon>
);

type SectionProps = { title: string; children: ReactNode; className?: string };

const Section = ({ title, children, className = "" }: SectionProps) => (
  <section className={`kit-section ${className}`}>
    <h2>{title}</h2>
    <div className="kit-section-body">{children}</div>
  </section>
);

const TokenSwatch = ({
  name,
  text,
  className,
}: {
  name: string;
  text: string;
  className: string;
}) => (
  <div className="kit-token-row">
    <span className={`kit-token-swatch ${className}`} />
    <div>
      <strong>{name}</strong>
      <small>{text}</small>
    </div>
  </div>
);

const ColorAndType = () => (
  <Section title="色・面の階層・文字">
    <div className="kit-token-list">
      <TokenSwatch
        name="文字 主 #FBF6F1"
        text="地 16.7 / 面 13.4 / 押せる面 12.5"
        className="swatch-text"
      />
      <TokenSwatch
        name="文字 副 #DCD3CE"
        text="地 12.2 / 面 9.8 / 押せる面 9.1"
        className="swatch-sub"
      />
      <TokenSwatch
        name="ピーチ #FFC9AC"
        text="文字と差し色。文字で使う時は 12.1"
        className="swatch-peach"
      />
      <TokenSwatch
        name="消す・エラー #DBA199"
        text="地 8.2 / 面 6.6 / 押せる面 6.1"
        className="swatch-danger"
      />
      <TokenSwatch
        name="灯 #F5D58C"
        text="居る印の点だけ（文字にしない）"
        className="swatch-lamp"
      />
      <TokenSwatch
        name="面 #212941→#1D253B"
        text="吹き出し・一覧の札（階層 1）"
        className="swatch-surface"
      />
      <TokenSwatch
        name="押せる面 #262E49→#212943"
        text="面のボタン・丸薬"
        className="swatch-press"
      />
      <TokenSwatch
        name="自分の面 #3C2428→#352024"
        text="自分の吹き出し。主 13.3"
        className="swatch-own"
      />
      <TokenSwatch
        name="絵の上の札 #0F1528"
        text="絵の上・知らせ（階層 2）。主 16.9"
        className="swatch-plate"
      />
      <TokenSwatch
        name="下の帯 #1C171F"
        text="タブ・入力・シート。主 16.4"
        className="swatch-bar"
      />
      <TokenSwatch
        name="窪み #0B0F1A＋枠 #8C8497"
        text="入力欄。主 17.8、枠は地に 5.0"
        className="swatch-well"
      />
    </div>
    <div className="kit-type-sample">
      <div className="kit-display">霜月 鈴</div>
      <div className="kit-screen-title">タブの根の画面の題 22 / 30・700</div>
      <div className="kit-title">題・主ボタン 16 / 24・700</div>
      <div className="kit-body">本文とセリフ 16 / 28・500</div>
      <div className="kit-row-text">ボタン・行の名前 15 / 20・700</div>
      <div className="kit-note">ひとこと・日時・補足 13 / 20・500</div>
      <div className="kit-tab-text">タブのラベル 12 / 16・500</div>
    </div>
  </Section>
);

const ScreenGround = () => (
  <Section title="画面の地">
    <div className="kit-ground-sample">
      <span>地は朝焼けのグラデーション。上の面ほど灯に近く、下の帯はいちばん暗い。</span>
    </div>
  </Section>
);

const ImageHero = () => (
  <Section title="絵の頭（絵がシートへ溶ける）">
    <div className="kit-hero">
      <img src={suzuImage} alt="霜月鈴の見本画像" />
      <div className="kit-hero-edge" />
    </div>
  </Section>
);

const ImagePlateAndHeaders = () => (
  <>
    <Section title="絵の上の札（戻る・題・図像）">
      <div className="kit-image-plate">
        <img src={hinataImage} alt="雛田の見本画像" />
        <div className="kit-floating-top">
          <span className="kit-round-icon">
            <Back />
          </span>
          <span className="kit-plate-name">
            <i />
            霜月 鈴
          </span>
          <span className="kit-round-icon">
            <Phone />
          </span>
          <span className="kit-round-icon">
            <More />
          </span>
        </div>
        <div className="kit-floating-bottom">出会う 今夜は？</div>
      </div>
    </Section>
    <Section title="ふつうの頭（絵のない画面）">
      <div className="kit-plain-header">
        <span className="kit-round-icon">
          <Back />
        </span>
        <strong>霜月 鈴との設定</strong>
        <button type="button">保存</button>
      </div>
    </Section>
  </>
);

const Buttons = () => (
  <>
    <Section title="ボタン：塗り（主）">
      <button type="button" className="kit-btn-fill">
        ゆうべのつづき <Next />
      </button>
    </Section>
    <Section title="ボタン：面（副）">
      <div className="kit-inline-row">
        <button type="button" className="kit-btn-surface">
          <Bookmark />
          とっておく
        </button>
        <button type="button" className="kit-btn-surface">
          <Retry />
          もう一度
        </button>
      </div>
    </Section>
    <Section title="ボタン：文字だけ（静か）">
      <div className="kit-inline-row kit-quiet-row">
        <button type="button">
          <Close />
          飛ばす
        </button>
        <button type="button">履歴</button>
        <button type="button">やめる</button>
      </div>
    </Section>
    <Section title="ボタン：消す">
      <div className="kit-inline-row">
        <button type="button" className="kit-btn-delete">
          <Trash />
          削除する
        </button>
        <button type="button" className="kit-btn-delete quiet">
          <Trash />
          会話を削除
        </button>
      </div>
    </Section>
    <Section title="図像のボタン">
      <div className="kit-icon-button-row">
        <button type="button" aria-label="足す">
          <Plus />
        </button>
        <button type="button" aria-label="上へ">
          <Back />
        </button>
        <button type="button" aria-label="四角">
          <span className="kit-stop" />
        </button>
        <button type="button" aria-label="閉じる" className="active">
          <Close />
        </button>
        <button type="button" aria-label="その他">
          <More />
        </button>
        <button type="button" aria-label="消す">
          <Close />
        </button>
      </div>
    </Section>
  </>
);

const ChipsAndFaces = () => (
  <>
    <Section title="札：押せない（しるし）">
      <div className="kit-chip-row">
        <span>＃ 初対面</span>
        <span>＃ 甘々</span>
        <span className="sub">別の流れ</span>
        <span className="lamp">● 起きてる</span>
      </div>
    </Section>
    <Section title="札：選べる（絞り込み）">
      <div className="kit-chip-row selectable">
        <span className="selected">
          <Check />
          職場
        </span>
        <span>再会</span>
        <span className="sub">初対面</span>
      </div>
    </Section>
    <Section title="顔（写真）と頭文字の札">
      <div className="kit-avatar-row">
        <img src={hinataFace} alt="雛田" />
        <img src={sakuraFace} alt="さくら" />
        <span className="initial i1">澪</span>
        <span className="initial i2">紬</span>
        <span className="initial i3">玲</span>
        <span className="initial i4">夜</span>
      </div>
    </Section>
  </>
);

const RowsAndBubbles = () => (
  <>
    <Section title="節の見出し（右に行き先）">
      <div className="kit-section-heading">
        <strong>つづきから</strong>
        <span>履歴 ›</span>
      </div>
    </Section>
    <Section title="一覧の行（顔＋名前＋ひとこと＋日時）">
      <div className="kit-list-card">
        <div className="kit-list-row">
          <img src={sakuraFace} alt="さくら" />
          <div>
            <strong>さくら</strong>
            <small>「また、あのカフェで」</small>
          </div>
          <time>火曜</time>
        </div>
        <div className="kit-list-row">
          <span className="initial i1">澪</span>
          <div>
            <strong>霧島 澪</strong>
            <small>「閉店の札はもう出したから」</small>
          </div>
          <time>10月23日</time>
        </div>
      </div>
    </Section>
    <Section title="吹き出し（自分・相手・地の文・心の声）">
      <div className="kit-chat-sample">
        <div className="bubble own">ただいま。少しだけ、話を聞いて。</div>
        <div className="bubble narration">鈴はペンを置き、ソファの端を空けた。</div>
        <div className="bubble other">「ん。…座れば。コーヒー、ぬるいけど」</div>
        <div className="bubble heart">
          <small>心の声</small>来てくれて、ほっとした。
        </div>
      </div>
    </Section>
  </>
);

const TalkParts = () => (
  <>
    <Section title="返事の操作の 1 行">
      <div className="kit-reply-actions">
        <button type="button">‹ 別の返事 2/3 ›</button>
        <button type="button">
          <Retry />
          再生成
        </button>
        <button type="button" aria-label="その他">
          <More />
        </button>
      </div>
    </Section>
    <Section title="場面と雰囲気の丸薬">
      <div className="kit-chip-row">
        <span className="scene">金曜の夜・鈴の部屋</span>
        <span className="mood">● 親しい</span>
      </div>
    </Section>
    <Section title="返事の候補の 1 行と入力（＋つき）">
      <div className="kit-chat-input">
        <div className="kit-chip-row suggestions">
          <span>隣に座る</span>
          <span>ぐちを言う</span>
          <span>もらうよ</span>
        </div>
        <div className="kit-chat-input-row">
          <button type="button" aria-label="足す">
            <Plus />
          </button>
          <span className="kit-chat-field">なに話す？</span>
          <button type="button" aria-label="送る">
            <Next />
          </button>
        </div>
      </div>
    </Section>
    <Section title="トレー（「＋」をひらいた時）のまとまり">
      <div className="kit-tray">
        <div className="kit-inline-row">
          <button type="button">
            <ImageIcon />
            画像をもらう
          </button>
          <button type="button">
            <Phone />
            電話する
          </button>
        </div>
        <dl>
          <div>
            <dt>雰囲気</dt>
            <dd>親しい</dd>
          </div>
          <div>
            <dt>心の声</dt>
            <dd>オフ</dd>
          </div>
          <div>
            <dt>返事の候補</dt>
            <dd>オン</dd>
          </div>
        </dl>
      </div>
    </Section>
    <Section title="画像の札と並び">
      <div className="kit-image-grid">
        <img src={suzuImage} alt="霜月鈴" />
        <img src={hinataImage} alt="雛田" />
        <img src={sakuraFace} alt="さくら" />
      </div>
    </Section>
  </>
);

const FormParts = () => (
  <>
    <Section title="入力欄（見出し・欄・補足・エラー）">
      <label className="kit-field">
        <span>名前</span>
        <input value="霜月 鈴" readOnly />
      </label>
      <p className="kit-note">一覧とトークの上に出ます。</p>
      <label className="kit-field error">
        <span>会話の名前</span>
        <input value="例：金曜の夜" readOnly />
        <small>ⓘ 名前を入れてください。</small>
      </label>
    </Section>
    <Section title="長い入力欄">
      <label className="kit-field">
        <span>秘めた面</span>
        <textarea value="二人きりになると、先に袖をつかむ。" readOnly />
      </label>
      <div className="kit-count">17 / 2,000</div>
    </Section>
    <Section title="設定の札（選ぶ行・切り替えの行）">
      <div className="kit-settings-card">
        <div className="setting-row">
          <span>返事の長さ</span>
          <strong>ふつう ›</strong>
        </div>
        <div className="setting-row">
          <span>通知の文を隠す</span>
          <i className="switch on" />
        </div>
        <div className="setting-row">
          <span>心の声を表示</span>
          <i className="switch" />
        </div>
      </div>
    </Section>
    <Section title="つまみ（値つき）と増減">
      <div className="kit-slider-block">
        <div className="setting-row">
          <span>話す速さ</span>
          <strong>ふつう</strong>
        </div>
        <div className="slider">
          <i />
        </div>
        <div className="slider-labels">
          <span>ゆっくり</span>
          <span>はやい</span>
        </div>
      </div>
      <div className="setting-row stepper">
        <span>一度に描く枚数</span>
        <strong>−　2　＋</strong>
      </div>
    </Section>
    <Section title="切り替え（2〜4択）">
      <div className="kit-segmented">
        <span>たっぷり</span>
        <span className="selected">ふつう</span>
        <span>短め</span>
      </div>
    </Section>
  </>
);

const SheetsAndStates = () => (
  <>
    <Section title="下からのシート（つまみ・題・閉じる）">
      <div className="kit-sheet">
        <i className="grabber" />
        <header>
          <strong>雰囲気</strong>
          <Close />
        </header>
        <div className="sheet-row">ふだん</div>
        <div className="sheet-row selected">
          親しい
          <Check />
        </div>
        <div className="sheet-row">深まる</div>
        <p>次の返事から、この雰囲気で進めます。</p>
      </div>
    </Section>
    <Section title="確かめのシート（ふつう）">
      <div className="kit-sheet confirm">
        <i className="grabber" />
        <p>
          返事を再生成します。よろしいですか？
          <br />
          いまの返事は「別の返事」に残ります。
        </p>
        <button type="button" className="quiet">
          流れを分けて再生成 ›
        </button>
        <div className="confirm-actions">
          <button type="button">やめる</button>
          <button type="button" className="fill">
            このまま再生成
          </button>
        </div>
      </div>
    </Section>
    <Section title="確かめのシート（消す時）">
      <div className="kit-sheet delete">
        <strong>この会話を削除しますか？</strong>
        <p>やり取りと、この会話の記憶・アルバムが消えます。元に戻せません。</p>
        <div className="confirm-actions">
          <button type="button">やめる</button>
          <button type="button" className="danger">
            <Trash />
            削除する
          </button>
        </div>
      </div>
    </Section>
    <Section title="知らせ（元に戻す つき）">
      <div className="kit-toast">
        <span>ひなたをとっておきました</span>
        <button type="button">元に戻す</button>
      </div>
    </Section>
    <Section title="空の時">
      <div className="kit-empty">
        <span className="badge">
          <Lamp />
        </span>
        <strong>まだ、とっておいた子はいません</strong>
        <p>出会うで気になった子を、とっておけます。</p>
        <button type="button">出会うへ</button>
      </div>
    </Section>
    <Section title="読み込み中（骨組み）">
      <div className="kit-skeleton-card">
        <div className="skel-row">
          <i className="circle" />
          <i className="line w80" />
        </div>
        <div className="skel-row">
          <i className="circle" />
          <i className="line w60" />
        </div>
      </div>
    </Section>
    <Section title="うまくいかなかった時">
      <div className="kit-error">
        <Alert />
        <strong>返事をつくれませんでした。</strong>
        <button type="button">
          <Retry />
          もう一度
        </button>
      </div>
    </Section>
  </>
);

const WaitingAndTabs = () => (
  <>
    <Section title="待っている時のしるし">
      <div className="kit-wait-dots">
        <i />
        <i />
        <i />
      </div>
      <div className="kit-progress-card">
        <div className="setting-row">
          <span>まだ描いています</span>
          <button type="button">止める</button>
        </div>
        <div className="progress">
          <i />
        </div>
        <p>このまま待てます。</p>
      </div>
    </Section>
    <Section title="下のタブ（5 つ）">
      <nav className="kit-tabbar" aria-label="見本のタブ">
        <span className="active">
          <HomeIcon />
          ホーム
        </span>
        <span>
          <MeetIcon />
          出会う
        </span>
        <span>
          <WriteIcon />
          つくる
        </span>
        <span>
          <AlbumIcon />
          アルバム
        </span>
        <span>
          <MyIcon />
          マイ
        </span>
      </nav>
    </Section>
    <Section title="状態の区切り（板に状態を積む時）">
      <div className="kit-state-separator">返事の「もっと」を開いた時</div>
      <p className="kit-note">この帯は板の中だけの物で、アプリには作らない。</p>
    </Section>
  </>
);

export const DesignKitScreen = () => (
  <main className="design-kit-screen">
    <header className="kit-page-header">
      <h1>燈 v2 部品集（Kit）</h1>
      <p>色・文字・部品は design-token.css の変数だけで描く見本帳です。</p>
    </header>
    <div className="kit-columns">
      <div className="kit-column">
        <ColorAndType />
        <ScreenGround />
        <ImageHero />
        <ImagePlateAndHeaders />
        <Buttons />
        <ChipsAndFaces />
      </div>
      <div className="kit-column">
        <RowsAndBubbles />
        <TalkParts />
      </div>
      <div className="kit-column">
        <FormParts />
        <SheetsAndStates />
        <WaitingAndTabs />
      </div>
    </div>
  </main>
);
