import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement, Fragment } from 'react';
import { describe, expect, it } from 'vitest';
import { render, slug } from '../src/rules/markdown';

const html = (md: string) => renderToStaticMarkup(createElement(Fragment, null, ...render(md).body));
const doc = (name: string) => readFileSync(new URL(`../../../docs/${name}`, import.meta.url), 'utf8');

describe('the rules drawer markdown', () => {
  it('renders the parts the guide uses, and nothing as raw HTML', () => {
    const md = [
      '# Title', '', 'One **bold** line', 'and its next line, with a [link](https://x.test).', '',
      '## Two words', '- a', '- b', '', '1. first', '2. second', '',
      '| A | B |', '|---|---|', '| **1** | 2 |', '', '<script>x</script>',
    ].join('\n');
    expect(html(md)).toBe(
      '<h1>Title</h1>' +
      '<p>One <b>bold</b> line and its next line, with a <a href="https://x.test" target="_blank" rel="noreferrer">link</a>.</p>' +
      '<h2 id="two-words">Two words</h2><ul><li>a</li><li>b</li></ul><ol><li>first</li><li>second</li></ol>' +
      '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td><b>1</b></td><td>2</td></tr></tbody></table>' +
      '<p>&lt;script&gt;x&lt;/script&gt;</p>',
    );
  });

  it('every "Exact rules" link in the guide lands on a heading that exists in rules.md', () => {
    const anchors = new Set(doc('rules.md').split('\n').filter((l) => /^#{1,3} /.test(l)).map((l) => slug(l.replace(/^#+ /, ''))));
    const links = [...doc('how-to-play.md').matchAll(/\]\(rules\.md#([^)]+)\)/g)].map((m) => m[1]!);
    expect(links.length).toBeGreaterThan(5);
    for (const a of links) expect(anchors, `rules.md#${a}`).toContain(a);
    // The drawer rewrites them to the repo, since the web app doesn't serve rules.md.
    expect(html('[x](rules.md#scoring)')).toContain('href="https://github.com/RH00000/mahjong_platform/blob/main/docs/rules.md#scoring"');
  });

  it("the guide's sections become the drawer's jump links, Scoring included", () => {
    expect(render(doc('how-to-play.md')).sections.map((x) => x.title)).toEqual([
      'The goal', 'The tiles', 'The Gold (金)', 'Your turn', 'Calling a discard', 'Ways to win', 'A draw', 'Scoring', 'Not in the game yet',
    ]);
  });
});
