// biome-ignore-all lint/suspicious/noArrayIndexKey: Reply cells are stateless and stay in source order. Their values may repeat.
// biome-ignore-all lint/a11y/noNoninteractiveTabindex: Wide tables need a focusable container for keyboard scrolling.
import { memo } from "react";

type ReplyBlock = { line: number } & (
  | { text: string }
  | { headers: string[]; rows: string[][] }
);

function tableCells(line: string): string[] | undefined {
  if (!line.includes("|") || /^(?: {4}|\t)/.test(line)) return;
  const trimmed = line.trim();
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i];
    const next = trimmed[i + 1];
    if (char === "\\" && (next === "|" || next === "\\")) {
      cell += next;
      i++;
    } else if (char === "|") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += char;
    }
  }
  cells.push(cell.trim());
  if (trimmed.startsWith("|")) cells.shift();
  if (trimmed.endsWith("|") && cells.at(-1) === "") cells.pop();
  return cells.length > 1 ? cells : undefined;
}

function replyBlocks(reply: string): ReplyBlock[] {
  const lines = reply.split("\n");
  const blocks: ReplyBlock[] = [];
  let textStart = 0;
  let fence: string | undefined;
  for (let line = 0; line + 2 < lines.length; line++) {
    const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[line]);
    if (opening) {
      const [, marker, tail] = opening;
      if (!fence) fence = marker;
      else if (
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        !tail.trim()
      )
        fence = undefined;
      continue;
    }
    if (fence) continue;

    const headers = tableCells(lines[line]);
    if (!headers?.every(Boolean)) continue;
    const rule = tableCells(lines[line + 1]);
    if (
      rule?.length !== headers.length ||
      !rule.every((cell) => /^:?-+:?$/.test(cell))
    )
      continue;

    const rows: string[][] = [];
    let end = line + 2;
    for (; end < lines.length; end++) {
      const row = tableCells(lines[end]);
      if (row?.length !== headers.length) break;
      rows.push(row);
    }
    if (!rows.length) continue;

    if (textStart < line)
      blocks.push({
        line: textStart,
        text: lines.slice(textStart, line).join("\n"),
      });
    blocks.push({ line, headers, rows });
    textStart = end;
    line = end - 1;
  }
  if (textStart < lines.length)
    blocks.push({ line: textStart, text: lines.slice(textStart).join("\n") });
  return blocks;
}

export const CoachReply = memo(function CoachReply({
  reply,
  continued,
}: {
  reply: string;
  continued?: boolean;
}) {
  return (
    <div
      className="message"
      data-author="assistant"
      data-continuation={continued ? "complete" : undefined}
    >
      <strong>Coach Jack</strong>
      {replyBlocks(reply).map((block) =>
        "text" in block ? (
          <p key={block.line}>{block.text}</p>
        ) : (
          <section
            className="reply-table"
            key={block.line}
            aria-label="Coach Jack table"
            tabIndex={0}
          >
            <table>
              <thead>
                <tr>
                  {block.headers.map((header, index) => (
                    <th scope="col" key={index}>
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map(([heading, ...cells], index) => (
                  <tr key={index}>
                    <th scope="row">{heading}</th>
                    {cells.map((cell, column) => (
                      <td key={column}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ),
      )}
    </div>
  );
});
