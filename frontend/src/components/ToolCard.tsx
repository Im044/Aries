import { useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, Download, ShieldAlert, Skull, Terminal } from "lucide-react";
import type { ToolCardData } from "../types";

interface ToolCardProps {
  readonly card: ToolCardData;
  readonly onKillProcess?: (pid: number, name: string) => Promise<void>;
}

function toCsv(rows: readonly Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => JSON.stringify(String(row[h] ?? ""))).join(","));
  }
  return lines.join("\n");
}

export function ToolCard({ card, onKillProcess }: ToolCardProps) {
  const [open, setOpen] = useState(true);
  const [filter, setFilter] = useState("");
  const [copied, setCopied] = useState(false);

  const payload = card.payload;
  const rows = Array.isArray(payload.rows) ? (payload.rows as Record<string, unknown>[]) : [];
  const filteredRows = rows.filter((r) =>
    JSON.stringify(r).toLowerCase().includes(filter.trim().toLowerCase())
  );

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleExport = () => {
    const content = rows.length > 0 ? toCsv(filteredRows) : JSON.stringify(payload, null, 2);
    const ext = rows.length > 0 ? "csv" : "json";
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `aries-${card.cardType}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const severity = typeof payload.severity === "string" ? payload.severity : "";

  return (
    <div className="tool-card">
      <div className="tool-card-head">
        <button type="button" className="tool-card-toggle" onClick={() => setOpen((v) => !v)}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <Terminal size={13} />
          <span>{card.title}</span>
          {severity && <span className={`badge ${severity === "CRITICAL" || severity === "HIGH" ? "warn" : "ok"}`}>{severity}</span>}
        </button>
        <div className="tool-card-actions">
          <button type="button" className="msg-action-btn" onClick={() => void handleCopyJson()} title="Copy JSON">
            {copied ? <Check size={12} /> : <Copy size={12} />}
          </button>
          <button type="button" className="msg-action-btn" onClick={handleExport} title="Export">
            <Download size={12} />
          </button>
        </div>
      </div>

      {open && (
        <div className="tool-card-body">
          {rows.length > 0 && (
            <>
              <input
                className="tool-filter-input"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={`Filter ${rows.length} rows...`}
              />
              <div className="tool-table-wrap">
                <table className="tool-table">
                  <thead>
                    <tr>
                      {card.cardType === "ports" ? (
                        <>
                          <th>Port</th>
                          <th>Bind</th>
                          <th>Process</th>
                          <th>Risk</th>
                        </>
                      ) : (
                        <>
                          <th>PID</th>
                          <th>Process</th>
                          <th>RAM (MB)</th>
                          <th>Action</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRows.slice(0, 12).map((row, idx) => (
                      <tr key={idx}>
                        {card.cardType === "ports" ? (
                          <>
                            <td className="mono">{String(row.port ?? "")}</td>
                            <td className="mono">{String(row.ip ?? "")}</td>
                            <td title={String(row.exe ?? "")}>{String(row.process ?? "")}</td>
                            <td>
                              <span className={`badge ${row.risk === "OK" ? "ok" : "warn"}`}>
                                {String(row.risk ?? "OK")}
                              </span>
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="mono">{String(row.pid ?? "")}</td>
                            <td>{String(row.name ?? "")}</td>
                            <td className="mono">{String(row.ram_mb ?? "")}</td>
                            <td>
                              {row.safe_to_stop && onKillProcess ? (
                                <button
                                  type="button"
                                  className="kill-btn"
                                  onClick={() => void onKillProcess(Number(row.pid), String(row.name))}
                                  title="Terminate Process"
                                >
                                  <Skull size={11} /> Stop
                                </button>
                              ) : (
                                <span className="mono">protected</span>
                              )}
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {card.cardType === "triage" && (
            <div className="triage-grid">
              <div className="triage-rec">
                <ShieldAlert size={13} /> {String(payload.recommendation ?? "")}
              </div>
              {Array.isArray(payload.events) && payload.events.length > 0 && (
                <div className="triage-chips">
                  {(payload.events as Record<string, string>[]).map((ev, idx) => (
                    <span key={idx} className={`badge ${ev.severity === "CRITICAL" || ev.severity === "HIGH" ? "warn" : "muted"}`}>
                      EID {ev.event_id} · {ev.mitre} · {ev.description}
                    </span>
                  ))}
                </div>
              )}
              {Array.isArray(payload.ips) && payload.ips.length > 0 && (
                <div className="triage-chips">
                  {(payload.ips as Record<string, string>[]).map((ip, idx) => (
                    <span key={idx} className="badge muted">
                      {ip.indicator} ({ip.scope})
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {card.cardType === "vision" && (
            <div className="vision-box">
              <span className="badge muted">Model: {String(payload.model ?? "local")}</span>
              <p>{String(payload.analysis ?? "")}</p>
            </div>
          )}

          {card.cardType === "alert" && (
            <div className="vision-box">
              <span className="badge ok">ntfy Dispatched</span>
              <p>{String(payload.status ?? "")}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
