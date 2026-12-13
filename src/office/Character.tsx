/**
 * 캐릭터 스프라이트 (SVG 도형).
 *
 * 굵은 잉크 외곽선 + 단색 면으로 그린 뭉툭한 사원 캐릭터. 사무실 로직과 분리돼 있어 이 파일만 바꾸면 된다.
 * 원점(0,0)은 발 위치, 머리 꼭대기는 약 -48. 위치 이동은 바깥 <g>의 transform으로 사무실 엔진이 직접 갱신한다.
 */

export type Pose = "stand" | "walk" | "sit" | "type";
export type BubbleKind = "question" | "error" | "done" | "wait" | null;

export const AVATARS = ["a", "b", "c", "d", "e", "f"] as const;
export const AVATAR_LABEL: Record<string, string> = {
  a: "짧은 머리",
  b: "긴 머리",
  c: "모자",
  d: "안경",
  e: "묶은 머리",
  f: "헤드폰",
};

const INK = "#1d1b22";
const SKIN = "#f6cfa8";
const PANTS = "#3d3f4d";
const SHOE = "#24232a";
const GEAR = "#2a2a30";
const HAIR: Record<string, string> = {
  a: "#2b2220",
  b: "#4a2f22",
  c: "#2b2220",
  d: "#3a2a1f",
  e: "#7a3b22",
  f: "#1f1d24",
};

/** 외곽선 공통 속성 (얼굴 세부는 선 없이) */
const OUTLINE = { stroke: INK, strokeWidth: 1.3, strokeLinejoin: "round" as const, strokeLinecap: "round" as const };

interface Props {
  color: string;
  avatar: string;
  pose?: Pose;
  bubble?: BubbleKind;
  badge?: string | null;
}

/** 앞머리·짧은 머리 공통 모양 */
const FRINGE = "M-10.8,-34 C-11.6,-44 -5,-48.2 1,-47.6 C7,-47 11.6,-43 10.8,-34 C9.2,-38.4 6,-40.6 2,-40.2 C-2,-42.2 -7.4,-40.2 -10.8,-34 Z";

/** 머리 뒤에 그리는 부분 (긴 머리 뒷머리, 묶은 머리 똥머리) */
function HairBack({ avatar }: { avatar: string }) {
  const fill = HAIR[avatar] ?? HAIR.a;
  if (avatar === "b")
    return <path d="M-11.6,-36 C-12.4,-48 12.4,-48 11.6,-36 L12.6,-21.5 Q8.6,-19.6 7.2,-23.6 L-7.2,-23.6 Q-8.6,-19.6 -12.6,-21.5 Z" fill={fill} {...OUTLINE} />;
  if (avatar === "e") return <circle cx="2" cy="-48" r="4.6" fill={fill} {...OUTLINE} />;
  return null;
}

/** 머리 위에 그리는 부분 (앞머리·모자·안경·헤드폰) */
function HairFront({ avatar, color }: { avatar: string; color: string }) {
  const fill = HAIR[avatar] ?? HAIR.a;
  switch (avatar) {
    case "b":
      return <path d="M-10.6,-35 C-10.2,-44.4 -3,-47.2 1,-47 C7,-46.6 11,-42 10.6,-35 C8,-39.6 4,-41.2 0,-40.6 C-4,-41.2 -8,-39.6 -10.6,-35 Z" fill={fill} {...OUTLINE} />;
    case "c":
      return (
        <g {...OUTLINE}>
          <path d="M-10.6,-33.5 L-10.8,-37 L-8,-37 Z M10.6,-33.5 L10.8,-37 L8,-37 Z" fill={fill} />
          <path d="M-11,-36.4 C-11,-49 11,-49 11,-36.4 Z" fill={color} />
          <path d="M-1,-37.4 L14.6,-37.4 Q16.4,-35.6 14.2,-34.8 L-1,-35.6 Z" fill={color} />
          <circle cx="0" cy="-45.6" r="1.4" fill={INK} stroke="none" />
        </g>
      );
    case "d":
      return (
        <g>
          <path d={FRINGE} fill={fill} {...OUTLINE} />
          <g stroke={INK} strokeWidth="1.2" fill="rgba(255,255,255,0.28)">
            <circle cx="-4" cy="-33.8" r="3.3" />
            <circle cx="4" cy="-33.8" r="3.3" />
            <path d="M-0.7,-34 L0.7,-34" fill="none" />
          </g>
        </g>
      );
    case "e":
      return <path d="M-10.6,-34.6 C-10.6,-44.6 -4,-47.4 0,-47.2 C5,-47.2 10.8,-44 10.6,-34.6 C7,-40 3,-41.4 -1,-41 C-5,-40.6 -8.6,-38.6 -10.6,-34.6 Z" fill={fill} {...OUTLINE} />;
    case "f":
      return (
        <g>
          <path d={FRINGE} fill={fill} {...OUTLINE} />
          <path d="M-11.8,-34 C-12.4,-51.4 12.4,-51.4 11.8,-34" stroke={GEAR} strokeWidth="2.6" fill="none" strokeLinecap="round" />
          <g fill={GEAR} {...OUTLINE}>
            <rect x="-14.6" y="-38.6" width="5.4" height="9" rx="2.4" />
            <rect x="9.2" y="-38.6" width="5.4" height="9" rx="2.4" />
          </g>
        </g>
      );
    default:
      return <path d={FRINGE} fill={fill} {...OUTLINE} />;
  }
}

function Face() {
  return (
    <g>
      {/* 눈썹 */}
      <path d="M-5.6,-38.6 Q-3.8,-39.6 -2.2,-38.8 M2.2,-38.8 Q3.8,-39.6 5.6,-38.6" stroke={INK} strokeWidth="0.9" fill="none" strokeLinecap="round" />
      {/* 눈 + 반짝임 */}
      <ellipse cx="-3.9" cy="-34" rx="1.35" ry="1.75" fill={INK} />
      <ellipse cx="3.9" cy="-34" rx="1.35" ry="1.75" fill={INK} />
      <circle cx="-3.4" cy="-34.7" r="0.48" fill="#fff" />
      <circle cx="4.4" cy="-34.7" r="0.48" fill="#fff" />
      {/* 볼터치 */}
      <ellipse cx="-6.4" cy="-30.6" rx="1.9" ry="1.05" fill="#f38b7f" opacity="0.55" />
      <ellipse cx="6.4" cy="-30.6" rx="1.9" ry="1.05" fill="#f38b7f" opacity="0.55" />
      {/* 입 */}
      <path d="M-1.7,-29.8 Q0,-28.2 1.7,-29.8" stroke={INK} strokeWidth="1" fill="none" strokeLinecap="round" />
    </g>
  );
}

/** 상태 말풍선. 캐릭터 좌우 반전의 영향을 받지 않게 따로 그린다. */
export function CharacterBubble({ kind }: { kind: BubbleKind }) {
  if (!kind) return null;
  const spec = {
    question: { fill: "#ffc83d", ink: INK, text: "?" },
    error: { fill: "#ff5a4e", ink: "#fff", text: "!" },
    done: { fill: "#2fbf71", ink: "#fff", text: "✓" },
    wait: { fill: "#e4e2dc", ink: INK, text: "…" },
  }[kind];
  return (
    <g className={`bubble bubble-${kind}`} transform="translate(13,-60)">
      <g stroke={INK} strokeWidth="1.4" strokeLinejoin="round">
        <path d="M-9.5,-11 H9.5 Q12,-11 12,-8.5 V2.5 Q12,5 9.5,5 H1.5 L-5,10.5 L-3.5,5 H-9.5 Q-12,5 -12,2.5 V-8.5 Q-12,-11 -9.5,-11 Z" fill={spec.fill} />
      </g>
      <text x="0" y="1.4" textAnchor="middle" fontSize="11.5" fontWeight="900" fill={spec.ink}>
        {spec.text}
      </text>
    </g>
  );
}

export function Character({ color, avatar, pose = "stand", bubble = null, badge = null }: Props) {
  // bubble을 넘기면 함께 그린다 (미리보기 등 반전 없는 곳에서 사용)
  const seated = pose === "sit" || pose === "type";
  return (
    <g className={`char pose-${pose}`}>
      <ellipse cx="0" cy="1" rx="12" ry="3" fill="rgba(0,0,0,0.16)" />
      <g className="char-body">
        {/* 다리 + 신발 */}
        {seated ? (
          <g {...OUTLINE}>
            <rect x="-9" y="-10" width="18" height="7" rx="3" fill={PANTS} />
            <rect x="-9.4" y="-4.4" width="7.6" height="4" rx="2" fill={SHOE} />
            <rect x="1.8" y="-4.4" width="7.6" height="4" rx="2" fill={SHOE} />
          </g>
        ) : (
          <g {...OUTLINE}>
            <g className="leg leg-l">
              <rect x="-7" y="-13" width="5.6" height="11" rx="2.4" fill={PANTS} />
              <rect x="-8.6" y="-4" width="7.6" height="4" rx="2" fill={SHOE} />
            </g>
            <g className="leg leg-r">
              <rect x="1.4" y="-13" width="5.6" height="11" rx="2.4" fill={PANTS} />
              <rect x="1" y="-4" width="7.6" height="4" rx="2" fill={SHOE} />
            </g>
          </g>
        )}
        {/* 팔 (타이핑 시 위아래로) */}
        <g className="arms" {...OUTLINE}>
          <rect x="-14.2" y="-24" width="5.4" height="11.5" rx="2.7" fill={color} />
          <rect x="8.8" y="-24" width="5.4" height="11.5" rx="2.7" fill={color} />
          <circle cx="-11.5" cy="-12.2" r="2.4" fill={SKIN} />
          <circle cx="11.5" cy="-12.2" r="2.4" fill={SKIN} />
        </g>
        {/* 몸통 + 옷깃 + 사원증 */}
        <g {...OUTLINE}>
          <rect x="-10.6" y="-25.6" width="21.2" height="15.6" rx="6" fill={color} />
          <path d="M-4.4,-25.4 L0,-20.6 L4.4,-25.4 Z" fill="#fff" />
        </g>
        {badge ? (
          <g>
            <path d="M-3.6,-24.6 L-3,-19.6 M3.6,-24.6 L3,-19.6" stroke={INK} strokeWidth="0.8" />
            <rect x="-7.2" y="-20" width="14.4" height="8.4" rx="2" fill="#fff" stroke={INK} strokeWidth="1.1" />
            <text x="0" y="-13.8" textAnchor="middle" fontSize="5.6" fontWeight="900" fill={INK}>
              {badge}
            </text>
          </g>
        ) : (
          <g>
            <path d="M-3.4,-24.6 L2.6,-18.6 M3.4,-24.6 L4.4,-18.6" stroke={INK} strokeWidth="0.7" />
            <rect x="1" y="-18.8" width="5.4" height="6.4" rx="1.2" fill="#fff" stroke={INK} strokeWidth="1" />
            <rect x="1.6" y="-17.4" width="4.2" height="1.4" fill={color} />
          </g>
        )}
        {/* 머리 */}
        <HairBack avatar={avatar} />
        <rect x="-2.6" y="-27.6" width="5.2" height="3.4" fill={SKIN} />
        <g {...OUTLINE} fill={SKIN}>
          <circle cx="-10.4" cy="-33.4" r="2.6" />
          <circle cx="10.4" cy="-33.4" r="2.6" />
          <circle cx="0" cy="-35" r="10.6" />
        </g>
        <Face />
        <HairFront avatar={avatar} color={color} />
      </g>
      <CharacterBubble kind={bubble} />
    </g>
  );
}
