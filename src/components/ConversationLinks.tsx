import React from 'react';

// Only web URLs become navigation targets; commands and other code stay literal.
export function WebLinks({ text }: { text: string }) {
  const parts: React.ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    let url = match[0].replace(/[.,;:!?]+$/, '');
    while (url.endsWith(')') && (url.match(/\)/g)?.length || 0) > (url.match(/\(/g)?.length || 0))
      url = url.slice(0, -1);
    try {
      if (!new URL(url).hostname) continue;
    } catch {
      continue;
    }
    parts.push(
      text.slice(end, match.index),
      <a key={match.index} href={url} target="_blank" rel="noreferrer">
        {url}
      </a>,
    );
    end = match.index + url.length;
  }
  parts.push(text.slice(end));
  return <>{parts}</>;
}
// Keep inline-code styling, and avoid nested links in existing Markdown links.
export function remarkCodeLinks() {
  return (tree: any) => {
    function walk(node: any, inLink = false) {
      if (!node.children) return;
      node.children = node.children.map((child: any) => {
        if (child.type === 'inlineCode' && !inLink && /^https?:\/\/\S+$/i.test(child.value)) {
          try {
            const url = new URL(child.value);
            if (url.hostname) return { type: 'link', url: child.value, children: [child] };
          } catch {}
        }
        walk(child, inLink || node.type === 'link' || child.type === 'link');
        return child;
      });
    }
    walk(tree);
  };
}
