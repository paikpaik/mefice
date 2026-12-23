/**
 * 장비 슬롯 (스펙 4.8, 계획 B2).
 *
 * 캐릭터는 슬롯마다 아이템 하나씩을 겹쳐 그린다. 여기는 "무엇을 입었나"만 정하고,
 * 그리는 방법은 Character.tsx가 맡는다. 이후 서버 착용 상태(equipped)도 같은 모양(슬롯 → 아이템 id)을 쓴다.
 */

export type Slot = "hair" | "hat" | "eyes" | "top" | "bottom" | "hand";

/** 아이템이 가리는 층: 모자가 앞머리를 가리면 옆머리만 그린다 */
export type Layer = "hairFront";

export interface Item {
  id: string;
  slot: Slot;
  name: string;
  covers?: Layer[];
}

export interface SlotInfo {
  id: Slot;
  label: string;
  /** 비워 둘 수 있는 슬롯 (모자·눈 장식·손 소품) */
  optional: boolean;
}

/** 꾸미기 화면에 보여 줄 순서 */
export const SLOTS: SlotInfo[] = [
  { id: "hair", label: "헤어", optional: false },
  { id: "hat", label: "모자", optional: true },
  { id: "eyes", label: "눈 장식", optional: true },
  { id: "top", label: "상의", optional: false },
  { id: "bottom", label: "하의", optional: false },
  { id: "hand", label: "손 소품", optional: true },
];

export const ITEMS: Item[] = [
  { id: "hair.short", slot: "hair", name: "짧은 머리" },
  { id: "hair.long", slot: "hair", name: "긴 머리" },
  { id: "hair.bun", slot: "hair", name: "묶은 머리" },
  { id: "hat.cap", slot: "hat", name: "야구 모자", covers: ["hairFront"] },
  { id: "hat.beanie", slot: "hat", name: "비니", covers: ["hairFront"] },
  { id: "hat.headphones", slot: "hat", name: "헤드폰" },
  { id: "eyes.round", slot: "eyes", name: "동그란 안경" },
  { id: "eyes.sunglasses", slot: "eyes", name: "선글라스" },
  { id: "top.shirt", slot: "top", name: "셔츠" },
  { id: "top.hoodie", slot: "top", name: "후드티" },
  { id: "top.suit", slot: "top", name: "정장" },
  { id: "bottom.pants", slot: "bottom", name: "긴 바지" },
  { id: "bottom.shorts", slot: "bottom", name: "반바지" },
  { id: "bottom.skirt", slot: "bottom", name: "치마" },
  { id: "hand.laptop", slot: "hand", name: "노트북" },
  { id: "hand.coffee", slot: "hand", name: "커피" },
  { id: "hand.papers", slot: "hand", name: "서류" },
];

export const HAIR_COLORS = ["#2b2220", "#4a2f22", "#7a3b22", "#1f1d24", "#c48a3a", "#8a8f99"];

/** 저장되는 모양: 슬롯 → 아이템 id, 그리고 머리 색 */
export type Outfit = Partial<Record<Slot | "hairColor", string>>;

/** 그릴 때 쓰는 모양: 필수 슬롯은 항상 채워져 있다 */
export interface ResolvedOutfit {
  hair: string;
  hat?: string;
  eyes?: string;
  top: string;
  bottom: string;
  hand?: string;
  hairColor: string;
}

const BY_ID = new Map(ITEMS.map((i) => [i.id, i]));

export const itemsFor = (slot: Slot) => ITEMS.filter((i) => i.slot === slot);
export const itemById = (id: string | undefined) => (id ? BY_ID.get(id) : undefined);

/** 기존 프리셋(a~f)을 슬롯 조합으로: 팀원·옛 사장 설정은 모습이 그대로 유지된다 */
const PRESET: Record<string, Outfit> = {
  a: { hair: "hair.short", hairColor: "#2b2220" },
  b: { hair: "hair.long", hairColor: "#4a2f22" },
  c: { hair: "hair.short", hat: "hat.cap", hairColor: "#2b2220" },
  d: { hair: "hair.short", eyes: "eyes.round", hairColor: "#3a2a1f" },
  e: { hair: "hair.bun", hairColor: "#7a3b22" },
  f: { hair: "hair.short", hat: "hat.headphones", hairColor: "#1f1d24" },
};

export function outfitFromAvatar(avatar: string): Outfit {
  return { top: "top.shirt", bottom: "bottom.pants", ...(PRESET[avatar] ?? PRESET.a) };
}

const isEmpty = (o: Outfit | undefined) => !o || Object.values(o).every((v) => !v);

/**
 * 그릴 모양을 정한다. outfit을 꾸민 적이 있으면 그것만 쓰고(비운 슬롯은 비운 채로),
 * 없으면 프리셋에서 만든다. 모르는 아이템·슬롯이 맞지 않는 아이템은 버리고 기본값으로 채운다.
 */
export function resolveOutfit(avatar: string, outfit?: Outfit): ResolvedOutfit {
  const src = isEmpty(outfit) ? outfitFromAvatar(avatar) : outfit!;
  const pick = (slot: Slot) => {
    const item = itemById(src[slot]);
    return item && item.slot === slot ? item.id : undefined;
  };
  return {
    hair: pick("hair") ?? "hair.short",
    hat: pick("hat"),
    eyes: pick("eyes"),
    top: pick("top") ?? "top.shirt",
    bottom: pick("bottom") ?? "bottom.pants",
    hand: pick("hand"),
    hairColor: src.hairColor && /^#[0-9a-f]{6}$/i.test(src.hairColor) ? src.hairColor : HAIR_COLORS[0],
  };
}

/** 이 층이 다른 아이템에 가려지는지 */
export function covered(o: ResolvedOutfit, layer: Layer): boolean {
  return [o.hat, o.eyes, o.top, o.bottom, o.hand].some((id) => itemById(id)?.covers?.includes(layer));
}
