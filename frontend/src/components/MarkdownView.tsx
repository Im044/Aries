import { useState } from "react";
import { Check, Copy } from "lucide-react";

interface MarkdownViewProps {
  readonly content: string;
}

function CodeBlock({ code, lang }: { readonly code: string; readonly lang: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard API unavailable
    }
  };

  return (
    <div className="md-code-block">
      <div className="md-code-head">
        <span>{lang || "code"}</span>
        <button type="button" className="md-copy-btn" onClick={() => void handleCopy()}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderInline(text: string) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={idx} className="md-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <span key={idx}>{part}</span>;
  });
}

export function MarkdownView({ content }: MarkdownViewProps) {
  if (!content) return <p className="md-p">...</p>;

  const segments = content.split(/(```[\s\S]*?```)/g);
  return (
    <div className="md-root">
      {segments.map((seg, idx) => {
        if (seg.startsWith("```") && seg.endsWith("```")) {
          const inner = seg.slice(3, -3);
          const firstNl = inner.indexOf("\n");
          const lang = firstNl > -1 ? inner.slice(0, firstNl).trim() : "";
          const code = firstNl > -1 ? inner.slice(firstNl + 1) : inner;
          return <CodeBlock key={idx} lang={lang} code={code.replace(/\n$/, "")} />;
        }
        const lines = seg.split("\n");
        return (
          <div key={idx} className="md-text-seg">
            {lines.map((line, lIdx) => {
              const trimmed = line.trim();
              if (!trimmed) return <div key={lIdx} className="md-spacer" />;
              if (trimmed.startsWith("### ")) {
                return <h4 key={lIdx} className="md-h4">{renderInline(trimmed.slice(4))}</h4>;
              }
              if (trimmed.startsWith("## ")) {
                return <h3 key={lIdx} className="md-h3">{renderInline(trimmed.slice(3))}</h3>;
              }
              if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
                return (
                  <div key={lIdx} className="md-li">
                    <span className="md-bullet">•</span>
                    <span>{renderInline(trimmed.slice(2))}</span>
                  </div>
                );
              }
              return <p key={lIdx} className="md-p">{renderInline(line)}</p>;
            })}
          </div>
        );
      })}
    </div>
  );
}
