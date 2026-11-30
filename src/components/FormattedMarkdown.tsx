import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export function sanitizeAgentText(text: string): string {
  if (!text) return '';
  let sanitized = text;
  sanitized = sanitized.replace(
    /call:default_api:[a-zA-Z0-9_!:#-]+(?:\s*\{[\s\S]*?\})?/g,
    '',
  );
  sanitized = sanitized.replace(/call:default_api:[^\s]+/g, '');
  sanitized = sanitized.replace(/\n{3,}/g, '\n\n');
  return sanitized.trim();
}

export const FormattedMarkdown: React.FC<{
  content: string;
  className?: string;
}> = ({ content, className = '' }) => {
  const cleaned = sanitizeAgentText(content);
  return (
    <div className={`prose prose-sm max-w-none text-slate-800 ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p({ children }) {
            return (
              <p className="mb-2.5 last:mb-0 leading-relaxed text-slate-700 text-sm">
                {children}
              </p>
            );
          },
          h1({ children }) {
            return (
              <h1 className="text-base font-semibold mt-3 mb-1.5 text-slate-900 border-b border-slate-200 pb-1">
                {children}
              </h1>
            );
          },
          h2({ children }) {
            return (
              <h2 className="text-sm font-semibold mt-2.5 mb-1 text-slate-900">
                {children}
              </h2>
            );
          },
          h3({ children }) {
            return (
              <h3 className="text-xs font-semibold mt-2 mb-1 text-slate-800">
                {children}
              </h3>
            );
          },
          strong({ children }) {
            return (
              <strong className="font-semibold text-slate-900">{children}</strong>
            );
          },
          ul({ children }) {
            return (
              <ul className="list-disc list-outside ml-4 my-2 space-y-1 text-slate-700 text-sm">
                {children}
              </ul>
            );
          },
          ol({ children }) {
            return (
              <ol className="list-decimal list-outside ml-4 my-2 space-y-1 text-slate-700 text-sm">
                {children}
              </ol>
            );
          },
          li({ children }) {
            return <li className="leading-relaxed pl-0.5">{children}</li>;
          },
          code({ inline, children, ...props }: any) {
            const isInline = inline || !String(children).includes('\n');
            if (isInline) {
              return (
                <code
                  className="bg-slate-100 font-mono text-[12px] px-1.5 py-0.5 rounded text-slate-800 border border-slate-200"
                  {...props}
                >
                  {children}
                </code>
              );
            }
            return (
              <pre className="bg-slate-900 text-slate-100 p-3 rounded-lg font-mono text-[11px] leading-relaxed overflow-x-auto my-2.5">
                <code {...props}>{children}</code>
              </pre>
            );
          },
          table({ children }) {
            return (
              <div className="overflow-x-auto my-3 rounded-lg border border-slate-200">
                <table className="w-full text-xs text-left border-collapse">
                  {children}
                </table>
              </div>
            );
          },
          thead({ children }) {
            return (
              <thead className="bg-slate-50 text-slate-800 font-semibold border-b border-slate-200">
                {children}
              </thead>
            );
          },
          tbody({ children }) {
            return <tbody className="divide-y divide-slate-100 bg-white">{children}</tbody>;
          },
          tr({ children }) {
            return <tr className="hover:bg-slate-50/70 transition-colors">{children}</tr>;
          },
          th({ children }) {
            return <th className="p-2.5 font-semibold text-slate-800">{children}</th>;
          },
          td({ children }) {
            return <td className="p-2.5 text-slate-700 font-mono tabular-nums">{children}</td>;
          },
          blockquote({ children }) {
            return (
              <blockquote className="border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-slate-700 my-2 rounded-lg text-xs">
                {children}
              </blockquote>
            );
          },
          a({ href, children }) {
            return (
              <a
                href={
                  typeof href === 'string' && /^https?:\/\//i.test(href.trim())
                    ? href.trim()
                    : '#'
                }
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-600 font-medium underline hover:text-blue-700"
              >
                {children}
              </a>
            );
          },
        }}
      >
        {cleaned}
      </ReactMarkdown>
    </div>
  );
};
