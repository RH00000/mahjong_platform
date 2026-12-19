/**
 * Phase 10: just enough Markdown for docs/how-to-play.md: # and ## headings, paragraphs, - and 1. lists,
 * tables, **bold** and [links](url). It builds React elements (never innerHTML).
 * shortcut: anything else (nested lists, code, images) shows as plain text; add it here if the guide starts using it.
 */
import type { ReactNode } from 'react';

/** The guide links into rules.md, which isn't served by the web app: it lives in the repo. */
const RULES_URL = 'https://github.com/RH00000/mahjong_platform/blob/main/docs/rules.md';

export interface Section {
  id: string;
  title: string;
}

/** GitHub's heading anchors, so ids match the links in the docs: lower case, spaces to -, punctuation dropped. */
export const slug = (s: string): string => s.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-');

const href = (url: string): string => (url.startsWith('rules.md') ? RULES_URL + url.slice('rules.md'.length) : url);

/** **bold**, [text](url), and hanzi runs. */
export const inline = (text: string): ReactNode[] =>
  text.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g).map((part, i) => {
    const bold = /^\*\*(.+)\*\*$/.exec(part);
    if (bold) return <b key={i}>{han(bold[1]!, 0)}</b>;
    const link = /^\[(.+)\]\((.+)\)$/.exec(part);
    if (link) return <a key={i} href={href(link[2]!)} target="_blank" rel="noreferrer">{han(link[1]!, 0)}</a>;
    return han(part, i);
  });

/** DESIGN.md: hanzi in body text are set larger than the English around them, so each run gets class "hz". */
const han = (text: string, key: number): ReactNode =>
  /\p{Script=Han}/u.test(text) ? (
    <span key={key}>{text.split(/(\p{Script=Han}+)/u).map((t, j) => (j % 2 ? <span key={j} className="hz">{t}</span> : t))}</span>
  ) : text;

const cells = (row: string): string[] => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/** The guide as elements, plus its ## sections for the drawer's jump links. */
export const render = (md: string): { body: ReactNode[]; sections: Section[] } => {
  const lines = md.split(/\r?\n/);
  const body: ReactNode[] = [];
  const sections: Section[] = [];
  let i = 0;
  const take = (test: (l: string) => boolean): string[] => {
    const out: string[] = [];
    while (i < lines.length && test(lines[i]!)) out.push(lines[i++]!);
    return out;
  };
  while (i < lines.length) {
    const l = lines[i]!;
    const k = body.length;
    if (!l.trim()) i++;
    else if (l.startsWith('## ')) {
      const title = l.slice(3).trim();
      sections.push({ id: slug(title), title });
      body.push(<h2 key={k} id={slug(title)}>{inline(title)}</h2>);
      i++;
    } else if (l.startsWith('# ')) {
      body.push(<h1 key={k}>{inline(l.slice(2))}</h1>);
      i++;
    } else if (/^- /.test(l)) {
      body.push(<ul key={k}>{take((x) => /^- /.test(x)).map((x, j) => <li key={j}>{inline(x.slice(2))}</li>)}</ul>);
    } else if (/^\d+\. /.test(l)) {
      body.push(<ol key={k}>{take((x) => /^\d+\. /.test(x)).map((x, j) => <li key={j}>{inline(x.replace(/^\d+\. /, ''))}</li>)}</ol>);
    } else if (l.startsWith('|')) {
      const [head, , ...rows] = take((x) => x.startsWith('|'));
      body.push(
        <table key={k}>
          <thead><tr>{cells(head!).map((c, j) => <th key={j}>{inline(c)}</th>)}</tr></thead>
          <tbody>{rows.map((r, j) => <tr key={j}>{cells(r).map((c, n) => <td key={n}>{inline(c)}</td>)}</tr>)}</tbody>
        </table>,
      );
    } else {
      body.push(<p key={k}>{inline(take((x) => !!x.trim() && !/^(#|- |\d+\. |\|)/.test(x)).join(' '))}</p>);
    }
  }
  return { body, sections };
};
