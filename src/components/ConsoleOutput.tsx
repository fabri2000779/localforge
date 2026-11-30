// Console output with ANSI colour parsing, stable line keys, and search highlighting.

import React from 'react';

export interface ConsoleEntry {
  id: number;
  text: string;
}

export type LogLevel = 'error' | 'warn' | 'debug' | 'info';

// Strip ANSI escape codes for search matching & log-level classification.
const ANSI_STRIP_RE = /\x1b\[[0-9;]*m/g;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_STRIP_RE, '');
}

export function classifyLogLevel(line: string): LogLevel {
  const clean = stripAnsi(line).toLowerCase();
  if (
    /\berror\b/.test(clean) ||
    /\[error\]/.test(clean) ||
    /\bfatal\b/.test(clean) ||
    /exception/.test(clean)
  ) {
    return 'error';
  }
  if (/\bwarn(ing)?\b/.test(clean) || /\[warn(ing)?\]/.test(clean)) {
    return 'warn';
  }
  if (/\bdebug\b/.test(clean) || /\[debug\]/.test(clean)) {
    return 'debug';
  }
  return 'info';
}

// ANSI color codes to Tailwind classes
const ANSI_COLORS: Record<number, string> = {
  30: 'text-zinc-900',
  31: 'text-red-500',
  32: 'text-green-500',
  33: 'text-yellow-500',
  34: 'text-orange-500',
  35: 'text-sky-500',
  36: 'text-cyan-500',
  37: 'text-zinc-300',

  90: 'text-zinc-500',
  91: 'text-red-400',
  92: 'text-green-400',
  93: 'text-yellow-300',
  94: 'text-orange-400',
  95: 'text-sky-400',
  96: 'text-cyan-400',
  97: 'text-white',

  40: 'bg-zinc-900',
  41: 'bg-red-900',
  42: 'bg-green-900',
  43: 'bg-yellow-900',
  44: 'bg-orange-900',
  45: 'bg-sky-900',
  46: 'bg-cyan-900',
  47: 'bg-zinc-700',
};

interface TextSegment {
  text: string;
  classes: string[];
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

function parseAnsi(input: string): TextSegment[] {
  const segments: TextSegment[] = [];
    const ansiRegex = /\x1b\[([0-9;]*)m/g;

  let lastIndex = 0;
  let currentClasses: string[] = [];
  let bold = false;
  let dim = false;
  let italic = false;
  let underline = false;

  let match;
  while ((match = ansiRegex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      const text = input.slice(lastIndex, match.index);
      if (text) {
        segments.push({ text, classes: [...currentClasses], bold, dim, italic, underline });
      }
    }

    const codes = (match[1] || '0').split(';').map(Number);

    for (const code of codes) {
      if (code === 0) {
        currentClasses = [];
        bold = false;
        dim = false;
        italic = false;
        underline = false;
      } else if (code === 1) {
        bold = true;
      } else if (code === 2) {
        dim = true;
      } else if (code === 3) {
        italic = true;
      } else if (code === 4) {
        underline = true;
      } else if (code === 22) {
        bold = false;
        dim = false;
      } else if (code === 23) {
        italic = false;
      } else if (code === 24) {
        underline = false;
      } else if (ANSI_COLORS[code]) {
        if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
          currentClasses = currentClasses.filter((c) => !c.startsWith('text-'));
        } else if (code >= 40 && code <= 47) {
          currentClasses = currentClasses.filter((c) => !c.startsWith('bg-'));
        }
        currentClasses.push(ANSI_COLORS[code]);
      }
    }

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < input.length) {
    const text = input.slice(lastIndex);
    if (text) {
      segments.push({ text, classes: [...currentClasses], bold, dim, italic, underline });
    }
  }

  return segments.length > 0 ? segments : [{ text: input, classes: [] }];
}

function getLogLevelStyle(line: string): { className: string; lineClass: string } {
  const level = classifyLogLevel(line);
  if (level === 'error') {
    return { className: 'text-red-400', lineClass: 'bg-red-950/20 border-l-red-500' };
  }
  if (level === 'warn') {
    return { className: 'text-yellow-400', lineClass: 'bg-yellow-950/10 border-l-yellow-500' };
  }
  if (level === 'debug') {
    return { className: 'text-zinc-500', lineClass: '' };
  }
  return { className: '', lineClass: '' };
}

function renderHighlightedText(text: string, query: string): React.ReactNode {
  if (!query) return text;
  const lower = text.toLowerCase();
  const qLower = query.toLowerCase();
  if (!lower.includes(qLower)) return text;

  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let pos = lower.indexOf(qLower, cursor);
  let k = 0;
  while (pos !== -1) {
    if (pos > cursor) parts.push(text.slice(cursor, pos));
    parts.push(
      <mark key={k++} className="bg-amber-400/30 text-amber-100 rounded px-0.5">
        {text.slice(pos, pos + query.length)}
      </mark>,
    );
    cursor = pos + query.length;
    pos = lower.indexOf(qLower, cursor);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

interface ConsoleLineProps {
  line: string;
  lineNumber: number;
  highlight: string;
}

// Memoised on stable entry id: rolling past 2000 lines no longer re-parses existing lines.
const ConsoleLine = React.memo(function ConsoleLine({ line, lineNumber, highlight }: ConsoleLineProps) {
    const hasAnsi = /\x1b\[/.test(line);

  let segments: TextSegment[];
  let lineClass = '';

  if (hasAnsi) {
    segments = parseAnsi(line);
  } else {
    const style = getLogLevelStyle(line);
    lineClass = style.lineClass;
    segments = [{ text: line, classes: style.className ? [style.className] : [] }];
  }

  if (line.startsWith('> ')) {
    lineClass = 'bg-sky-950/20 border-l-sky-500';
  }

  return (
    <div className={`console-line group flex ${lineClass}`}>
      <span className="text-zinc-600 text-xs w-12 flex-shrink-0 select-none pr-2 text-right opacity-50 group-hover:opacity-100 tabular-nums">
        {lineNumber}
      </span>
      <span className="flex-1 text-zinc-300">
        {segments.map((segment, i) => {
          const style: React.CSSProperties = {};
          if (segment.bold) style.fontWeight = 'bold';
          if (segment.dim) style.opacity = 0.6;
          if (segment.italic) style.fontStyle = 'italic';
          if (segment.underline) style.textDecoration = 'underline';

          return (
            <span
              key={i}
              className={segment.classes.join(' ')}
              style={Object.keys(style).length > 0 ? style : undefined}
            >
              {renderHighlightedText(segment.text, highlight)}
            </span>
          );
        })}
      </span>
    </div>
  );
});

interface ConsoleOutputProps {
  logs: ConsoleEntry[];
  consoleRef: React.RefObject<HTMLDivElement | null>;
  consoleEndRef: React.RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  emptyMessage?: string;
  highlightQuery?: string;
}

export function ConsoleOutput({
  logs,
  consoleRef,
  consoleEndRef,
  onScroll,
  emptyMessage = 'No logs yet',
  highlightQuery = '',
}: ConsoleOutputProps) {
  return (
    <div ref={consoleRef} onScroll={onScroll} className="console">
      {logs.length === 0 ? (
        <div className="text-zinc-500 p-4 text-center">{emptyMessage}</div>
      ) : (
        <>
          {logs.map((entry) => (
            <ConsoleLine
              key={entry.id}
              line={entry.text}
              lineNumber={entry.id}
              highlight={highlightQuery}
            />
          ))}
          <div ref={consoleEndRef} />
        </>
      )}
    </div>
  );
}
