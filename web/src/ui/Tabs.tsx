import { Fragment, useState, type ReactNode } from "react";
import { Dialog } from "./kit";

export function TabbedDialog({ title, tabs, initial, onClose }: { title: string; tabs: Record<string, ReactNode>; initial?: string; onClose: () => void }) {
  const names = Object.keys(tabs);
  const [tab, setTab] = useState(initial && names.includes(initial) ? initial : names[0]!);
  return (
    <Dialog title={title} wide onClose={onClose}>
      <div className="tabbed">
        <div className="tabs" role="tablist" aria-label={title}>
          {names.map((n) => (
            <button type="button" role="tab" key={n} aria-selected={n === tab} onClick={() => setTab(n)}>
              {n}
            </button>
          ))}
        </div>
        <div className="tab-body" role="tabpanel" aria-label={tab}>
          <Fragment key={tab}>{tabs[tab] ?? tabs[names[0]!]}</Fragment>
        </div>
      </div>
    </Dialog>
  );
}
