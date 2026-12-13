import { useEffect, useState } from "react";
import { Command, Search } from "lucide-react";

export interface PaletteCommand {
  readonly id: string;
  readonly label: string;
  readonly category: string;
  readonly keywords?: string;
  readonly run: () => void;
}

interface CommandPaletteProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly commands: readonly PaletteCommand[];
}

function fuzzyMatch(haystack: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const h = haystack.toLowerCase();
  if (h.includes(q)) return true;
  let qi = 0;
  for (let i = 0; i < h.length && qi < q.length; i++) {
    if (h[i] === q[qi]) qi++;
  }
  return qi === q.length;
}

export function CommandPalette({ open, onClose, commands }: CommandPaletteProps) {
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (open) setQuery("");
  }, [open]);

  if (!open) return null;

  const filtered = commands.filter((c) =>
    fuzzyMatch(`${c.label} ${c.category} ${c.keywords ?? ""}`, query)
  );

  return (
    <div className="palette-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Command Palette">
      <div className="palette-box" onClick={(e) => e.stopPropagation()}>
        <div className="palette-input-wrap">
          <Search size={16} />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Fuzzy search skills, sessions, routing models, or actions..."
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "Enter" && filtered[0]) {
                filtered[0].run();
                onClose();
              }
            }}
          />
          <span className="kbd">ESC</span>
        </div>
        <div className="palette-list">
          {filtered.map((cmd) => (
            <button
              key={cmd.id}
              type="button"
              className="palette-item"
              onClick={() => {
                cmd.run();
                onClose();
              }}
            >
              <span><Command size={13} /> {cmd.label}</span>
              <span className="badge muted">{cmd.category}</span>
            </button>
          ))}
          {filtered.length === 0 && <p className="empty-hint">No matching commands.</p>}
        </div>
      </div>
    </div>
  );
}
