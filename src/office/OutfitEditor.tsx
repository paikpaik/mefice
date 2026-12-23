import { useState } from "react";
import { api, errorMessage, type Boss } from "../api";
import { Modal } from "../components/Modal";
import { Character } from "./Character";
import { COLORS } from "./hire";
import { HAIR_COLORS, SLOTS, itemsFor, outfitFromAvatar, type Outfit, type Slot } from "./outfit";

const VIEW = "-24 -62 48 70";

/** 꾸민 적이 없으면 지금 프리셋 모습에서 시작한다 (열자마자 모습이 바뀌지 않게) */
function startOutfit(boss: Boss): Outfit {
  const saved = boss.outfit ?? {};
  return Object.values(saved).some(Boolean) ? { ...saved } : outfitFromAvatar(boss.avatar);
}

/** 사장 꾸미기 (스펙 4.8, 계획 B2): 슬롯을 고르고 아이템을 누르면 바로 미리보기에 입혀진다. 아직 코인·잠금 없음 */
export function OutfitEditor({ boss, onSaved, onClose }: { boss: Boss; onSaved: (b: Boss) => void; onClose: () => void }) {
  const [name, setName] = useState(boss.name);
  const [color, setColor] = useState(boss.color);
  const [outfit, setOutfit] = useState<Outfit>(() => startOutfit(boss));
  const [slot, setSlot] = useState<Slot>("hair");
  const [error, setError] = useState<string | null>(null);
  const info = SLOTS.find((s) => s.id === slot)!;

  const wear = (id: string | undefined) => setOutfit((o) => ({ ...o, [slot]: id }));

  async function save() {
    try {
      const clean = Object.fromEntries(Object.entries(outfit).filter(([, v]) => !!v)) as Record<string, string>;
      onSaved(await api.setBoss({ ...boss, name, color, outfit: clean }));
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const option = (id: string | undefined, label: string) => {
    const active = (outfit[slot] ?? undefined) === id;
    return (
      <button key={id ?? "none"} className={`outfit-opt ${active ? "active" : ""}`} aria-pressed={active} onClick={() => wear(id)}>
        <svg viewBox={VIEW} aria-hidden>
          <Character color={color} avatar={boss.avatar} outfit={{ ...outfit, [slot]: id }} />
        </svg>
        <span className="small">{label}</span>
      </button>
    );
  };

  return (
    <Modal
      title="사장 꾸미기"
      size="lg"
      onClose={onClose}
      footer={
        <>
          {error && <p className="error grow">{error}</p>}
          <button onClick={onClose}>취소</button>
          <button className="primary" onClick={save}>
            저장
          </button>
        </>
      }
    >
      <div className="outfit-editor">
        <div className="outfit-preview">
          <svg viewBox={VIEW} aria-label="미리보기">
            <Character color={color} avatar={boss.avatar} outfit={outfit} badge="사장" />
          </svg>
          <label className="field">
            <span>이름</span>
            <input value={name} maxLength={20} onChange={(e) => setName(e.target.value)} />
          </label>
        </div>

        <div className="outfit-pick">
          <div className="segments" role="tablist" aria-label="부위">
            {SLOTS.map((s) => (
              <button key={s.id} role="tab" aria-selected={slot === s.id} className={`segment ${slot === s.id ? "active" : ""}`} onClick={() => setSlot(s.id)}>
                {s.label}
              </button>
            ))}
          </div>

          <div className="outfit-items">
            {info.optional && option(undefined, "없음")}
            {itemsFor(slot).map((i) => option(i.id, i.name))}
          </div>

          {slot === "hair" && (
            <div className="field">
              <span>머리 색</span>
              <div className="row wrap">
                {HAIR_COLORS.map((c) => (
                  <button
                    key={c}
                    className={`swatch ${outfit.hairColor === c ? "active" : ""}`}
                    style={{ background: c }}
                    aria-label={`머리 색 ${c}`}
                    onClick={() => setOutfit((o) => ({ ...o, hairColor: c }))}
                  />
                ))}
              </div>
            </div>
          )}
          {(slot === "top" || slot === "hat") && (
            <div className="field">
              <span>옷 색</span>
              <div className="row wrap">
                {[...COLORS, "#c0392b"].map((c) => (
                  <button key={c} className={`swatch ${color === c ? "active" : ""}`} style={{ background: c }} aria-label={`옷 색 ${c}`} onClick={() => setColor(c)} />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
