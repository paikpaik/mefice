import { useRef } from "react";
import { Office } from "../office/Office";
import { Team } from "./Team";
import { CompanyRules } from "../components/MemoryNotes";
import type { WorkView } from "./Work";

/** 팀: 위는 사무실(누가 뭘 하는지), 아래는 팀원 명단·고용 */
export function TeamScreen({ onOpen }: { onOpen: (v: WorkView) => void }) {
  const roster = useRef<HTMLDivElement>(null);
  return (
    <div className="team-screen">
      <div className="team-office">
        <Office
          onOpenTask={(id) => onOpen({ kind: "task", id })}
          onOpenChat={(id) => onOpen({ kind: "chat", id })}
          onGoTeam={() => roster.current?.scrollIntoView({ behavior: "smooth" })}
        />
      </div>
      <div ref={roster} className="team-roster">
        <CompanyRules />
        <Team />
      </div>
    </div>
  );
}
