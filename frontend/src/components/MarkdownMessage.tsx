import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { Brain, Check, ChevronDown, ChevronRight, Copy } from 'lucide-react';

interface MarkdownMessageProps {
  content: string;
  isStreaming?: boolean;
}

interface ParsedSegment {
  type: 'text' | 'think';
  value: string;
  unclosed?: boolean;
}

function splitThinkingBlocks(raw: string): ParsedSegment[] {
  const segments: ParsedSegment[] = [];
  const openTag = '<think>';
  const closeTag = '</think>';
  let cursor = 0;

  while (cursor < raw.length) {
    const start = raw.indexOf(openTag, cursor);
    if (start === -1) {
      const tail = raw.slice(cursor);
      if (tail) segments.push({ type: 'text', value: tail });
      break;
    }

    if (start > cursor) {
      segments.push({ type: 'text', value: raw.slice(cursor, start) });
    }

    const innerStart = start + openTag.length;
    const end = raw.indexOf(closeTag, innerStart);
    if (end === -1) {
      segments.push({ type: 'think', value: raw.slice(innerStart), unclosed: true });
      break;
    }

    segments.push({ type: 'think', value: raw.slice(innerStart, end) });
    cursor = end + closeTag.length;
  }

  return segments;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-white/[0.08] bg-[#0d0d10]">
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-white/[0.02] px-3 py-1.5">
        <span className="font-mono text-[10px] font-medium uppercase tracking-wider text-zinc-500">
          {language || 'text'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              <span className="text-emerald-300">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <SyntaxHighlighter
        style={oneDark}
        language={language || 'text'}
        PreTag="div"
        customStyle={{
          margin: 0,
          padding: '0.85rem 1rem',
          background: 'transparent',
          fontSize: '0.8rem',
          lineHeight: '1.55',
          fontFamily: 'var(--font-mono)',
        }}
        codeTagProps={{
          style: {
            fontFamily: 'var(--font-mono)',
          },
        }}
      >
        {code}
      </SyntaxHighlighter>
    </div>
  );
}

function ThinkingBlock({ content, isOpenDefault }: { content: string; isOpenDefault: boolean }) {
  const [open, setOpen] = useState(isOpenDefault);

  return (
    <div className="my-2 overflow-hidden rounded-lg border border-violet-500/20 bg-violet-500/[0.04]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] font-medium text-violet-300/90 transition-colors hover:bg-violet-500/[0.06]"
      >
        <Brain className="h-3.5 w-3.5 shrink-0 text-violet-400" />
        <span>Reasoning trace</span>
        {isOpenDefault && (
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-violet-400" />
        )}
        <span className="ml-auto text-violet-400/70">
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </span>
      </button>
      {open && (
        <div className="border-t border-violet-500/15 px-3 py-2 font-mono text-[11px] leading-relaxed text-zinc-400 whitespace-pre-wrap">
          {content.trim() || 'Thinking…'}
        </div>
      )}
    </div>
  );
}

export function MarkdownMessage({ content, isStreaming }: MarkdownMessageProps) {
  const segments = splitThinkingBlocks(content);

  return (
    <div className="kagglelm-prose">
      {segments.map((segment, index) => {
        if (segment.type === 'think') {
          return (
            <ThinkingBlock
              key={`think-${index}`}
              content={segment.value}
              isOpenDefault={Boolean(segment.unclosed && isStreaming)}
            />
          );
        }

        return (
          <ReactMarkdown
            key={`md-${index}`}
            remarkPlugins={[remarkGfm]}
            components={{
              code({ className, children, ...props }) {
                const match = /language-([\w-]+)/.exec(className ?? '');
                const text = String(children).replace(/\n$/, '');
                const isBlock = Boolean(match) || text.includes('\n');

                if (isBlock) {
                  return <CodeBlock language={match?.[1] ?? 'text'} code={text} />;
                }

                return (
                  <code
                    className="rounded-md border border-white/[0.08] bg-white/[0.06] px-1.5 py-0.5 font-mono text-[0.82em] text-violet-200"
                    {...props}
                  >
                    {children}
                  </code>
                );
              },
              pre({ children }) {
                return <>{children}</>;
              },
            }}
          >
            {segment.value}
          </ReactMarkdown>
        );
      })}
      {isStreaming && (
        <span className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-violet-400/90" />
      )}
    </div>
  );
}
