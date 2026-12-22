import { Fragment } from "react";

import { parseMarkdown } from "./summary";

/** `**gras**` et « (à vérifier) ». Uniquement des nœuds texte : React échappe tout. */
function Inline({ text }: { text: string }) {
  return text.split(/(\*\*[^*]+\*\*|\(à vérifier\))/g).map((part, index) => {
    if (part === "(à vérifier)") {
      return (
        <mark key={index} className="bg-warn-soft text-warn rounded px-1 font-semibold">
          {part}
        </mark>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    return <Fragment key={index}>{part}</Fragment>;
  });
}

export default function SummaryMarkdown({ markdown }: { markdown: string }) {
  return (
    <div className="text-body flex flex-col gap-2 break-words">
      {parseMarkdown(markdown).map((block, index) => {
        if (block.kind === "heading") {
          return (
            <h3 key={index} className="mt-2 font-bold first:mt-0">
              <Inline text={block.text} />
            </h3>
          );
        }
        if (block.kind === "paragraph") {
          return (
            <p key={index}>
              <Inline text={block.text} />
            </p>
          );
        }
        return (
          <ul key={index} className="flex list-disc flex-col gap-1 pl-5">
            {block.items.map((item, position) => (
              <li key={position} className={item.nested ? "ml-5" : undefined}>
                <Inline text={item.text} />
              </li>
            ))}
          </ul>
        );
      })}
    </div>
  );
}
